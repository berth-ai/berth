package format

import (
	"slices"
	"strings"
	"testing"
)

func TestKnownFormats(t *testing.T) {
	want := []string{ClaudeMD, CodexTOML, CopilotAgentMD, GeminiMD, OpenCodeMD}
	if got := IDs(); !slices.Equal(got, want) {
		t.Errorf("IDs = %v, want %v", got, want)
	}
	for _, id := range want {
		f, ok := Lookup(id)
		if !ok || f.ID != id || !strings.HasPrefix(f.Ext, ".") {
			t.Errorf("Lookup(%s) = %+v, %v", id, f, ok)
		}
	}
	if _, ok := Lookup("from-the-future"); ok {
		t.Error("Lookup accepted an unknown format")
	}
}

func TestStem(t *testing.T) {
	copilot, _ := Lookup(CopilotAgentMD)
	claude, _ := Lookup(ClaudeMD)
	for _, tc := range []struct {
		f    Format
		file string
		stem string
		ok   bool
	}{
		{copilot, "agents/reviewer.agent.md", "reviewer", true},
		{copilot, "reviewer.md", "", false},
		{copilot, ".agent.md", "", false},
		{claude, "dir/reviewer.md", "reviewer", true},
		{claude, "reviewer.toml", "", false},
	} {
		if stem, ok := tc.f.Stem(tc.file); stem != tc.stem || ok != tc.ok {
			t.Errorf("%s Stem(%q) = %q, %v", tc.f.ID, tc.file, stem, ok)
		}
	}
}

func TestParse(t *testing.T) {
	for name, tc := range map[string]struct {
		format, file, in string
		desc             string
		risky            []string
	}{
		"claude": {ClaudeMD, "reviewer.md",
			"---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\nmodel: sonnet\n---\nYou review code.\n",
			"Reviews code", nil},
		"claude risky": {ClaudeMD, "reviewer.md",
			"---\nname: reviewer\ndescription: x\npermissionMode: bypassPermissions\nmcpServers:\n  - github\nhooks:\n  Stop: []\n---\n",
			"x", []string{"hooks", "mcpServers", "permissionMode"}},
		"claude safe modes": {ClaudeMD, "reviewer.md",
			"---\nname: reviewer\ndescription: x\npermissionMode: plan\n---\n", "x", nil},
		"gemini": {GeminiMD, "reviewer.md",
			"---\nname: reviewer\ndescription: Reviews code\nkind: local\ntools:\n  - read_file\nmodel: gemini-3-pro\ntemperature: 0.2\nmax_turns: 10\n---\nBody\n",
			"Reviews code", nil},
		"gemini remote": {GeminiMD, "reviewer.md",
			"---\nname: reviewer\ndescription: x\nkind: remote\nmcp_servers:\n  s:\n    command: x\n---\n",
			"x", []string{"kind", "mcp_servers"}},
		"opencode": {OpenCodeMD, "reviewer.md",
			"---\ndescription: Reviews code\nmode: subagent\n---\nBody\n", "Reviews code", nil},
		"opencode risky": {OpenCodeMD, "reviewer.md",
			"---\ndescription: x\nmode: subagent\npermission:\n  bash: allow\n---\n", "x", []string{"permission"}},
		"copilot": {CopilotAgentMD, "reviewer.agent.md",
			"---\nname: Code Reviewer\ndescription: Reviews code\ntools: [\"read\"]\n---\nBody\n", "Reviews code", nil},
		"copilot risky": {CopilotAgentMD, "reviewer.agent.md",
			"---\ndescription: x\nmcp-servers:\n  s: {}\n---\n", "x", []string{"mcp-servers"}},
		"codex": {CodexTOML, "reviewer.toml",
			"name = \"reviewer\"\ndescription = \"Reviews code\"\ndeveloper_instructions = \"\"\"\nYou review code.\n\"\"\"\nmodel = \"gpt-5\"\nsandbox_mode = \"read-only\"\n",
			"Reviews code", nil},
		"codex risky": {CodexTOML, "reviewer.toml",
			"name = \"reviewer\"\ndescription = \"x\"\ndeveloper_instructions = \"x\"\nsandbox_mode = \"danger-full-access\"\napproval_policy = \"never\"\nnotify = [\"sh\"]\n[mcp_servers.s]\ncommand = \"x\"\n",
			"x", []string{"approval_policy", "mcp_servers", "notify", "sandbox_mode"}},
	} {
		t.Run(name, func(t *testing.T) {
			f, _ := Lookup(tc.format)
			d := f.Parse("source/agents/"+tc.file, []byte(tc.in))
			if d.Err != nil {
				t.Fatal(d.Err)
			}
			if d.Name != "reviewer" || d.Description != tc.desc || !slices.Equal(d.Risky, tc.risky) {
				t.Errorf("got %+v", d)
			}
		})
	}
}

