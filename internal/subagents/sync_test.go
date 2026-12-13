package subagents

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/berth-ai/berth/internal/agentset"
	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/subagents/format"
	"github.com/berth-ai/berth/internal/wsstate"
)

// world is an agent set with three agents (c reads claude-md and follows
// links, g reads gemini-md and needs copies, x has no subagents
// descriptor), their wrappers, a home, subagents.json and
// workspaces.json, and a repository with one definition of each format.
type world struct {
	t                         *testing.T
	current, layer, home, set string
	wsFile                    string
	repo                      *repo
	commit                    string
}

func gemini(name string) string {
	return "---\nname: " + name + "\ndescription: " + name + " agent\nkind: local\n---\nYou help.\n"
}

func newWorld(t *testing.T) *world {
	t.Helper()
	w := &world{t: t, current: t.TempDir(), layer: t.TempDir(), home: t.TempDir()}
	w.set = filepath.Join(t.TempDir(), "subagents.json")
	w.wsFile = filepath.Join(t.TempDir(), "workspaces.json")
	pkg := map[string]any{
		"dependencies": map[string]string{"c": "1", "g": "1", "x": "1"},
		"berth": map[string]any{
			"c": map[string]any{"kind": "agent", "name": "C", "keys": []string{}},
			"g": map[string]any{"kind": "agent", "name": "G", "keys": []string{}},
			"x": map[string]any{"kind": "agent", "name": "X", "keys": []string{}},
		},
		"berthAgents": map[string]any{"schema": 1, "agents": map[string]any{
			"c": map[string]any{"subagents": map[string]any{"format": format.ClaudeMD, "dir": "~/.c/agents", "project": ".c/agents"}},
			"g": map[string]any{"subagents": map[string]any{"format": format.GeminiMD, "dir": "$XDG_CONFIG_HOME/g/agents",
				"project": ".g/agents", "copy": true}},
		}},
	}
	raw, _ := json.Marshal(pkg)
	os.WriteFile(filepath.Join(w.current, "package.json"), raw, 0o644)
	for _, dep := range []string{"c", "g", "x"} {
		d := filepath.Join(w.current, "node_modules", dep)
		os.MkdirAll(d, 0o755)
		m, _ := json.Marshal(map[string]any{"name": dep, "bin": map[string]string{dep: "cli.js"}})
		os.WriteFile(filepath.Join(d, "package.json"), m, 0o644)
		w.enable(dep, true)
	}
	w.repo = newRepo(t, map[string]string{
		"claude/reviewer.md": claude("reviewer"),
		"gemini/helper.md":   gemini("helper"),
	})
	w.commit = w.repo.git(t, "rev-parse", "HEAD")
	return w
}

func (w *world) enable(dep string, on bool) {
	p := filepath.Join(w.layer, dep)
	if on {
		os.WriteFile(p, []byte("#!/bin/sh\n"), 0o755)
	} else {
		os.Remove(p)
	}
}

// claudeSource is the repository at w.commit as a claude-md source with
// reviewer found, attached as att says.
func (w *world) claudeSource(att map[string]config.Attachment) config.Source {
	return config.Source{Repo: w.repo.url, Ref: "main", Path: "claude", Format: format.ClaudeMD, Commit: w.commit,
		Found: map[string]config.Found{"reviewer": {Path: "claude/reviewer.md", Description: "reviewer agent"}}, Attached: att}
}

func (w *world) geminiSource(att map[string]config.Attachment) config.Source {
	return config.Source{Repo: w.repo.url, Ref: "main", Path: "gemini", Format: format.GeminiMD, Commit: w.commit,
		Found: map[string]config.Found{"helper": {Path: "gemini/helper.md", Description: "helper agent"}}, Attached: att}
}

// to attaches a definition, enabled, to agents; none means every agent.
func to(agents ...string) config.Attachment {
	return config.Attachment{Enabled: true, Agents: agents, Workspaces: map[string]string{}}
}

// inWS attaches a definition to no agent and to workspaces in mode.
func inWS(mode string, ids ...string) config.Attachment {
	ws := map[string]string{}
	for _, id := range ids {
		ws[id] = mode
	}
	return config.Attachment{Enabled: true, Agents: []string{}, Workspaces: ws}
}

func (w *world) write(s map[string]config.Source) {
	w.t.Helper()
	if err := config.WriteSubagentsFile(w.set, s, -1, -1); err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) publish(ws map[string]string) {
	w.t.Helper()
	pub := map[string]config.PublishedWorkspace{}
	for id, p := range ws {
		pub[id] = config.PublishedWorkspace{Path: p}
	}
	if err := config.WriteWorkspacesFile(w.wsFile, pub, -1, -1); err != nil {
		w.t.Fatal(err)
	}
}

