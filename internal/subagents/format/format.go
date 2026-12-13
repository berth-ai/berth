// Package format reads subagent definition files: the files that define a
// named agent an agent CLI can hand work to. Each agent CLI reads one
// format, known here by name; Berth never translates between them.
package format

import (
	"bytes"
	"errors"
	"fmt"
	"maps"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/pelletier/go-toml/v2"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/frontmatter"
)

// The formats this build knows.
const (
	ClaudeMD       = "claude-md"        // Claude Code: <name>.md, name and description in frontmatter
	GeminiMD       = "gemini-md"        // Gemini CLI: <name>.md, a strict frontmatter schema
	OpenCodeMD     = "opencode-md"      // OpenCode: <name>.md, the id is the file name
	CopilotAgentMD = "copilot-agent-md" // Copilot CLI: <name>.agent.md, the id is the file name
	CodexTOML      = "codex-toml"       // Codex: <name>.toml with developer_instructions
)

// MaxSize is the largest definition file Berth reads.
const MaxSize = 256 << 10

// maxDescription is the longest description, in characters.
const maxDescription = 1024

// Def is what Berth reads from one definition file.
type Def struct {
	Name        string   // the definition's id: its file name without the extension
	Description string   // empty when Err is set before it was read
	Risky       []string // sorted keys that run code or widen permissions
	Err         error    // why the file is not a valid definition
}

// Format is one definition file format.
type Format struct {
	ID    string // a format constant
	Ext   string // the file extension, dot included
	parse func(data []byte) (desc string, risky []string, name string, err error)
}

var formats = map[string]Format{
	ClaudeMD:       {ClaudeMD, ".md", parseClaude},
	GeminiMD:       {GeminiMD, ".md", parseGemini},
	OpenCodeMD:     {OpenCodeMD, ".md", parseOpenCode},
	CopilotAgentMD: {CopilotAgentMD, ".agent.md", parseCopilot},
	CodexTOML:      {CodexTOML, ".toml", parseCodex},
}

// Lookup returns the format named id; ok is false for one this build does
// not know.
func Lookup(id string) (f Format, ok bool) {
	f, ok = formats[id]
	return f, ok
}

// IDs lists the known formats, sorted.
func IDs() []string { return slices.Sorted(maps.Keys(formats)) }

// Stem returns file's base name without the format's extension; ok is
// false when the file does not have the extension, or is only one.
func (f Format) Stem(file string) (stem string, ok bool) {
	stem, ok = strings.CutSuffix(path.Base(file), f.Ext)
	if !ok || stem == "" {
		return "", false
	}
	return stem, true
}

// Parse reads the definition in file, a path whose base name gives the
// definition's id.
func (f Format) Parse(file string, data []byte) Def {
	stem, ok := f.Stem(file)
	d := Def{Name: stem}
	switch {
	case !ok:
		d.Err = fmt.Errorf("%s does not end in %s", path.Base(file), f.Ext)
	case !config.SkillIDPattern.MatchString(stem):
		d.Err = fmt.Errorf("file name %q must be 1 to 64 lowercase letters, digits and dashes before %s", stem, f.Ext)
	case len(data) > MaxSize:
		d.Err = fmt.Errorf("%s is larger than %d KiB", path.Base(file), MaxSize>>10)
	case !utf8.Valid(data):
		d.Err = fmt.Errorf("%s is not UTF-8 text", path.Base(file))
	}
	if d.Err != nil {
		return d
	}
	desc, risky, name, err := f.parse(data)
	switch {
	case err != nil:
		d.Err = err
	case name != "" && name != stem:
		d.Err = fmt.Errorf("name %q must match the file name %q", name, stem)
	case desc == "":
		d.Err = errors.New("the definition has no description")
	case utf8.RuneCountInString(desc) > maxDescription:
		d.Err = fmt.Errorf("the description is longer than %d characters", maxDescription)
	}
	if d.Err != nil {
		return d
	}
	slices.Sort(risky)
	d.Description, d.Risky = desc, slices.Compact(risky)
	return d
}