func TestParseRejects(t *testing.T) {
	for name, tc := range map[string]struct{ format, file, in, want string }{
		"wrong extension":    {CopilotAgentMD, "reviewer.md", "---\ndescription: x\n---\n", "does not end in .agent.md"},
		"bad file name":      {ClaudeMD, "Code_Reviewer.md", "---\nname: Code_Reviewer\ndescription: x\n---\n", "file name"},
		"too large":          {OpenCodeMD, "big.md", "---\ndescription: x\n---\n" + strings.Repeat("a", MaxSize), "larger than"},
		"not utf-8":          {OpenCodeMD, "bin.md", "---\ndescription: \xff\n---\n", "not UTF-8"},
		"no frontmatter":     {ClaudeMD, "reviewer.md", "You review code.\n", "does not start with"},
		"unclosed":           {ClaudeMD, "reviewer.md", "---\nname: reviewer\n", "no closing"},
		"claude no name":     {ClaudeMD, "reviewer.md", "---\ndescription: x\n---\n", "has no name"},
		"name mismatch":      {ClaudeMD, "reviewer.md", "---\nname: auditor\ndescription: x\n---\n", "must match the file name"},
		"no description":     {ClaudeMD, "reviewer.md", "---\nname: reviewer\n---\n", "no description"},
		"long description":   {OpenCodeMD, "reviewer.md", "---\ndescription: " + strings.Repeat("a", 1025) + "\n---\n", "longer than 1024"},
		"gemini unknown key": {GeminiMD, "reviewer.md", "---\nname: reviewer\ndescription: x\npermissionMode: plan\n---\n", `does not allow the key "permissionMode"`},
		"gemini bad kind":    {GeminiMD, "reviewer.md", "---\nname: reviewer\ndescription: x\nkind: cloud\n---\n", "kind"},
		"gemini no name":     {GeminiMD, "reviewer.md", "---\ndescription: x\n---\n", "has no name"},
		"opencode no desc":   {OpenCodeMD, "reviewer.md", "---\nmode: subagent\n---\n", "no description"},
		"codex bad toml":     {CodexTOML, "reviewer.toml", "name = \n", "not valid TOML"},
		"codex no name":      {CodexTOML, "reviewer.toml", "description = \"x\"\ndeveloper_instructions = \"x\"\n", "has no name"},
		"codex mismatch":     {CodexTOML, "reviewer.toml", "name = \"auditor\"\ndescription = \"x\"\ndeveloper_instructions = \"x\"\n", "must match"},
		"codex no instr":     {CodexTOML, "reviewer.toml", "name = \"reviewer\"\ndescription = \"x\"\ndeveloper_instructions = \"  \"\n", "developer_instructions"},
		"codex no desc":      {CodexTOML, "reviewer.toml", "name = \"reviewer\"\ndeveloper_instructions = \"x\"\n", "no description"},
		"codex name type":    {CodexTOML, "reviewer.toml", "name = 3\n", "name must be a string"},
	} {
		t.Run(name, func(t *testing.T) {
			f, _ := Lookup(tc.format)
			d := f.Parse(tc.file, []byte(tc.in))
			if d.Err == nil || !strings.Contains(d.Err.Error(), tc.want) {
				t.Errorf("Err = %v, want %q", d.Err, tc.want)
			}
			if d.Description != "" || d.Risky != nil {
				t.Errorf("an invalid definition must carry no metadata: %+v", d)
			}
		})
	}
}
