package broker

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/berth-ai/berth/internal/config"
)

const (
	anthRepo     = "https://github.com/anthropics/skills"
	skillCommit3 = "fedcba9876543210fedcba9876543210fedcba98"
)

// addSource adds anthropics/skills at main, the whole repository, through
// the broker; extra is more JSON fields, each starting with a comma.
func addSource(t *testing.T, tb *testBroker, extra string) Job {
	t.Helper()
	j := skillJob(t, tb, "skills.sources.add", `{"repo":"`+anthRepo+`","ref":"main"`+extra+`}`)
	if j.State != StateSucceeded {
		t.Fatalf("add = %s", j.Result)
	}
	return j
}

func result(t *testing.T, j Job) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(j.Result, &m); err != nil {
		t.Fatalf("result %s: %v", j.Result, err)
	}
	return m
}

func sourcesNow(t *testing.T, tb *testBroker) (map[string]config.Source, int) {
	t.Helper()
	cfg, err := tb.b.Store.Load()
	if err != nil {
		t.Fatal(err)
	}
	return cfg.Skills.Sources, cfg.Revision
}

// applyNow applies patch on top of the current revision.
func applyNow(t *testing.T, tb *testBroker, patch string) (int, map[string]any) {
	t.Helper()
	_, rev := sourcesNow(t, tb)
	return tb.verb(t, "config.apply", fmt.Sprintf(`{"base_revision":%d,"patch":%s}`, rev, patch))
}

// attach is the patch that attaches name of anthropics-skills to every agent.
func attach(name string) string {
	return `{"skills":{"sources":{"anthropics-skills":{"attached":{"` + name + `":{}}}}}}`
}

// diffNames lists the names of a preview's diff rows.
func diffNames(v any) string {
	var names []string
	for _, r := range v.([]any) {
		names = append(names, r.(map[string]any)["name"].(string))
	}
	return fmt.Sprint(names)
}

func TestSourcesPreviewNew(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	j := skillJob(t, tb, "skills.sources.preview", `{"repo":"`+anthRepo+`","ref":"main","path":"skills"}`)
	r := result(t, j)
	found, _ := r["found"].(map[string]any)
	if j.State != StateSucceeded || r["commit"] != skillCommit || r["id"] != "anthropics-skills" || r["exists"] != "" || len(found) != 4 {
		t.Fatalf("preview = %s", j.Result)
	}
	if bad := found["bad"].(map[string]any); bad["path"] != "skills/bad" || bad["error"] != "SKILL.md has no description" || bad["description"] != nil {
		t.Errorf("error row = %v", bad)
	}
	if got := lastScan(t, tb); got != "skills scan --json --repo "+anthRepo+" --ref main --path skills" {
		t.Errorf("scan = %s", got)
	}
	if srcs, rev := sourcesNow(t, tb); len(srcs) != 0 || rev != 0 {
		t.Errorf("a preview saved: %v %d", srcs, rev)
	}
}

func TestSourcesPreviewNewSaysExists(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	r := result(t, skillJob(t, tb, "skills.sources.preview", `{"repo":"`+anthRepo+`","ref":"main"}`))
	if r["exists"] != "anthropics-skills" || r["id"] != "anthropics-skills-main" {
		t.Errorf("preview = %v", r)
	}
}

func TestSourcesAdd(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	r := result(t, addSource(t, tb, ""))
	if r["id"] != "anthropics-skills" || r["commit"] != skillCommit || r["revision"] != float64(1) ||
		fmt.Sprint(r["attached"]) != "[]" || fmt.Sprint(r["skipped"]) != "[]" {
		t.Fatalf("add = %v", r)
	}
	srcs, rev := sourcesNow(t, tb)
	s := srcs["anthropics-skills"]
	if rev != 1 || s.Repo != anthRepo || s.Ref != "main" || s.Path != "" || s.Commit != skillCommit || len(s.Attached) != 0 {
		t.Errorf("source = %+v", s)
	}
	if len(s.Found) != 4 || s.Found["pdf"].Description != "PDF tools" || s.Found["root"].Path != "" || s.Found["bad"].Valid() {
		t.Errorf("found = %+v", s.Found)
	}
	if got := lastScan(t, tb); got != "skills scan --json --repo "+anthRepo+" --ref main" {
		t.Errorf("scan = %s", got)
	}
	waitSkillRuns(t, tb, 1)
}

