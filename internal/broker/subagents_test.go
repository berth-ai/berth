package broker

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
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

const agentsRepo = "https://github.com/acme/agents"

// fakeSubagentScan makes Home.Berth answer `subagents scan`, logging its
// arguments to scan.log. Ref nope is not found; ref v2 (or commit
// skillCommit2) drops planner and makes reviewer safe. Any other ref is
// skillCommit with a broken file, planner and reviewer, which sets hooks.
func fakeSubagentScan(t *testing.T, tb *testBroker) {
	t.Helper()
	row := func(name, desc, risky string) string {
		r := `{"path":".claude/agents/` + name + `.md","name":"` + name + `","description":"` + desc + `"`
		if risky != "" {
			r += `,"risky":["` + risky + `"]`
		}
		return r + `}`
	}
	at := func(commit string, rows ...string) string {
		return `echo '{"schema":2,"commit":"` + commit + `","format":"claude-md","subagents":[` + strings.Join(rows, ",") + `]}'`
	}
	script := `#!/bin/sh
echo "$*" >> "` + tb.dir + `/scan.log"
case "$*" in
  *"--ref nope"*) echo '{"schema":2,"error":{"code":"ref_not_found","step":"ref","message":"Ref nope not found in that repository"}}'; exit 1 ;;
  *"--ref v2"*|*"--ref ` + skillCommit2 + `"*) ` + at(skillCommit2, row("reviewer", "Reviews code v2", "")) + ` ;;
  *) ` + at(skillCommit, `{"path":".claude/agents/broken.agent.md","error":"the definition has no description"}`,
		row("planner", "Plans work", ""), row("reviewer", "Reviews code", "hooks")) + ` ;;
esac
`
	path := filepath.Join(tb.dir, "fake-berth")
	os.WriteFile(path, []byte(script), 0o755)
	tb.b.Home.Berth = path
}

func subagentSources(t *testing.T, tb *testBroker) map[string]config.Source {
	t.Helper()
	cfg, err := tb.b.Store.Load()
	if err != nil {
		t.Fatal(err)
	}
	return cfg.Subagents.Sources
}

// addAgents adds acme/agents at main, folder .claude/agents, in claude-md;
// extra is more JSON fields, each starting with a comma.
func addAgents(t *testing.T, tb *testBroker, extra string) Job {
	t.Helper()
	j := skillJob(t, tb, "subagents.sources.add", `{"repo":"`+agentsRepo+`","ref":"main","path":".claude/agents","format":"claude-md"`+extra+`}`)
	if j.State != StateSucceeded {
		t.Fatalf("add = %s", j.Result)
	}
	return j
}

func TestSubagentSourcesPreviewNew(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	j := skillJob(t, tb, "subagents.sources.preview", `{"repo":"`+agentsRepo+`","ref":"main","path":".claude/agents","format":"claude-md"}`)
	r := result(t, j)
	found, _ := r["found"].(map[string]any)
	if j.State != StateSucceeded || r["commit"] != skillCommit || r["id"] != "acme-agents" || r["format"] != "claude-md" || len(found) != 3 {
		t.Fatalf("preview = %s", j.Result)
	}
	if got := lastScan(t, tb); got != "subagents scan --json --format claude-md --repo "+agentsRepo+" --ref main --path .claude/agents" {
		t.Errorf("scan = %q", got)
	}
	if bad, _ := found["broken"].(map[string]any); bad["error"] != "the definition has no description" {
		t.Errorf("error row = %v", found)
	}
	if rev := found["reviewer"].(map[string]any); rev["risky"].([]any)[0] != "hooks" {
		t.Errorf("reviewer = %v", rev)
	}
}

func TestSubagentSourcesRefuseBadFields(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	for body, field := range map[string]string{
		`{"repo":"` + agentsRepo + `","ref":"main","path":"agents"}`:                                     "format",
		`{"repo":"` + agentsRepo + `","ref":"main","path":"agents","format":"yaml"}`:                     "format",
		`{"kind":"well-known","repo":"https://example.com","format":"claude-md"}`:                        "kind",
		`{"repo":"` + agentsRepo + `","ref":"main","path":"/agents","format":"claude-md"}`:               "path",
		`{"repo":"` + agentsRepo + `","ref":"main","path":"agents","format":"claude-md","commit":"abc"}`: "commit",
	} {
		code, out := tb.verb(t, "subagents.sources.add", body)
		fields, _ := out["error"].(map[string]any)["fields"].([]any)
		if code != 400 || len(fields) != 1 || fields[0].(map[string]any)["field"] != field {
			t.Errorf("%s = %d %v, want field %s", body, code, out, field)
		}
	}
	// A skills source takes no format.
	if code, out := tb.verb(t, "skills.sources.preview", `{"repo":"`+anthRepo+`","ref":"main","format":"claude-md"}`); code != 400 {
		t.Errorf("skills with a format = %d %v", code, out)
	}
}

