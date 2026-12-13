package cli

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// subagentRepo makes a file:// repository holding two Claude Code
// definitions and a Codex one. Fixed dates make its commit the same on
// every run, so the scan's output can be a golden file.
func subagentRepo(t *testing.T) string {
	t.Helper()
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	dir := t.TempDir()
	files := map[string]string{
		".claude/agents/reviewer.md": "---\nname: reviewer\ndescription: Reviews diffs\nhooks: {}\n---\nReview.\n",
		".claude/agents/broken.md":   "---\nname: broken\n---\nNo description.\n",
		".codex/agents/fixer.toml":   "name = \"fixer\"\ndescription = \"Fixes tests\"\ndeveloper_instructions = \"Fix.\"\n",
	}
	for name, body := range files {
		os.MkdirAll(filepath.Join(dir, filepath.Dir(name)), 0o755)
		os.WriteFile(filepath.Join(dir, name), []byte(body), 0o644)
	}
	for _, args := range [][]string{{"init", "-q", "-b", "main"}, {"add", "-A"},
		{"-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "c"}} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_DATE=2026-01-01T00:00:00Z", "GIT_COMMITTER_DATE=2026-01-01T00:00:00Z")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	return "file://" + dir
}

func TestSubagentsScan(t *testing.T) {
	cfg := testConfig(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("BERTH_SKILLS_ALLOW_FILE", "1")
	cfg.Getenv = os.Getenv
	repo := subagentRepo(t)
	out, errOut, code := run(t, cfg, "subagents", "scan", "--json", "--format", "claude-md", "--repo", repo, "--ref", "main", "--path", ".claude/agents")
	if code != 0 {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	golden(t, "subagents_scan", out)
	out, _, code = run(t, cfg, "subagents", "scan", "--format", "codex-toml", "--repo", repo, "--ref", "main")
	if code != 0 || out != ".codex/agents/fixer.toml\tfixer\n" {
		t.Errorf("text: exit %d, %q", code, out)
	}
	out, _, code = run(t, cfg, "subagents", "scan", "--json", "--format", "gemini-md", "--repo", repo, "--ref", "main", "--path", ".codex/agents")
	if code != 1 {
		t.Fatalf("no definition: exit %d", code)
	}
	golden(t, "subagents_scan_none", out)
	out, _, code = run(t, cfg, "subagents", "scan", "--json", "--format", "nope", "--repo", repo, "--ref", "main")
	if e := scanError(t, out); code != 1 || e.Code != "invalid_request" || e.Step != "format" {
		t.Errorf("unknown format: exit %d, %s", code, out)
	}
}

func TestSubagentsUsage(t *testing.T) {
	cfg := testConfig(t)
	for _, args := range [][]string{{"subagents"}, {"subagents", "list"}, {"subagents", "scan", "extra"}} {
		if _, _, code := run(t, cfg, args...); code != 2 {
			t.Errorf("%v: exit %d, want 2", args, code)
		}
	}
	if out, _, _ := run(t, cfg, "help"); strings.Contains(out, "subagents") {
		t.Errorf("subagents is listed in help:\n%s", out)
	}
}