func TestSourcesAddAtCommitWithID(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, `,"id":"anth","commit":"`+skillCommit2+`"`)
	srcs, _ := sourcesNow(t, tb)
	if s := srcs["anth"]; s.Commit != skillCommit2 || s.Ref != "main" || s.Found["pdf"].Description != "PDF tools v2" {
		t.Errorf("source = %+v", s)
	}
	if got := lastScan(t, tb); !strings.Contains(got, "--ref "+skillCommit2) {
		t.Errorf("the add must scan the previewed commit: %s", got)
	}
}

func TestSourcesAddAttachAll(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	// Another source already gives docx to every agent.
	word := `{"skills":{"sources":{"word":{"repo":"https://github.com/acme/word","ref":"main","path":"","commit":"` + skillCommit +
		`","found":{"docx":{"path":"docx","description":"Word"}},"attached":{"docx":{}}}}}}`
	if code, out := applyNow(t, tb, word); code != 200 {
		t.Fatalf("apply = %d %v", code, out)
	}
	r := result(t, addSource(t, tb, `,"attach_all":true`))
	if fmt.Sprint(r["attached"]) != "[pdf root]" || fmt.Sprint(r["skipped"]) != "[docx]" {
		t.Fatalf("add = %v", r)
	}
	srcs, _ := sourcesNow(t, tb)
	if a := srcs["anthropics-skills"].Attached; len(a) != 2 || !a["pdf"].Enabled || a["pdf"].Agents != nil {
		t.Errorf("attached = %+v", a)
	}
}

func TestSourcesAddRefusals(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	waitSkillRuns(t, tb, 1)
	for name, tc := range map[string]struct{ body, code string }{
		"same source": {`{"repo":"` + anthRepo + `","ref":"main"}`, "source_exists"},
		"id taken":    {`{"repo":"` + anthRepo + `","ref":"v2","id":"anthropics-skills"}`, "id_exists"},
		"bad id":      {`{"repo":"` + anthRepo + `","ref":"v2","id":"Bad"}`, "invalid_request"},
		"bad repo":    {`{"repo":"http://example.com/a/b","ref":"main"}`, "invalid_request"},
		"bad ref":     {`{"repo":"` + anthRepo + `","ref":"-x"}`, "invalid_request"},
		"bad path":    {`{"repo":"` + anthRepo + `","ref":"v2","path":"../x"}`, "invalid_request"},
		"bad commit":  {`{"repo":"` + anthRepo + `","ref":"v2","commit":"abc"}`, "invalid_request"},
	} {
		t.Run(name, func(t *testing.T) {
			before := len(tb.b.Jobs.List())
			code, out := tb.verb(t, "skills.sources.add", tc.body)
			if code != 400 || errCode(out) != tc.code || len(tb.b.Jobs.List()) != before {
				t.Errorf("= %d %v (jobs %d → %d)", code, out, before, len(tb.b.Jobs.List()))
			}
		})
	}
}

func TestSourcesPreviewExisting(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	if code, out := applyNow(t, tb, attach("pdf")); code != 200 {
		t.Fatalf("attach = %d %v", code, out)
	}
	same := result(t, skillJob(t, tb, "skills.sources.preview", `{"id":"anthropics-skills"}`))
	if same["changed"] != false || same["commit"] != skillCommit || diffNames(same["removed"]) != "[]" {
		t.Errorf("unchanged = %v", same)
	}
	d := result(t, skillJob(t, tb, "skills.sources.preview", `{"id":"anthropics-skills","ref":"v3"}`))
	if d["changed"] != true || d["from"] != skillCommit || d["commit"] != skillCommit3 || d["ref"] != "v3" {
		t.Fatalf("diff = %v", d)
	}
	for kind, want := range map[string]string{"added": "[xlsx]", "removed": "[bad root]", "moved": "[docx]", "described": "[pdf]"} {
		if got := diffNames(d[kind]); got != want {
			t.Errorf("%s = %s, want %s", kind, got, want)
		}
	}
	if m := d["moved"].([]any)[0].(map[string]any); m["from"] != "skills/docx" || m["path"] != "skills/word" || m["attached"] != false {
		t.Errorf("moved = %v", m)
	}
	if p := d["described"].([]any)[0].(map[string]any); p["description"] != "PDF tools v3" || p["attached"] != true {
		t.Errorf("described = %v", p)
	}
	if _, rev := sourcesNow(t, tb); rev != 2 {
		t.Errorf("a preview saved: revision %d", rev)
	}
	if code, out := tb.verb(t, "skills.sources.preview", `{"id":"nope"}`); code != 404 || errCode(out) != "unknown_source" {
		t.Errorf("unknown = %d %v", code, out)
	}
	if code, _ := tb.verb(t, "skills.sources.preview", `{"id":"anthropics-skills","repo":"`+anthRepo+`"}`); code != 400 {
		t.Errorf("id with repo = %d", code)
	}
}

