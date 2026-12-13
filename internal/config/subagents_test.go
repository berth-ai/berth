package config

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func goodSubagentSource() Source {
	return Source{Repo: "https://github.com/acme/agents", Ref: "main", Path: ".claude/agents", Format: "claude-md", Commit: goodCommit,
		Found: map[string]Found{
			"reviewer": {Path: ".claude/agents/reviewer.md", Description: "Reviews diffs", Risky: []string{"hooks", "mcpServers"}},
			"readme":   {Path: ".claude/agents/README.md", Error: "the definition has no frontmatter"},
		},
		Attached: map[string]Attachment{"reviewer": {Enabled: true, Agents: []string{}}}}
}

func subagentErrors(sources map[string]Source) []string {
	v := &validator{}
	validateSources(v, subagentsSection, sources, map[string]Workspace{"a": {Path: "a"}})
	var out []string
	for _, f := range v.fields {
		out = append(out, f.Field)
	}
	return out
}

func TestValidateSubagentSources(t *testing.T) {
	const p = "subagents.sources.src"
	for name, tc := range map[string]struct {
		edit  func(*Source)
		field string
	}{
		"ok": {func(*Source) {}, ""},
		"codex": {func(s *Source) {
			s.Format = "codex-toml"
			s.Found = map[string]Found{"x": {Path: ".claude/agents/x.toml", Description: "d"}}
		}, ""},
		"root path":      {func(s *Source) { s.Path = ""; s.Found = map[string]Found{} }, ""},
		"no format":      {func(s *Source) { s.Format = "" }, p + ".format"},
		"unknown format": {func(s *Source) { s.Format = "cursor-mdc" }, p + ".format"},
		"well-known":     {func(s *Source) { s.Kind = KindWellKnown; s.Ref = ""; s.Path = "" }, p + ".kind"},
		"outside path":   {func(s *Source) { s.Found["reviewer"] = Found{Path: "other/reviewer.md", Description: "d"} }, p + ".found.reviewer.path"},
		"other file":     {func(s *Source) { s.Found["reviewer"] = Found{Path: ".claude/agents/writer.md", Description: "d"} }, p + ".found.reviewer.path"},
		"unsorted risky": {func(s *Source) {
			s.Found["reviewer"] = Found{Path: ".claude/agents/reviewer.md", Description: "d", Risky: []string{"z", "a"}}
		}, p + ".found.reviewer.risky[1]"},
		"twice risky": {func(s *Source) {
			s.Found["reviewer"] = Found{Path: ".claude/agents/reviewer.md", Description: "d", Risky: []string{"a", "a"}}
		}, p + ".found.reviewer.risky[1]"},
		"bad risky": {func(s *Source) {
			s.Found["reviewer"] = Found{Path: ".claude/agents/reviewer.md", Description: "d", Risky: []string{"a b"}}
		}, p + ".found.reviewer.risky[0]"},
		"risky error": {func(s *Source) {
			s.Found["readme"] = Found{Path: ".claude/agents/README.md", Error: "e", Risky: []string{"hooks"}}
		}, p + ".found.readme.risky"},
		"bad attach": {func(s *Source) { s.Attached["Bad"] = Attachment{} }, p + ".attached.Bad"},
	} {
		t.Run(name, func(t *testing.T) {
			s := goodSubagentSource()
			tc.edit(&s)
			got := subagentErrors(map[string]Source{"src": s})
			if tc.field == "" && len(got) != 0 || tc.field != "" && !slices.Equal(got, []string{tc.field}) {
				t.Errorf("fields = %v, want %q", got, tc.field)
			}
		})
	}
}

func TestSkillSourcesRefuseSubagentFields(t *testing.T) {
	s := goodSource()
	s.Format = "claude-md"
	s.Found["pdf"] = Found{Path: "skills/pdf", Description: "PDF tools", Risky: []string{"hooks"}}
	got := sourceErrors(map[string]Source{"src": s})
	if !slices.Equal(got, []string{"skills.sources.src.format", "skills.sources.src.found.pdf.risky"}) {
		t.Errorf("fields = %v", got)
	}
}

func TestSubagentProvidersPerSection(t *testing.T) {
	// The same name from two sources conflicts within a section, never
	// across sections.
	a, b := goodSubagentSource(), goodSubagentSource()
	a.Attached, b.Attached = one("reviewer", nil), one("reviewer", nil)
	if got := subagentErrors(map[string]Source{"a": a, "b": b}); !slices.Equal(got, []string{"subagents.sources.b.attached.reviewer.agents"}) {
		t.Errorf("fields = %v", got)
	}
	c := Defaults()
	c.Skills.Sources["a"] = Source{Repo: a.Repo, Ref: "main", Commit: goodCommit, Found: map[string]Found{"reviewer": {Path: "reviewer", Description: "d"}}, Attached: one("reviewer", nil)}
	c.Subagents.Sources["a"] = a
	if err := c.Validate(); err != nil {
		t.Errorf("across sections: %v", err)
	}
}

func TestPatchSubagentSource(t *testing.T) {
	src := goodSubagentSource()
	raw, _ := json.Marshal(map[string]any{"subagents": map[string]any{"sources": map[string]any{"acme": src}}})
	c, err := Patch(Defaults(), raw)
	if err != nil {
		t.Fatal(err)
	}
	c.normalize()
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	got := c.Subagents.Sources["acme"]
	if got.Format != "claude-md" || !got.Found["reviewer"].Equal(src.Found["reviewer"]) {
		t.Errorf("source = %+v", got)
	}
	// A skills source has no format to patch.
	c.Skills.Sources["s"] = goodSource()
	if _, err := Patch(c, json.RawMessage(`{"skills":{"sources":{"s":{"format":"claude-md"}}}}`)); err == nil {
		t.Error("format patched into a skills source")
	}
	// Detaching through a patch works as it does for skills.
	c, err = Patch(c, json.RawMessage(`{"subagents":{"sources":{"acme":{"attached":{"reviewer":null}}}}}`))
	if err != nil || len(c.Subagents.Sources["acme"].Attached) != 0 {
		t.Errorf("detach = %+v, %v", c.Subagents.Sources["acme"], err)
	}
}

func TestUpgradeAddsSubagents(t *testing.T) {
	c, err := Upgrade([]byte(`{"schema":8}`))
	if err != nil || c.Schema != Schema || c.Subagents.Sources == nil {
		t.Fatalf("upgrade = %+v, %v", c, err)
	}
}

func TestSubagentsFileRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "subagents.json")
	if s, err := ReadSubagentsFile(path); err != nil || s == nil || len(s) != 0 {
		t.Errorf("missing = %v, %v", s, err)
	}
	in := map[string]Source{"acme": goodSubagentSource()}
	if err := WriteSubagentsFile(path, in, -1, -1); err != nil {
		t.Fatal(err)
	}
	if fi, _ := os.Stat(path); fi.Mode().Perm() != 0o640 {
		t.Errorf("mode = %v", fi.Mode())
	}
	out, err := ReadSubagentsFile(path)
	if err != nil || out["acme"].Format != "claude-md" || !slices.Equal(out["acme"].Found["reviewer"].Risky, []string{"hooks", "mcpServers"}) {
		t.Errorf("read = %+v, %v", out, err)
	}
	os.WriteFile(path, []byte(`{"schema":2,"sources":{}}`), 0o640)
	if _, err := ReadSubagentsFile(path); err == nil || !strings.Contains(err.Error(), "schema 2") {
		t.Errorf("schema 2 = %v", err)
	}
}