func parseClaude(data []byte) (string, []string, string, error) {
	f, err := frontmatter.Parse(data, "the definition", "name", "description", "permissionMode")
	if err != nil {
		return "", nil, "", err
	}
	name := f.Values["name"]
	if name == "" {
		return "", nil, "", errors.New("the definition has no name")
	}
	risky := present(f, "hooks", "mcpServers")
	// plan only narrows what the subagent may do.
	if m, ok := f.Values["permissionMode"]; ok && m != "default" && m != "plan" {
		risky = append(risky, "permissionMode")
	}
	return f.Values["description"], risky, name, nil
}

// geminiKeys are the keys Gemini CLI allows in a local definition; it
// refuses a file with any other.
var geminiKeys = []string{"kind", "name", "description", "display_name", "tools", "mcp_servers", "model", "temperature", "max_turns", "timeout_mins"}

func parseGemini(data []byte) (string, []string, string, error) {
	f, err := frontmatter.Parse(data, "the definition", "name", "description", "kind")
	if err != nil {
		return "", nil, "", err
	}
	for _, k := range f.Keys {
		if !slices.Contains(geminiKeys, k) {
			return "", nil, "", fmt.Errorf("Gemini CLI does not allow the key %q", k)
		}
	}
	name := f.Values["name"]
	if name == "" {
		return "", nil, "", errors.New("the definition has no name")
	}
	risky := present(f, "mcp_servers")
	switch f.Values["kind"] {
	case "", "local":
	case "remote":
		risky = append(risky, "kind")
	default:
		return "", nil, "", fmt.Errorf("kind %q, want local or remote", f.Values["kind"])
	}
	return f.Values["description"], risky, name, nil
}

func parseOpenCode(data []byte) (string, []string, string, error) {
	f, err := frontmatter.Parse(data, "the definition", "description")
	if err != nil {
		return "", nil, "", err
	}
	return f.Values["description"], present(f, "permission"), "", nil
}

func parseCopilot(data []byte) (string, []string, string, error) {
	f, err := frontmatter.Parse(data, "the definition", "description")
	if err != nil {
		return "", nil, "", err
	}
	return f.Values["description"], present(f, "mcp-servers"), "", nil
}

func parseCodex(data []byte) (string, []string, string, error) {
	var t map[string]any
	if err := toml.NewDecoder(bytes.NewReader(data)).Decode(&t); err != nil {
		return "", nil, "", fmt.Errorf("the definition is not valid TOML: %w", err)
	}
	str := func(k string) (string, error) {
		v, ok := t[k]
		if !ok {
			return "", nil
		}
		s, ok := v.(string)
		if !ok {
			return "", fmt.Errorf("%s must be a string", k)
		}
		return strings.TrimSpace(s), nil
	}
	name, err := str("name")
	if err != nil {
		return "", nil, "", err
	}
	desc, err := str("description")
	if err != nil {
		return "", nil, "", err
	}
	instr, err := str("developer_instructions")
	if err != nil {
		return "", nil, "", err
	}
	switch {
	case name == "":
		return "", nil, "", errors.New("the definition has no name")
	case instr == "":
		return "", nil, "", errors.New("the definition has no developer_instructions")
	}
	var risky []string
	for _, k := range []string{"mcp_servers", "notify", "hooks"} {
		if _, ok := t[k]; ok {
			risky = append(risky, k)
		}
	}
	if v, _ := str("sandbox_mode"); v == "danger-full-access" {
		risky = append(risky, "sandbox_mode")
	}
	if v, _ := str("approval_policy"); v == "never" {
		risky = append(risky, "approval_policy")
	}
	return desc, risky, name, nil
}

// present lists the keys of keys that f sets.
func present(f frontmatter.Fields, keys ...string) []string {
	var out []string
	for _, k := range keys {
		if f.Has(k) {
			out = append(out, k)
		}
	}
	return out
}