func TestConfigApplyChecksNewAttachments(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	if code, out := applyNow(t, tb, attach("pdf")); code != 200 {
		t.Fatalf("attach pdf = %d %v", code, out)
	}
	if code, out := applyNow(t, tb, attach("nope")); code != 400 || !strings.Contains(fmt.Sprint(out), "anthropics-skills has no skill named nope") {
		t.Errorf("unknown name = %d %v", code, out)
	}
	if code, out := applyNow(t, tb, attach("bad")); code != 400 || !strings.Contains(fmt.Sprint(out), "bad can't be attached: SKILL.md has no description") {
		t.Errorf("error row = %d %v", code, out)
	}
	// An existing attachment stays patchable after its row is gone.
	if code, out := applyNow(t, tb, `{"skills":{"sources":{"anthropics-skills":{"found":{"pdf":null}}}}}`); code != 200 {
		t.Fatalf("drop the row = %d %v", code, out)
	}
	if code, out := applyNow(t, tb, `{"skills":{"sources":{"anthropics-skills":{"attached":{"pdf":{"enabled":false}}}}}}`); code != 200 {
		t.Errorf("patch a missing attachment = %d %v", code, out)
	}
}

func TestConfigApplyRefusesSecondProvider(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	if j := skillJob(t, tb, "skills.sources.add", `{"repo":"`+anthRepo+`","ref":"v2"}`); j.State != StateSucceeded {
		t.Fatalf("add v2 = %s", j.Result)
	}
	if code, out := applyNow(t, tb, attach("pdf")); code != 200 {
		t.Fatalf("attach = %d %v", code, out)
	}
	code, out := applyNow(t, tb, `{"skills":{"sources":{"anthropics-skills-v2":{"attached":{"pdf":{}}}}}}`)
	if code != 400 || !strings.Contains(fmt.Sprint(out), "every agent already gets pdf from anthropics-skills") {
		t.Errorf("second provider = %d %v", code, out)
	}
}

func TestSourcesUpdateReplacesFound(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	applyNow(t, tb, `{"skills":{"sources":{"anthropics-skills":{"attached":{"pdf":{},"docx":{"agents":["agent-a"]}}}}}}`)
	j := skillJob(t, tb, "skills.sources.update", `{"id":"anthropics-skills","ref":"v2","commit":"`+skillCommit2+`"}`)
	r := result(t, j)
	if j.State != StateSucceeded || r["changed"] != true || r["commit"] != skillCommit2 || r["revision"] != float64(3) || fmt.Sprint(r["missing"]) != "[]" {
		t.Fatalf("update = %s", j.Result)
	}
	srcs, _ := sourcesNow(t, tb)
	s := srcs["anthropics-skills"]
	if s.Ref != "v2" || s.Commit != skillCommit2 || len(s.Found) != 2 || s.Found["pdf"].Description != "PDF tools v2" {
		t.Errorf("source = %+v (root and bad must be gone)", s)
	}
	if len(s.Attached) != 2 || s.Attached["docx"].Agents[0] != "agent-a" {
		t.Errorf("attachments = %+v", s.Attached)
	}
	if got := lastScan(t, tb); got != "skills scan --json --repo "+anthRepo+" --ref "+skillCommit2 {
		t.Errorf("the update must scan the previewed commit: %s", got)
	}
}