func (w *world) run() (string, error) {
	var log strings.Builder
	set, err := agentset.Load(&agentset.Locked{Dir: w.current, Link: w.current}, "", nil)
	if err != nil {
		return "", err
	}
	s := Syncer{Set: set, Layer: w.layer, Home: w.home, ConfigHome: filepath.Join(w.home, ".config"),
		Settings: w.set, Workspaces: w.wsFile, Git: skills.Git{AllowFile: true}, Log: &log}
	err = s.Run(context.Background())
	return log.String(), err
}

func (w *world) mustRun() string {
	w.t.Helper()
	log, err := w.run()
	if err != nil {
		w.t.Fatalf("%v\n%s", err, log)
	}
	return log
}

func (w *world) state(id string) wsstate.State {
	w.t.Helper()
	st, err := wsstate.Store{Home: w.home, Published: w.wsFile}.Load(id)
	if err != nil {
		w.t.Fatal(err)
	}
	return st
}

func readlink(p string) string { l, _ := os.Readlink(p); return l }

func read(p string) string { b, _ := os.ReadFile(p); return string(b) }

func exists(p string) bool { _, err := os.Lstat(p); return err == nil }

func isFile(p string) bool { fi, err := os.Lstat(p); return err == nil && fi.Mode().IsRegular() }

func repoFolder(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	return dir
}

func exclude(ws string) string { return read(filepath.Join(ws, ".git", "info", "exclude")) }

func TestSyncLinksAndCopiesByFormat(t *testing.T) {
	w := newWorld(t)
	w.write(map[string]config.Source{
		"cl": w.claudeSource(map[string]config.Attachment{"reviewer": to()}),
		"ge": w.geminiSource(map[string]config.Attachment{"helper": to()}),
	})
	w.mustRun()
	export := filepath.Join(StoreDir(w.home), "cl", "reviewer.md")
	if read(export) != claude("reviewer") {
		t.Fatalf("export = %q", read(export))
	}
	if got := readlink(filepath.Join(w.home, ".c/agents/reviewer.md")); got != export {
		t.Errorf("c's link = %q, want %q", got, export)
	}
	copied := filepath.Join(w.home, ".config/g/agents/helper.md")
	if !isFile(copied) || read(copied) != gemini("helper") {
		t.Errorf("g's copy = %q", read(copied))
	}
	// Each format reaches only its own agents.
	if exists(filepath.Join(w.home, ".config/g/agents/reviewer.md")) || exists(filepath.Join(w.home, ".c/agents/helper.md")) {
		t.Error("a definition reached an agent of another format")
	}
	st, err := loadState(StatePath(w.home))
	if err != nil || len(st.Files) != 2 || st.Exports["cl/reviewer"].Commit != w.commit || st.Exports["ge/helper"].File != "helper.md" {
		t.Errorf("state = %+v, %v", st, err)
	}
	if log := w.mustRun(); log != "" {
		t.Errorf("a second run changed things:\n%s", log)
	}

	// A new commit refreshes the export; the copy follows, the link stays.
	w.commit = w.repo.commit(t, map[string]string{"gemini/helper.md": gemini("helper") + "More.\n"})
	w.write(map[string]config.Source{
		"cl": w.claudeSource(map[string]config.Attachment{"reviewer": to()}),
		"ge": w.geminiSource(map[string]config.Attachment{"helper": to()}),
	})
	w.mustRun()
	if !strings.HasSuffix(read(copied), "More.\n") {
		t.Errorf("the copy was not refreshed: %q", read(copied))
	}

	// Detaching removes the link, the copy and the exports.
	w.write(map[string]config.Source{"cl": w.claudeSource(nil), "ge": w.geminiSource(nil)})
	w.mustRun()
	if exists(filepath.Join(w.home, ".c/agents/reviewer.md")) || exists(copied) || exists(export) {
		t.Error("detach left files behind")
	}
	if exists(filepath.Join(StoreDir(w.home), "cl")) {
		t.Error("the empty source folder stayed")
	}
}