func TestSubagentSourcesAdd(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	r := result(t, addAgents(t, tb, `,"attach_all":true`))
	if r["id"] != "acme-agents" || diffNamesOf(r["attached"]) != "[planner]" || diffNamesOf(r["held"]) != "[reviewer]" {
		t.Fatalf("add = %v", r)
	}
	src := subagentSources(t, tb)["acme-agents"]
	if src.Format != "claude-md" || src.Commit != skillCommit || src.Path != ".claude/agents" || len(src.Found) != 3 {
		t.Errorf("source = %+v", src)
	}
	if _, ok := src.Attached["reviewer"]; ok || len(src.Attached) != 1 {
		t.Errorf("attached = %v", src.Attached)
	}
	if !slices.Equal(src.Found["reviewer"].Risky, []string{"hooks"}) {
		t.Errorf("reviewer = %+v", src.Found["reviewer"])
	}
	if s, _ := tb.b.Store.Load(); len(s.Skills.Sources) != 0 {
		t.Errorf("skills = %v", s.Skills.Sources)
	}
	waitSubagentRuns(t, tb, 1)
	waitSkillRuns(t, tb, 0)

	// The same folder in the same format is taken; in another it is not.
	if code, out := tb.verb(t, "subagents.sources.add", `{"repo":"`+agentsRepo+`","ref":"main","path":".claude/agents","format":"claude-md"}`); code != 400 || errCode(out) != "source_exists" {
		t.Errorf("duplicate = %d %v", code, out)
	}
	j := skillJob(t, tb, "subagents.sources.add", `{"repo":"`+agentsRepo+`","ref":"main","path":".claude/agents","format":"gemini-md","id":"gem"}`)
	if j.State != StateSucceeded || subagentSources(t, tb)["gem"].Format != "gemini-md" {
		t.Errorf("other format = %s", j.Result)
	}
}

func TestSubagentSourcesAddAcceptsRisky(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	r := result(t, addAgents(t, tb, `,"attach_all":true,"accept_risky":true`))
	if diffNamesOf(r["attached"]) != "[planner reviewer]" || diffNamesOf(r["held"]) != "[]" {
		t.Fatalf("add = %v", r)
	}
}

func TestSubagentAttachChecksFound(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	addAgents(t, tb, "")
	for name, want := range map[string]string{"nobody": "has no definition named nobody", "broken": "can't be attached"} {
		code, out := applyNow(t, tb, `{"subagents":{"sources":{"acme-agents":{"attached":{"`+name+`":{}}}}}}`)
		if code != 400 || !strings.Contains(fmt.Sprint(out), want) {
			t.Errorf("attach %s = %d %v", name, code, out)
		}
	}
	if code, out := applyNow(t, tb, `{"subagents":{"sources":{"acme-agents":{"attached":{"reviewer":{}}}}}}`); code != 200 {
		t.Errorf("attach reviewer = %d %v", code, out)
	}
}

func TestSubagentSourcesUpdate(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	addAgents(t, tb, `,"attach_all":true,"accept_risky":true`)

	j := skillJob(t, tb, "subagents.sources.preview", `{"id":"acme-agents","ref":"v2"}`)
	r := result(t, j)
	if r["commit"] != skillCommit2 || diffNames(r["removed"]) != "[broken planner]" || diffNames(r["described"]) != "[reviewer]" {
		t.Fatalf("preview = %s", j.Result)
	}
	if !strings.Contains(lastScan(t, tb), "--format claude-md") || !strings.Contains(lastScan(t, tb), "--since "+skillCommit) {
		t.Errorf("scan = %s", lastScan(t, tb))
	}

	j = skillJob(t, tb, "subagents.sources.update", `{"id":"acme-agents","ref":"v2","commit":"`+skillCommit2+`"}`)
	r = result(t, j)
	if j.State != StateSucceeded || r["changed"] != true || diffNamesOf(r["missing"]) != "[planner]" {
		t.Fatalf("update = %s", j.Result)
	}
	src := subagentSources(t, tb)["acme-agents"]
	if src.Ref != "v2" || src.Commit != skillCommit2 || len(src.Found) != 1 || src.Found["reviewer"].Risky != nil {
		t.Errorf("source = %+v", src)
	}
	if code, _ := tb.verb(t, "subagents.sources.update", `{"id":"nobody","commit":"`+skillCommit2+`"}`); code != 404 {
		t.Errorf("unknown = %d", code)
	}
}