func TestSourcesUpdateReportsMissing(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	applyNow(t, tb, attach("root"))
	r := result(t, skillJob(t, tb, "skills.sources.update", `{"id":"anthropics-skills","commit":"`+skillCommit2+`"}`))
	if fmt.Sprint(r["missing"]) != "[root]" {
		t.Fatalf("update = %v", r)
	}
	srcs, _ := sourcesNow(t, tb)
	if s := srcs["anthropics-skills"]; s.Ref != "main" || !slices.Equal(s.Missing(), []string{"root"}) {
		t.Errorf("source = %+v", s)
	}
}

func TestSourcesUpdateUnchanged(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	r := result(t, skillJob(t, tb, "skills.sources.update", `{"id":"anthropics-skills","commit":"`+skillCommit+`"}`))
	if r["changed"] != false || r["revision"] != float64(1) {
		t.Errorf("update = %v", r)
	}
}

func TestSourcesUpdateRefusals(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	for name, tc := range map[string]struct {
		body string
		code int
		err  string
	}{
		"unknown":   {`{"id":"nope","commit":"` + skillCommit + `"}`, 404, "unknown_source"},
		"no commit": {`{"id":"anthropics-skills"}`, 400, "invalid_request"},
		"bad ref":   {`{"id":"anthropics-skills","ref":"a..b","commit":"` + skillCommit + `"}`, 400, "invalid_request"},
		"extra":     {`{"id":"anthropics-skills","commit":"` + skillCommit + `","path":"x"}`, 400, "invalid_request"},
	} {
		t.Run(name, func(t *testing.T) {
			if code, out := tb.verb(t, "skills.sources.update", tc.body); code != tc.code || errCode(out) != tc.err {
				t.Errorf("= %d %v", code, out)
			}
		})
	}
}

func TestSourcesRemove(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	applyNow(t, tb, attach("pdf"))
	waitSkillRuns(t, tb, 2)
	code, out := tb.verb(t, "skills.sources.remove", `{"id":"anthropics-skills"}`)
	if code != 200 || out["id"] != "anthropics-skills" || out["revision"] != float64(3) {
		t.Fatalf("remove = %d %v", code, out)
	}
	if srcs, _ := sourcesNow(t, tb); len(srcs) != 0 {
		t.Errorf("sources = %v", srcs)
	}
	waitSkillRuns(t, tb, 3)
	if code, out := tb.verb(t, "skills.sources.remove", `{"id":"anthropics-skills"}`); code != 404 || errCode(out) != "unknown_source" {
		t.Errorf("again = %d %v", code, out)
	}
}

func TestConfigUpgrade(t *testing.T) {
	tb := newTestBroker(t)
	five := `{"schema":5,"revision":9,"skills":{"pdf":{"repo":"` + anthRepo + `","path":"skills/pdf","ref":"main","commit":"` + skillCommit + `","description":"PDF tools","agents":null,"enabled":true}}}`
	code, out := tb.verb(t, "config.upgrade", `{"config":`+five+`}`)
	if code != 200 {
		t.Fatalf("upgrade = %d %v", code, out)
	}
	cfg := out["config"].(map[string]any)
	src := cfg["skills"].(map[string]any)["sources"].(map[string]any)["anthropics-skills"].(map[string]any)
	if cfg["schema"] != float64(config.Schema) || src["commit"] != skillCommit || src["path"] != "skills" {
		t.Errorf("upgraded = %v", cfg)
	}
	if _, rev := sourcesNow(t, tb); rev != 0 {
		t.Error("config.upgrade changed the config")
	}
	for _, body := range []string{`{"config":{"schema":10}}`, `{"config":[1]}`, `{}`} {
		if code, out := tb.verb(t, "config.upgrade", body); code != 400 {
			t.Errorf("%s = %d %v", body, code, out)
		}
	}
}