func TestSyncLeavesUserFilesAlone(t *testing.T) {
	w := newWorld(t)
	mine := filepath.Join(w.home, ".c/agents/reviewer.md")
	os.MkdirAll(filepath.Dir(mine), 0o755)
	os.WriteFile(mine, []byte("mine"), 0o644)
	w.write(map[string]config.Source{
		"cl": w.claudeSource(map[string]config.Attachment{"reviewer": to()}),
		"ge": w.geminiSource(map[string]config.Attachment{"helper": to()}),
	})
	if log := w.mustRun(); !strings.Contains(log, "subagent reviewer is already defined by the user") {
		t.Errorf("log:\n%s", log)
	}
	if read(mine) != "mine" {
		t.Error("the user's file was replaced")
	}
	// A copy the user edited is theirs: detaching leaves it.
	copied := filepath.Join(w.home, ".config/g/agents/helper.md")
	os.WriteFile(copied, []byte("edited"), 0o644)
	w.write(map[string]config.Source{"cl": w.claudeSource(nil), "ge": w.geminiSource(nil)})
	if log := w.mustRun(); !strings.Contains(log, "changed; Berth no longer manages it") {
		t.Errorf("log:\n%s", log)
	}
	if read(copied) != "edited" || read(mine) != "mine" {
		t.Error("detach removed the user's files")
	}
	if st, _ := loadState(StatePath(w.home)); len(st.Files) != 0 {
		t.Errorf("state still lists %v", st.Files)
	}
}

func TestSyncHoldsAndFollowsAgents(t *testing.T) {
	w := newWorld(t)
	w.write(map[string]config.Source{"cl": w.claudeSource(map[string]config.Attachment{"reviewer": to("c")})})
	w.mustRun()
	link := filepath.Join(w.home, ".c/agents/reviewer.md")
	if !exists(link) {
		t.Fatal("no link")
	}
	// An update that dropped the definition holds it where it is.
	src := w.claudeSource(map[string]config.Attachment{"reviewer": to("c")})
	src.Found = map[string]config.Found{"reviewer": {Path: "claude/reviewer.md", Error: "broken"}}
	w.write(map[string]config.Source{"cl": src})
	if log := w.mustRun(); !strings.Contains(log, "reviewer is not in cl") || !exists(link) {
		t.Errorf("hold: link %v, log:\n%s", exists(link), log)
	}
	// Disabling the agent removes its link.
	w.write(map[string]config.Source{"cl": w.claudeSource(map[string]config.Attachment{"reviewer": to("c")})})
	w.enable("c", false)
	w.mustRun()
	if exists(link) {
		t.Error("a disabled agent kept its link")
	}
	w.enable("c", true)
	w.mustRun()
	if !exists(link) {
		t.Error("re-enabling did not link again")
	}
	// A file the source does not hold at the commit fails that attachment only.
	bad := w.claudeSource(map[string]config.Attachment{"reviewer": to("c")})
	bad.Found["reviewer"] = config.Found{Path: "claude/gone.md", Description: "x"}
	bad.Commit = w.repo.commit(t, map[string]string{"README.md": "x"})
	w.write(map[string]config.Source{"cl": bad})
	if _, err := w.run(); err == nil || !strings.Contains(err.Error(), "reviewer from cl") || !exists(link) {
		t.Errorf("a failing export = %v; link %v", err, exists(link))
	}
}

func TestSyncWorkspaceLink(t *testing.T) {
	w := newWorld(t)
	ws := repoFolder(t)
	w.publish(map[string]string{"api": ws})
	w.write(map[string]config.Source{
		"cl": w.claudeSource(map[string]config.Attachment{"reviewer": inWS(config.ModeLink, "api")}),
		"ge": w.geminiSource(map[string]config.Attachment{"helper": inWS(config.ModeLink, "api")}),
	})
	w.mustRun()
	export := filepath.Join(StoreDir(w.home), "cl", "reviewer.md")
	if got := readlink(filepath.Join(ws, ".c/agents/reviewer.md")); got != export {
		t.Errorf("workspace link = %q", got)
	}
	if p := filepath.Join(ws, ".g/agents/helper.md"); !isFile(p) || read(p) != gemini("helper") {
		t.Errorf("g's workspace copy = %q", read(p))
	}
	ex := exclude(ws)
	if !strings.Contains(ex, "/.c/agents/reviewer.md") || !strings.Contains(ex, "/.g/agents/helper.md") {
		t.Errorf("exclude block:\n%s", ex)
	}
	if e := w.state("api").Subagents.Entries["cl/reviewer"]; e.Mode != config.ModeLink || e.Files[".c/agents/reviewer.md"] != "link:"+export {
		t.Errorf("entry = %+v", e)
	}
	// Forgetting the workspace removes everything Berth placed there.
	w.publish(map[string]string{})
	w.mustRun()
	if exists(filepath.Join(ws, ".c")) || exists(filepath.Join(ws, ".g")) || strings.Contains(exclude(ws), "agents") {
		t.Errorf("forget left files behind; exclude:\n%s", exclude(ws))
	}
}

