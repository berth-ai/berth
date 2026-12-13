package broker

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/berth-ai/berth/internal/config"
)

const addReviewer = `{"base_revision":0,"patch":{"subagents":{"sources":{"team":{"repo":"https://github.com/example/agents","ref":"main","path":"agents","format":"claude-md","commit":"` + skillCommit + `","found":{"reviewer":{"path":"agents/reviewer.md","description":"Reviews code"}},"attached":{"reviewer":{}}}}}}}`

// withSubagents is withSkills plus a fake subagents converger and
// subagents.json path.
func withSubagents(t *testing.T, tb *testBroker) {
	t.Helper()
	withSkills(t, tb)
	sync := filepath.Join(tb.dir, "subagents-sync")
	os.WriteFile(sync, []byte("#!/bin/sh\necho synced >> \""+tb.dir+"/subagents.log\"\n"), 0o755)
	tb.b.SubagentsSync = []string{sync}
	tb.b.SubagentsSettings = filepath.Join(tb.dir, "subagents.json")
	tb.b.Load()
}

func waitSubagentRuns(t *testing.T, tb *testBroker, n int) {
	t.Helper()
	runs := func() int {
		raw, _ := os.ReadFile(filepath.Join(tb.dir, "subagents.log"))
		return strings.Count(string(raw), "synced\n")
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		idle := true
		for _, j := range tb.b.Jobs.List() {
			idle = idle && j.State != StateRunning
		}
		if runs() >= n && idle {
			if got := runs(); got != n {
				t.Fatalf("subagents sync ran %d times, want %d", got, n)
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("subagents sync ran %d times, want %d: %+v", runs(), n, tb.b.Jobs.List())
}

func TestSubagentChangePublishesAndSyncs(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	// Load published the empty section.
	if s, err := config.ReadSubagentsFile(tb.b.SubagentsSettings); err != nil || len(s) != 0 {
		t.Fatalf("subagents.json at load = %v, %v", s, err)
	}
	if code, out := tb.verb(t, "config.apply", addReviewer); code != 200 {
		t.Fatalf("apply = %d %v", code, out)
	}
	s, err := config.ReadSubagentsFile(tb.b.SubagentsSettings)
	if err != nil || s["team"].Commit != skillCommit || s["team"].Format != "claude-md" {
		t.Errorf("subagents.json = %+v, %v", s, err)
	}
	if fi, _ := os.Stat(tb.b.SubagentsSettings); fi.Mode().Perm() != 0o640 {
		t.Errorf("mode = %v", fi.Mode())
	}
	waitSubagentRuns(t, tb, 1)
	waitSkillRuns(t, tb, 0) // a subagents change does not run the skills converger
}

func TestDisablingAnAgentSyncsSubagents(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	tb.verb(t, "config.apply", `{"base_revision":0,"patch":{"agents":{"disabled":["agent-a"]}}}`)
	waitSubagentRuns(t, tb, 1)
}