// staleSources adds anthropics-skills at main and anthropics-skills-v2 at
// v2, then points both at skillCommit3 as if upstream had moved since.
func staleSources(t *testing.T, tb *testBroker) {
	t.Helper()
	addSource(t, tb, "")
	if j := skillJob(t, tb, "skills.sources.add", `{"repo":"`+anthRepo+`","ref":"v2"}`); j.State != StateSucceeded {
		t.Fatalf("add v2 = %s", j.Result)
	}
	patch := `{"skills":{"sources":{"anthropics-skills":{"commit":"` + skillCommit3 + `"},"anthropics-skills-v2":{"commit":"` + skillCommit3 + `"}}}}`
	if code, out := applyNow(t, tb, patch); code != 200 {
		t.Fatalf("stale = %d %v", code, out)
	}
}

func TestSourcesCheck(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	staleSources(t, tb)
	patch := `{"skills":{"sources":{"gone":{"repo":"https://github.com/acme/skills","ref":"nope","path":"","commit":"` + skillCommit +
		`","found":{},"attached":{}},"anthropics-skills-v2":{"commit":"` + skillCommit2 + `"}}}}`
	if code, out := applyNow(t, tb, patch); code != 200 {
		t.Fatalf("add gone = %d %v", code, out)
	}
	_, before := sourcesNow(t, tb)
	j := skillJob(t, tb, "skills.sources.check", `{}`)
	if j.State != StateSucceeded {
		t.Fatalf("check = %s", j.Result)
	}
	rows := map[string]map[string]any{}
	for _, r := range result(t, j)["sources"].([]any) {
		m := r.(map[string]any)
		rows[m["id"].(string)] = m
	}
	if r := rows["anthropics-skills"]; r["changed"] != true || r["from"] != skillCommit3 || r["commit"] != skillCommit || r["ref"] != "main" {
		t.Errorf("stale = %v", r)
	}
	if r := rows["anthropics-skills-v2"]; r["changed"] != false || r["commit"] != skillCommit2 || r["error"] != nil {
		t.Errorf("current = %v", r)
	}
	if r := rows["gone"]; r["changed"] != false || r["error"].(map[string]any)["code"] != "ref_not_found" || diffNames(r["added"]) != "[]" {
		t.Errorf("failed = %v", r)
	}
	if _, rev := sourcesNow(t, tb); rev != before {
		t.Errorf("a check saved: revision %d, was %d", rev, before)
	}
	if code, _ := tb.verb(t, "skills.sources.check", `{"id":"x"}`); code != 400 {
		t.Errorf("extra field = %d", code)
	}
}

// A new commit that leaves the source's folder as it was is no update.
func TestSourcesCheckIgnoresCommitsOutsideTheFolder(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	patch := `{"skills":{"sources":{"quiet":{"repo":"https://github.com/acme/skills","ref":"quiet","path":"skills","commit":"` + skillCommit +
		`","found":{"pdf":{"path":"skills/pdf","description":"PDF tools"}},"attached":{}}}}}`
	if code, out := applyNow(t, tb, patch); code != 200 {
		t.Fatalf("add quiet = %d %v", code, out)
	}
	j := skillJob(t, tb, "skills.sources.check", `{}`)
	if j.State != StateSucceeded {
		t.Fatalf("check = %s", j.Result)
	}
	if !strings.Contains(lastScan(t, tb), "--since "+skillCommit) {
		t.Errorf("the check did not compare with the pinned commit: %s", lastScan(t, tb))
	}
	r := result(t, j)["sources"].([]any)[0].(map[string]any)
	if r["changed"] != false || r["commit"] != skillCommit || r["from"] != skillCommit || diffNames(r["described"]) != "[]" {
		t.Errorf("quiet = %v", r)
	}
	j = skillJob(t, tb, "skills.sources.preview", `{"id":"quiet"}`)
	if r := result(t, j); j.State != StateSucceeded || r["changed"] != false || r["commit"] != skillCommit {
		t.Errorf("preview = %s %v", j.State, r)
	}
}