func TestSyncWorkspaceVendor(t *testing.T) {
	w := newWorld(t)
	ws := repoFolder(t)
	w.publish(map[string]string{"api": ws})
	sources := func() map[string]config.Source {
		return map[string]config.Source{"cl": w.claudeSource(map[string]config.Attachment{"reviewer": inWS(config.ModeVendor, "api")})}
	}
	w.write(sources())
	w.mustRun()
	copied := filepath.Join(ws, ".c/agents/reviewer.md")
	if !isFile(copied) || read(copied) != claude("reviewer") {
		t.Fatalf("vendored copy = %q", read(copied))
	}
	if strings.Contains(exclude(ws), "reviewer") {
		t.Error("a vendored copy is hidden from git")
	}
	// A local edit stops the next update, until Overwrite.
	os.WriteFile(copied, []byte("edited"), 0o644)
	w.commit = w.repo.commit(t, map[string]string{"claude/reviewer.md": claude("reviewer", "model: opus")})
	w.write(sources())
	if _, err := w.run(); err == nil || !strings.Contains(err.Error(), "reviewer in api has local edits") {
		t.Fatalf("edited run = %v", err)
	}
	if read(copied) != "edited" || !w.state("api").Subagents.Entries["cl/reviewer"].Edited {
		t.Error("the edit was not kept and flagged")
	}
	store := wsstate.Store{Home: w.home, Published: w.wsFile}
	if err := Resolve(store, "api", "cl/reviewer", "nonsense"); err == nil {
		t.Error("a bad action was accepted")
	}
	if err := Resolve(store, "api", "cl/other", skills.ResolveOverwrite); err == nil {
		t.Error("an unknown key was accepted")
	}
	if err := Resolve(store, "api", "cl/reviewer", skills.ResolveOverwrite); err != nil {
		t.Fatal(err)
	}
	w.mustRun()
	if read(copied) != claude("reviewer", "model: opus") {
		t.Errorf("overwrite left %q", read(copied))
	}
	if e := w.state("api").Subagents.Entries["cl/reviewer"]; e.Edited || e.Force || e.Commit != w.commit {
		t.Errorf("entry after overwrite = %+v", e)
	}
	// Release: Berth forgets an edited copy and leaves it.
	os.WriteFile(copied, []byte("edited again"), 0o644)
	if err := Resolve(store, "api", "cl/reviewer", skills.ResolveRelease); err != nil {
		t.Fatal(err)
	}
	w.write(map[string]config.Source{"cl": w.claudeSource(nil)})
	w.mustRun()
	if read(copied) != "edited again" {
		t.Error("release removed the user's copy")
	}
	if _, ok := w.state("api").Subagents.Entries["cl/reviewer"]; ok {
		t.Error("the released entry stayed")
	}
}

func TestSyncWorkspaceSwitchesMode(t *testing.T) {
	w := newWorld(t)
	ws := repoFolder(t)
	w.publish(map[string]string{"api": ws})
	at := func(mode string) {
		w.write(map[string]config.Source{"cl": w.claudeSource(map[string]config.Attachment{"reviewer": inWS(mode, "api")})})
		w.mustRun()
	}
	p := filepath.Join(ws, ".c/agents/reviewer.md")
	at(config.ModeLink)
	if readlink(p) == "" {
		t.Fatal("no link")
	}
	at(config.ModeVendor)
	if !isFile(p) || strings.Contains(exclude(ws), "reviewer") {
		t.Errorf("vendor after link: file %v, exclude:\n%s", isFile(p), exclude(ws))
	}
	at(config.ModeLink)
	if readlink(p) == "" || !strings.Contains(exclude(ws), "/.c/agents/reviewer.md") {
		t.Errorf("link after vendor: %q", readlink(p))
	}
}

func TestWorkspaceUserFileSkipped(t *testing.T) {
	w := newWorld(t)
	ws := repoFolder(t)
	w.publish(map[string]string{"api": ws})
	mine := filepath.Join(ws, ".c/agents/reviewer.md")
	os.MkdirAll(filepath.Dir(mine), 0o755)
	os.WriteFile(mine, []byte("mine"), 0o644)
	w.write(map[string]config.Source{"cl": w.claudeSource(map[string]config.Attachment{"reviewer": inWS(config.ModeVendor, "api")})})
	w.mustRun()
	sec := w.state("api").Subagents
	if read(mine) != "mine" || sec.Skipped[".c/agents/reviewer.md"] == "" {
		t.Errorf("user file: %q, skipped %v", read(mine), sec.Skipped)
	}
	if _, ok := sec.Entries["cl/reviewer"]; ok {
		t.Error("an entry that placed nothing was recorded")
	}
}
