package format

import (
	"maps"
	"path/filepath"
	"slices"
	"testing"

	"github.com/berth-ai/berth/internal/locksource"
	"github.com/berth-ai/berth/internal/registry"
)

// TestRepositoryFormatsAreKnown loads agents/ and agents/registry/ from
// this repository: every subagents block must name a format this build
// reads, and every agent CLI there must have one.
func TestRepositoryFormatsAreKnown(t *testing.T) {
	agents := filepath.Join("..", "..", "..", "agents")
	main, err := locksource.FromDir(agents, locksource.Source{Origin: locksource.OriginImage})
	if err != nil {
		t.Fatal(err)
	}
	descs := maps.Clone(main.Descriptors.Agents)
	entries, errs := registry.Load(filepath.Join(agents, "registry"))
	if len(errs) != 0 {
		t.Fatalf("entries rejected: %v", errs)
	}
	for _, e := range entries {
		descs[e.Package] = e.Agent
	}
	want := map[string]string{
		"@anthropic-ai/claude-code": ClaudeMD,
		"@google/gemini-cli":        GeminiMD,
		"@openai/codex":             CodexTOML,
		"opencode-ai":               OpenCodeMD,
		"@github/copilot":           CopilotAgentMD,
	}
	for _, dep := range slices.Sorted(maps.Keys(descs)) {
		s := descs[dep].Subagents
		if s == nil {
			t.Errorf("%s has no subagents block", dep)
			continue
		}
		if _, ok := Lookup(s.Format); !ok || s.Format != want[dep] {
			t.Errorf("%s subagents format = %q, want %q", dep, s.Format, want[dep])
		}
	}
}