func TestSourcesUpdateAll(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	staleSources(t, tb)
	applyNow(t, tb, attach("root"))
	_, before := sourcesNow(t, tb)
	j := skillJob(t, tb, "skills.sources.update_all", `{"updates":[`+
		`{"id":"anthropics-skills","ref":"main","commit":"`+skillCommit2+`"},`+
		`{"id":"anthropics-skills-v2","ref":"v2","commit":"`+skillCommit2+`"}]}`)
	r := result(t, j)
	if j.State != StateSucceeded || r["changed"] != true || r["revision"] != float64(before+1) || fmt.Sprint(r["failed"]) != "[]" {
		t.Fatalf("update all = %s", j.Result)
	}
	if got := fmt.Sprint(r["updated"]); !strings.Contains(got, "id:anthropics-skills missing:[root]") || !strings.Contains(got, "id:anthropics-skills-v2 missing:[]") {
		t.Errorf("updated = %s", got)
	}
	srcs, _ := sourcesNow(t, tb)
	for _, id := range []string{"anthropics-skills", "anthropics-skills-v2"} {
		if s := srcs[id]; s.Commit != skillCommit2 || len(s.Found) != 2 {
			t.Errorf("%s = %+v", id, s)
		}
	}
	if srcs["anthropics-skills"].Ref != "main" {
		t.Errorf("an update all must keep the ref: %+v", srcs["anthropics-skills"])
	}

	// Again: nothing moves, and nothing is written.
	j = skillJob(t, tb, "skills.sources.update_all", `{"updates":[{"id":"anthropics-skills-v2","commit":"`+skillCommit2+`"}]}`)
	if r := result(t, j); j.State != StateSucceeded || r["changed"] != false || fmt.Sprint(r["unchanged"]) != "[anthropics-skills-v2]" {
		t.Errorf("unchanged = %s", j.Result)
	}
}

func TestSourcesUpdateAllPartial(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	staleSources(t, tb)
	j := skillJob(t, tb, "skills.sources.update_all", `{"updates":[`+
		`{"id":"anthropics-skills","commit":"`+badCommit+`"},`+
		`{"id":"anthropics-skills-v2","commit":"`+skillCommit2+`"}]}`)
	r := result(t, j)
	if j.State != StateFailed || r["changed"] != true || !strings.Contains(fmt.Sprint(r["error"]), "Could not update anthropics-skills;") {
		t.Fatalf("partial = %s", j.Result)
	}
	if f := r["failed"].([]any); len(f) != 1 || f[0].(map[string]any)["code"] != "commit_not_found" {
		t.Errorf("failed = %v", f)
	}
	srcs, _ := sourcesNow(t, tb)
	if srcs["anthropics-skills"].Commit != skillCommit3 || srcs["anthropics-skills-v2"].Commit != skillCommit2 {
		t.Errorf("sources = %+v", srcs)
	}
}

func TestSourcesUpdateAllRefusals(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	addSource(t, tb, "")
	one := func(extra string) string {
		return `{"id":"anthropics-skills","commit":"` + skillCommit + `"` + extra + `}`
	}
	for name, tc := range map[string]struct {
		body string
		code int
		err  string
	}{
		"none":      {`{"updates":[]}`, 400, "invalid_request"},
		"unknown":   {`{"updates":[{"id":"nope","commit":"` + skillCommit + `"}]}`, 404, "unknown_source"},
		"twice":     {`{"updates":[` + one("") + `,` + one("") + `]}`, 400, "invalid_request"},
		"no commit": {`{"updates":[{"id":"anthropics-skills"}]}`, 400, "invalid_request"},
		"other ref": {`{"updates":[` + one(`,"ref":"v2"`) + `]}`, 400, "source_changed"},
		"extra":     {`{"updates":[` + one(`,"path":"x"`) + `]}`, 400, "invalid_request"},
	} {
		t.Run(name, func(t *testing.T) {
			if code, out := tb.verb(t, "skills.sources.update_all", tc.body); code != tc.code || errCode(out) != tc.err {
				t.Errorf("= %d %v", code, out)
			}
		})
	}
}

