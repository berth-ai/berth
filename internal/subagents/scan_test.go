package subagents

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/subagents/format"
)

// repo is a local repository served over file://.
type repo struct{ dir, url string }

func newRepo(t *testing.T, files map[string]string) *repo {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	r := &repo{dir: t.TempDir()}
	r.url = "file://" + r.dir
	r.git(t, "init", "-q", "-b", "main")
	r.git(t, "config", "uploadpack.allowAnySHA1InWant", "true")
	r.git(t, "config", "uploadpack.allowFilter", "true")
	r.commit(t, files)
	return r
}

func (r *repo) git(t *testing.T, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false"}, args...)...)
	cmd.Dir = r.dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func (r *repo) commit(t *testing.T, files map[string]string) string {
	t.Helper()
	for name, body := range files {
		p := filepath.Join(r.dir, name)
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, []byte(body), 0o644)
	}
	r.git(t, "add", "-A")
	r.git(t, "commit", "-q", "-m", "c")
	return r.git(t, "rev-parse", "HEAD")
}

func claude(name string, extra ...string) string {
	return "---\nname: " + name + "\ndescription: " + name + " agent\n" + strings.Join(extra, "\n") + "\n---\nYou review code.\n"
}

func codex(name string) string {
	return "name = \"" + name + "\"\ndescription = \"" + name + " agent\"\ndeveloper_instructions = \"Review.\"\n"
}

// rowsOf renders rows as "path=name[risky]" or "path!error".
func rowsOf(rows []skills.ScanRow) string {
	var out []string
	for _, r := range rows {
		switch {
		case r.Error != "":
			out = append(out, r.Path+"!"+r.Error)
		case len(r.Risky) > 0:
			out = append(out, r.Path+"="+r.Name+"["+strings.Join(r.Risky, ",")+"]")
		default:
			out = append(out, r.Path+"="+r.Name)
		}
	}
	return strings.Join(out, " ")
}

func TestScanFormat(t *testing.T) {
	r := newRepo(t, map[string]string{
		".claude/agents/reviewer.md":        claude("reviewer"),
		".claude/agents/hooked.md":          claude("hooked", "hooks: {}", "permissionMode: bypassPermissions"),
		".claude/agents/nested/x.md":        claude("x"),
		".claude/agents/nested/reviewer.md": claude("reviewer"),
		".claude/agents/wrong.md":           claude("other"),
		".claude/agents/notes.txt":          "not a definition",
		".codex/agents/fixer.toml":          codex("fixer"),
		"docs/guide.md":                     "# Guide\n",
	})
	home := t.TempDir()
	g := skills.Git{AllowFile: true}
	ctx := context.Background()

	res, err := ScanFormat(ctx, g, home, format.ClaudeMD, skills.ScanRequest{Repo: r.url, Ref: "main", Paths: []string{".claude/agents"}})
	if err != nil {
		t.Fatal(err)
	}
	want := ".claude/agents/hooked.md=hooked[hooks,permissionMode] " +
		".claude/agents/nested/reviewer.md=reviewer " +
		".claude/agents/nested/x.md=x " +
		".claude/agents/reviewer.md!Another claude-md definition in this repository is also named reviewer " +
		`.claude/agents/wrong.md!name "other" must match the file name "wrong"`
	if got := rowsOf(res.Subagents); got != want || res.Format != format.ClaudeMD || len(res.Commit) != 40 {
		t.Errorf("claude rows:\n got %s\nwant %s", got, want)
	}
	res, err = ScanFormat(ctx, g, home, format.CodexTOML, skills.ScanRequest{Repo: r.url, Ref: "main"})
	if err != nil || rowsOf(res.Subagents) != ".codex/agents/fixer.toml=fixer" {
		t.Errorf("codex whole tree = %s, %v", rowsOf(res.Subagents), err)
	}
	// The skills cache of the same repository is not touched.
	if _, err := os.Stat(skills.CacheRoot(home)); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("skills cache: %v", err)
	}

	_, err = ScanFormat(ctx, g, home, format.CodexTOML, skills.ScanRequest{Repo: r.url, Ref: "main", Paths: []string{".claude/agents"}})
	var se *skills.Error
	if !errors.As(err, &se) || se.Code != "no_subagent" || se.Field != "path" || se.Message != "No codex-toml definition at or below .claude/agents in that commit" {
		t.Errorf("no definition = %v", err)
	}
	_, err = ScanFormat(ctx, g, home, "cursor-mdc", skills.ScanRequest{Repo: r.url, Ref: "main"})
	if !errors.As(err, &se) || se.Code != "invalid_request" || se.Field != "format" {
		t.Errorf("unknown format = %v", err)
	}
}

func TestScanFormatUnchanged(t *testing.T) {
	r := newRepo(t, map[string]string{"agents/a.md": claude("a"), "README.md": "# r\n"})
	first := r.git(t, "rev-parse", "HEAD")
	r.commit(t, map[string]string{"README.md": "# changed\n"})
	home := t.TempDir()
	g := skills.Git{AllowFile: true}
	scan := func(since string) Scan {
		t.Helper()
		res, err := ScanFormat(context.Background(), g, home, format.ClaudeMD, skills.ScanRequest{Repo: r.url, Ref: "main", Paths: []string{"agents"}, Since: since})
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	if !scan(first).Unchanged {
		t.Error("a change outside the definitions counted")
	}
	r.commit(t, map[string]string{"agents/a.md": claude("a", "model: opus")})
	if scan(first).Unchanged {
		t.Error("an edited definition did not count")
	}
	r.commit(t, map[string]string{"agents/b.md": claude("b")})
	if scan(first).Unchanged {
		t.Error("an added definition did not count")
	}
}

func TestFormatsMatchConfig(t *testing.T) {
	if !slices.Equal(format.IDs(), config.SubagentFormats) {
		t.Errorf("format.IDs() = %v, config.SubagentFormats = %v", format.IDs(), config.SubagentFormats)
	}
}
