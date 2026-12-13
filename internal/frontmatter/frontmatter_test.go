package frontmatter

import (
	"slices"
	"strings"
	"testing"
)

func TestParse(t *testing.T) {
	in := "---\nname: probe\n# a comment\ntools: Read, Grep\nhooks:\n  PreToolUse:\n    - matcher: Bash\ndescription: >\n  Two\n  lines.\nmodel: 'sonnet'\n---\nYou are a probe.\n"
	f, err := Parse([]byte(in), "probe.md", "name", "description", "model", "missing")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"name", "tools", "hooks", "description", "model"}; !slices.Equal(f.Keys, want) {
		t.Errorf("Keys = %v, want %v", f.Keys, want)
	}
	if f.Values["name"] != "probe" || f.Values["description"] != "Two lines." || f.Values["model"] != "sonnet" {
		t.Errorf("Values = %v", f.Values)
	}
	if _, ok := f.Values["tools"]; ok {
		t.Error("a key not asked for must not be read")
	}
	if _, ok := f.Values["missing"]; ok {
		t.Error("an absent key must have no value")
	}
	if !f.Has("hooks") || f.Has("PreToolUse") || f.Has("matcher") {
		t.Errorf("Has must see top-level keys only: %v", f.Keys)
	}
	if f.Body != "You are a probe.\n" {
		t.Errorf("Body = %q", f.Body)
	}
}

func TestParseEmpty(t *testing.T) {
	f, err := Parse([]byte("---\n---\n"), "x.md")
	if err != nil {
		t.Fatal(err)
	}
	if f.Keys == nil || len(f.Keys) != 0 || len(f.Values) != 0 || f.Body != "" {
		t.Errorf("got %+v", f)
	}
}

func TestParseErrorsNameTheFile(t *testing.T) {
	for in, want := range map[string]string{
		"# Title\n":                       "x.md does not start with",
		"---\nname: x\n":                  "x.md frontmatter has no closing",
		"---\ndescription: \"open\n---\n": "x.md description is a malformed double-quoted",
		"---\ndescription: 'open\n---\n":  "x.md description is a malformed single-quoted",
	} {
		if _, err := Parse([]byte(in), "x.md", "description"); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("Parse(%q) = %v, want %q", in, err, want)
		}
	}
	// A malformed value is an error only when it is asked for.
	if _, err := Parse([]byte("---\nother: \"open\n---\n"), "x.md", "description"); err != nil {
		t.Errorf("unasked malformed key: %v", err)
	}
}