func TestWellKnownSources(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	fakeScan(t, tb)
	index := "https://docs.example.org/.well-known/agent-skills/index.json"
	j := skillJob(t, tb, "skills.sources.preview", `{"kind":"well-known","repo":"https://www.docs.example.org","ref":"","path":""}`)
	if r := result(t, j); j.State != StateSucceeded || r["commit"] != siteDigest || r["id"] != "docs-example-org" || r["index"] != index {
		t.Fatalf("preview = %s %v", j.State, r)
	}
	if !strings.Contains(lastScan(t, tb), "--kind well-known --repo https://www.docs.example.org") || strings.Contains(lastScan(t, tb), "--ref") {
		t.Errorf("scan = %s", lastScan(t, tb))
	}
	if code, out := tb.verb(t, "skills.sources.add", `{"kind":"well-known","repo":"https://docs.example.org","ref":"main"}`); code != 422 && code != 400 {
		t.Errorf("a ref = %d %v", code, out)
	}
	j = skillJob(t, tb, "skills.sources.add", `{"kind":"well-known","repo":"https://www.docs.example.org","commit":"`+siteDigest+`","attach_all":true}`)
	if j.State != StateSucceeded {
		t.Fatalf("add = %s", j.Result)
	}
	srcs, _ := sourcesNow(t, tb)
	src := srcs["docs-example-org"]
	if src.Kind != config.KindWellKnown || src.Repo != index || src.Commit != siteDigest || src.Ref != "" || src.Path != "" {
		t.Errorf("source = %+v", src)
	}
	if f := src.Found["docx"]; f.Type != "archive" || f.URL != "https://docs.example.org/docx" || f.Path != "docx" || !config.ValidDigest(f.Digest) {
		t.Errorf("docx = %+v", f)
	}
	if len(src.Attached) != 2 {
		t.Errorf("attached = %v", src.Attached)
	}
	// Adding the same site again is refused by its index URL.
	if j := skillJob(t, tb, "skills.sources.add", `{"kind":"well-known","repo":"https://docs.example.org/guide"}`); j.State != StateFailed || !strings.Contains(string(j.Result), "source_exists") {
		t.Errorf("a second add = %s %s", j.State, j.Result)
	}
	// The check compares with the pinned digest and reports no update.
	j = skillJob(t, tb, "skills.sources.check", `{}`)
	if !strings.Contains(lastScan(t, tb), "--since "+siteDigest) {
		t.Errorf("check scan = %s", lastScan(t, tb))
	}
	if r := result(t, j)["sources"].([]any)[0].(map[string]any); r["changed"] != false || r["commit"] != siteDigest {
		t.Errorf("check = %v", r)
	}
	// An update to a digest the site no longer serves is refused.
	j = skillJob(t, tb, "skills.sources.update", `{"id":"docs-example-org","commit":"`+siteDigest2+`"}`)
	if j.State != StateFailed || !strings.Contains(string(j.Result), "source_changed") {
		t.Errorf("stale update = %s %s", j.State, j.Result)
	}
	if code, _ := tb.verb(t, "skills.sources.update", `{"id":"docs-example-org","commit":"`+skillCommit+`"}`); code == 202 {
		t.Error("a git commit pinned a well-known source")
	}
}

// lockJSON is a workspace's skills-lock.json as berth workspaces
// skills-lock reports it: pdf and docx from acme/skills at skillCommit (in
// folders whose common one is the root, as the fake scan answers),
// present already in .agents/skills, local from a source Berth cannot add,
// and guide from a website that does not list it.
const lockJSON = `{"schema":1,"found":true,"version":2,"skills":[` +
	`{"name":"docx","source":"acme/skills","source_type":"github","repo":"https://github.com/acme/skills","ref":"main","commit":"` + skillCommit + `","folder":"docx","installed":"absent"},` +
	`{"name":"guide","source":"docs.example.org","source_type":"well-known","kind":"well-known","repo":"https://docs.example.org","folder":"","installed":"absent"},` +
	`{"name":"local","source":"./x","source_type":"local","folder":"","installed":"absent","reason":"Berth cannot add skills from a local source"},` +
	`{"name":"pdf","source":"acme/skills","source_type":"github","repo":"https://github.com/acme/skills","ref":"main","commit":"` + skillCommit + `","folder":"skills/pdf","installed":"absent"},` +
	`{"name":"present","source":"acme/skills","source_type":"github","repo":"https://github.com/acme/skills","ref":"main","folder":"skills/present","installed":"match"}]}`