func TestSubagentSourcesCheckAndUpdateAll(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	addAgents(t, tb, "")
	if code, out := applyNow(t, tb, `{"subagents":{"sources":{"acme-agents":{"ref":"v2"}}}}`); code != 200 {
		t.Fatalf("move to v2 = %d %v", code, out)
	}
	j := skillJob(t, tb, "subagents.sources.check", `{}`)
	rows := result(t, j)["sources"].([]any)
	if j.State != StateSucceeded || len(rows) != 1 {
		t.Fatalf("check = %s", j.Result)
	}
	if r := rows[0].(map[string]any); r["changed"] != true || r["commit"] != skillCommit2 || r["ref"] != "v2" {
		t.Errorf("check row = %v", r)
	}
	j = skillJob(t, tb, "subagents.sources.update_all", `{"updates":[{"id":"acme-agents","ref":"v2","commit":"`+skillCommit2+`"}]}`)
	if r := result(t, j); j.State != StateSucceeded || len(r["updated"].([]any)) != 1 {
		t.Fatalf("update all = %s", j.Result)
	}
	if src := subagentSources(t, tb)["acme-agents"]; src.Commit != skillCommit2 {
		t.Errorf("commit = %s", src.Commit)
	}
	// The skills check sees no subagent sources.
	if j := skillJob(t, tb, "skills.sources.check", `{}`); len(result(t, j)["sources"].([]any)) != 0 {
		t.Errorf("skills check = %s", j.Result)
	}
}

func TestSubagentSourcesRemove(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	fakeSubagentScan(t, tb)
	addAgents(t, tb, "")
	if code, out := tb.verb(t, "skills.sources.remove", `{"id":"acme-agents"}`); code != 404 {
		t.Errorf("skills remove = %d %v", code, out)
	}
	if code, out := tb.verb(t, "subagents.sources.remove", `{"id":"acme-agents"}`); code != 200 {
		t.Fatalf("remove = %d %v", code, out)
	}
	if s := subagentSources(t, tb); len(s) != 0 {
		t.Errorf("sources = %v", s)
	}
}

// vendorReviewer attaches source fx's reviewer to workspace api only,
// vendored.
const vendorReviewer = `"subagents":{"sources":{"fx":{"repo":"https://github.com/acme/agents","ref":"main","path":"agents","format":"claude-md","commit":"` + skillCommit +
	`","found":{"reviewer":{"path":"agents/reviewer.md","description":"Reviews code"}},"attached":{"reviewer":{"enabled":true,"agents":[],"workspaces":{"api":"vendor"}}}}}}`

func TestSubagentVendorResolve(t *testing.T) {
	tb := newTestBroker(t)
	withSubagents(t, tb)
	log := withWorkspaces(t, tb)
	addWorkspace(t, tb, "api", "acme/api")
	apply(t, tb, vendorReviewer)
	waitSubagentRuns(t, tb, 2)

	_, out := tb.verb(t, "subagents.vendor.resolve", `{"source":"fx","name":"reviewer","workspace":"api","action":"overwrite"}`)
	if j := finishJob(t, tb, out); j.State != StateSucceeded || j.Verb != "subagents.vendor.resolve" {
		t.Fatalf("overwrite = %+v %s", j, j.Result)
	}
	if !slices.Contains(calls(log), "subagents vendor --json --workspace api --key fx/reviewer --action overwrite") {
		t.Errorf("calls = %v", calls(log))
	}
	waitSubagentRuns(t, tb, 3)

	_, out = tb.verb(t, "subagents.vendor.resolve", `{"source":"fx","name":"reviewer","workspace":"api","action":"release"}`)
	if j := finishJob(t, tb, out); j.State != StateSucceeded || resultOf(t, j)["changed"] != true {
		t.Fatalf("release = %+v %s", j, j.Result)
	}
	if cfg, _, _ := tb.b.snapshot(); len(cfg.Subagents.Sources["fx"].Attached) != 0 {
		t.Errorf("attachment kept: %+v", cfg.Subagents.Sources["fx"].Attached)
	}
}

// diffNamesOf prints a JSON list of names.
func diffNamesOf(v any) string {
	var names []string
	for _, n := range v.([]any) {
		names = append(names, n.(string))
	}
	return fmt.Sprint(names)
}