func TestWorkspaceSkillsLock(t *testing.T) {
	tb := newTestBroker(t)
	withSkills(t, tb)
	withWorkspaces(t, tb)
	fakeScan(t, tb)
	addWorkspace(t, tb, "api", "acme/api")
	addWorkspace(t, tb, "web", "acme/web")
	code, out := tb.verb(t, "workspaces.skills_lock", `{"id":"api"}`)
	if code != 200 || out["found"] != true || len(out["skills"].([]any)) != 5 {
		t.Fatalf("read = %d %v", code, out)
	}
	if code, _ := tb.verb(t, "workspaces.skills_lock", `{"id":"nope"}`); code != 404 {
		t.Errorf("unknown workspace = %d", code)
	}
	j := skillJob(t, tb, "workspaces.skills_lock.add", `{"id":"api","names":["pdf","docx","present","local","guide"]}`)
	if j.State != StateSucceeded {
		t.Fatalf("add = %s", j.Result)
	}
	r := result(t, j)
	if fmt.Sprint(r["added"]) != "[map[name:docx source:acme-skills] map[name:pdf source:acme-skills]]" || fmt.Sprint(r["sources"]) != "[acme-skills]" {
		t.Errorf("added = %v, sources %v", r["added"], r["sources"])
	}
	reasons := map[string]string{}
	for _, s := range r["skipped"].([]any) {
		m := s.(map[string]any)
		reasons[m["name"].(string)] = m["reason"].(string)
	}
	for name, want := range map[string]string{"present": "already has it", "local": "cannot add", "guide": "no valid skill"} {
		if !strings.Contains(reasons[name], want) {
			t.Errorf("%s skipped for %q, want %q", name, reasons[name], want)
		}
	}
	srcs, _ := sourcesNow(t, tb)
	src := srcs["acme-skills"]
	if src.Repo != "https://github.com/acme/skills" || src.Ref != "main" || src.Path != "" || src.Commit != skillCommit {
		t.Errorf("source = %+v", src)
	}
	if a := src.Attached["pdf"]; !a.Enabled || a.Agents == nil || len(a.Agents) != 0 || a.Workspaces["api"] != config.ModeLink {
		t.Errorf("pdf attachment = %+v", a)
	}
	// The workspace now gets pdf; asking again changes nothing.
	_, out = tb.verb(t, "workspaces.skills_lock", `{"id":"api"}`)
	for _, s := range out["skills"].([]any) {
		if m := s.(map[string]any); m["name"] == "pdf" && m["provider"] != "acme-skills" {
			t.Errorf("pdf provider = %v", m["provider"])
		}
	}
	j = skillJob(t, tb, "workspaces.skills_lock.add", `{"id":"api","names":["pdf"]}`)
	if r := result(t, j); len(r["added"].([]any)) != 0 || !strings.Contains(fmt.Sprint(r["skipped"]), "already gets it from acme-skills") {
		t.Errorf("again = %v", r)
	}
	// Another workspace reuses the source and keeps the first one's link.
	j = skillJob(t, tb, "workspaces.skills_lock.add", `{"id":"web","names":["pdf"]}`)
	if r := result(t, j); fmt.Sprint(r["sources"]) != "[]" || len(r["added"].([]any)) != 1 {
		t.Errorf("web = %v", r)
	}
	srcs, _ = sourcesNow(t, tb)
	if ws := srcs["acme-skills"].Attached["pdf"].Workspaces; ws["api"] != config.ModeLink || ws["web"] != config.ModeLink {
		t.Errorf("pdf workspaces = %v", ws)
	}
}

func TestCommonFolder(t *testing.T) {
	for _, tc := range []struct {
		in   []string
		want string
	}{
		{[]string{"skills/pdf", "skills/docx"}, "skills"},
		{[]string{"skills/pdf"}, "skills/pdf"},
		{[]string{"skills/pdf", "docx"}, ""},
		{[]string{"a/b/c", "a/b/d/e"}, "a/b"},
		{[]string{"skills/pdf", "skills-extra/x"}, ""},
		{[]string{"", "skills/pdf"}, ""},
	} {
		if got := commonFolder(tc.in); got != tc.want {
			t.Errorf("commonFolder(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
