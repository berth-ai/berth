package broker

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/runner"
	"github.com/berth-ai/berth/internal/skills"
)

// skillsSyncGroup serializes skills.sync runs; the skills.sources verbs
// use skillsGroup, so a scan can run during a sync.
const skillsSyncGroup = "skills-sync"

func sameSkills(a, b config.Skills) bool { return reflect.DeepEqual(a, b) }

// writeSkillsSettings publishes the sources to SkillsSettings, readable by
// the agent group.
func (b *Broker) writeSkillsSettings(s config.Skills) error {
	if b.SkillsSettings == "" {
		return nil
	}
	uid, gid := -1, -1
	if b.Agent != nil {
		uid, gid = 0, int(b.Agent.GID)
	}
	return config.WriteSkillsFile(b.SkillsSettings, s.Sources, uid, gid)
}

// skillsStale reports whether SkillsSettings differs from s.
func (b *Broker) skillsStale(s config.Skills) bool {
	if b.SkillsSettings == "" {
		return false
	}
	pub, err := config.ReadSkillsFile(b.SkillsSettings)
	return err != nil || !reflect.DeepEqual(pub, s.Sources)
}

// startSkillsSync runs the skills converger as a job.
func (b *Broker) startSkillsSync() {
	if b.Layer == nil || len(b.SkillsSync) == 0 {
		return
	}
	work := b.agentWork(b.SkillsSync[0], b.SkillsSync[1:], skills.SyncTimeout)
	if err := b.skillsRuns.start(b.Jobs, "skills.sync", skillsSyncGroup, work, "Skills changed during the run; running again."); err != nil {
		b.logf("WARNING: skills sync not started: %v", err)
	}
}

const (
	// skillsGroup serializes the skills.sources verbs.
	skillsGroup      = "skills"
	skillScanTimeout = 5 * time.Minute
)

// fieldError is a failure the panel shows next to a field of its dialog.
type fieldError struct {
	Code    string   `json:"code"`
	Message string   `json:"message"`
	Field   string   `json:"field,omitempty"`
	Left    []string `json:"left,omitempty"` // what a folder delete could not remove
}

func (e *fieldError) Error() string { return e.Message }

// normalMode answers setup and recovery the way config.apply does.
func (b *Broker) normalMode() (int, any, bool) {
	switch _, mode, _ := b.snapshot(); mode {
	case ModeSetup:
		code, v := fail(http.StatusConflict, "setup_required", "no login exists yet; finish setup first")
		return code, v, false
	case ModeRecovery:
		code, v := fail(http.StatusConflict, "recovery", "the config is unusable; revert it or reset it to the defaults first")
		return code, v, false
	}
	return 0, nil, true
}

// skillSourceError checks a source's repository (a well-known source's
// website) and ref; field is "" when both are fine.
func skillSourceError(kind, repo, ref string) (field, msg string) {
	switch kind {
	case config.KindGit:
		if msg := config.CheckSkillRepo(repo); msg != "" {
			return "repo", "The repository URL " + msg
		}
		if !config.ValidGitRef(ref) {
			return "ref", "The ref must be a branch, tag or commit"
		}
	case config.KindWellKnown:
		if msg := config.CheckSkillRepo(repo); msg != "" {
			return "repo", "The website URL " + strings.Replace(msg, "a repository URL such as https://github.com/owner/repo", "a URL such as https://example.com", 1)
		}
		if ref != "" {
			return "ref", "A website has no ref"
		}
	default:
		return "kind", fmt.Sprintf("The kind must be empty (a git repository) or %s", config.KindWellKnown)
	}
	return "", ""
}

// scanRow and skillScan are berth skills scan's answer, and berth
// subagents scan's, whose rows may list Risky keys.
type scanRow struct {
	Path        string   `json:"path"`
	Name        string   `json:"name,omitempty"`
	Description string   `json:"description,omitempty"`
	Risky       []string `json:"risky,omitempty"`
	Error       string   `json:"error,omitempty"`
	URL         string   `json:"url,omitempty"`
	Digest      string   `json:"digest,omitempty"`
	Type        string   `json:"type,omitempty"`
}

// Unchanged is true when the scanned skills are the ones the commit the
// scan was asked to compare with holds. Index is where a well-known scan
// found the site's index.
type skillScan struct {
	Commit    string    `json:"commit"`
	Index     string    `json:"index"`
	Unchanged bool      `json:"unchanged"`
	Skills    []scanRow `json:"skills"`
}

// scanTarget is what one berth skills scan reads: a repository at Ref
// over Paths (the whole tree when one is the root), or a website's index
// (Kind well-known, no Ref or Paths), compared with Since when it is set.
// With a Format it is berth subagents scan, reading that format's
// definitions instead.
type scanTarget struct {
	Kind, Format, Repo, Ref, Since string
	Paths                          []string
}

// sourceScan is source src at ref (its own when empty), compared with
// commit since.
func sourceScan(src config.Source, ref, since string) scanTarget {
	if src.Kind == config.KindWellKnown {
		return scanTarget{Kind: src.Kind, Repo: src.Repo, Since: since}
	}
	return scanTarget{Format: src.Format, Repo: src.Repo, Ref: cmp.Or(ref, src.Ref), Since: since, Paths: []string{src.Path}}
}

// scanJob runs the scan of t as agent in sec's group, then save with its
// answer.
func (b *Broker) scanJob(sec section, verb string, t scanTarget, save func(skillScan) (json.RawMessage, error)) (int, any) {
	return b.cliJob(verb, sec.group, scanArgs(t), skillScanTimeout, func(_ context.Context, _ io.Writer, stdout []byte) (json.RawMessage, error) {
		res, err := parseScan(stdout)
		if err != nil {
			return nil, err
		}
		return save(res)
	})
}

// scanArgs is berth skills scan over t, or berth subagents scan when t
// has a format.
func scanArgs(t scanTarget) []string {
	args := []string{"skills", "scan", "--json"}
	if t.Format != "" {
		args = []string{"subagents", "scan", "--json", "--format", t.Format}
	}
	if t.Kind != config.KindGit {
		args = append(args, "--kind", t.Kind)
	}
	args = append(args, "--repo", t.Repo)
	if t.Kind == config.KindGit {
		args = append(args, "--ref", t.Ref)
	}
	if t.Since != "" {
		args = append(args, "--since", t.Since)
	}
	if !slices.Contains(t.Paths, "") {
		for _, p := range t.Paths {
			args = append(args, "--path", p)
		}
	}
	return args
}

// parseScan reads either scan's answer; a subagents scan's rows become
// Skills.
func parseScan(stdout []byte) (skillScan, error) {
	var res struct {
		skillScan
		Subagents []scanRow `json:"subagents"`
	}
	if err := json.Unmarshal(stdout, &res); err != nil || res.Commit == "" {
		return skillScan{}, &fieldError{Code: "bad_output", Message: "berth scan printed no result"}
	}
	if res.Subagents != nil {
		res.Skills = res.Subagents
	}
	return res.skillScan, nil
}

// scanNow runs berth skills scan as agent inside a job, its stderr in log.
func (b *Broker) scanNow(ctx context.Context, log io.Writer, t scanTarget) (skillScan, error) {
	args := scanArgs(t)
	stdout, code, err := b.runCLI(ctx, log, args, skillScanTimeout)
	switch {
	case err != nil:
		return skillScan{}, &fieldError{Code: "scan_failed", Message: err.Error()}
	case code != 0:
		return skillScan{}, cliError(stdout, args)
	}
	return parseScan(stdout)
}

// pinnedScan checks that scan s of source kind is at commit want: a
// repository scanned at a commit always is, but a website may have moved
// on since the user looked.
func pinnedScan(kind, want string, s skillScan) error {
	if kind == config.KindWellKnown && s.Commit != want {
		return &fieldError{Code: "source_changed", Field: "commit",
			Message: "The site's skills changed since you looked; look again"}
	}
	return nil
}

// cliJob runs berth args as agent as job verb in group, then save with its
// stdout. The job fails when either step does; its result then carries
// the field.
func (b *Broker) cliJob(verb, group string, args []string, timeout time.Duration,
	save func(ctx context.Context, log io.Writer, stdout []byte) (json.RawMessage, error)) (int, any) {
	shown := append([]string{b.Home.Berth}, args...)
	job, err := b.Jobs.Start(verb, group, shown, func(ctx context.Context, out io.Writer) (int, json.RawMessage, error) {
		stdout, code, err := b.runCLI(ctx, out, args, timeout)
		switch {
		case err != nil:
			return -1, nil, err
		case code != 0:
			return code, fieldFailure(cliError(stdout, args)), nil
		}
		result, err := save(ctx, out, stdout)
		if err != nil {
			fmt.Fprintf(out, "error: %v\n", err)
			return 1, fieldFailure(err), nil
		}
		return 0, result, nil
	})
	if errors.Is(err, ErrJobRunning) {
		return fail(http.StatusConflict, "job_running", "%v", err)
	}
	if err != nil {
		return fail(http.StatusInternalServerError, "internal", "%v", err)
	}
	return http.StatusAccepted, map[string]any{"job": job}
}

// runCLI runs berth args as agent with its stderr in log, and returns its
// stdout and exit code; err means it could not run or timed out.
func (b *Broker) runCLI(ctx context.Context, log io.Writer, args []string, timeout time.Duration) ([]byte, int, error) {
	var stdout bytes.Buffer
	r := runner.Exec{Agent: b.Agent, Stdout: &stdout, Stderr: log}
	err := r.Run(ctx, runner.Cmd{Path: b.Home.Berth, Args: args, AsAgent: true, Timeout: timeout})
	var ee *exec.ExitError
	switch {
	case errors.As(err, &ee):
		return stdout.Bytes(), ee.ExitCode(), nil
	case err != nil:
		return nil, -1, err
	}
	return bytes.TrimSpace(stdout.Bytes()), 0, nil
}

// cliError turns berth's --json error, whose step names the field, into a
// fieldError.
func cliError(stdout []byte, args []string) *fieldError {
	var doc struct {
		Error struct{ Code, Step, Message string } `json:"error"`
	}
	if json.Unmarshal(bytes.TrimSpace(stdout), &doc) != nil || doc.Error.Code == "" {
		name := strings.Join(args[:min(2, len(args))], " ")
		return &fieldError{Code: args[min(1, len(args)-1)] + "_failed", Message: "berth " + name + " failed; see the log"}
	}
	return &fieldError{Code: doc.Error.Code, Message: doc.Error.Message, Field: doc.Error.Step}
}

func fieldFailure(err error) json.RawMessage {
	var se *fieldError
	if !errors.As(err, &se) {
		se = &fieldError{Code: "apply_failed", Message: err.Error()}
	}
	raw, _ := json.Marshal(map[string]any{"error": se})
	return raw
}

// vendorResolve settles a vendored skill or definition of sec that local
// edits stopped, through berth skills|subagents vendor as agent.
// Overwrite then syncs, which replaces or removes the copy; release then
// drops the workspace from the attachment, leaving the files as the
// user's.
func (b *Broker) vendorResolve(sec section) verbFunc {
	return func(_ context.Context, body []byte) (int, any) {
		var in struct {
			Source    string `json:"source"`
			Name      string `json:"name"`
			Workspace string `json:"workspace"`
			Action    string `json:"action"`
		}
		if err := decode(body, &in); err != nil {
			return badRequest(err)
		}
		if code, v, ok := b.normalMode(); !ok {
			return code, v
		}
		switch {
		case in.Action != "overwrite" && in.Action != "release":
			return rejectJob(&fieldError{Code: "invalid_request", Field: "action", Message: "The action must be overwrite or release"})
		case !config.WorkspaceIDPattern.MatchString(in.Source) || !config.SkillIDPattern.MatchString(in.Name):
			return rejectJob(&fieldError{Code: "invalid_request", Field: "name", Message: "Name a source and one of its " + sec.plural})
		}
		if cur, _, _ := b.snapshot(); cur.Workspaces[in.Workspace].Path == "" {
			return fail(http.StatusNotFound, "unknown_workspace", "No workspace named %s", in.Workspace)
		}
		args := []string{sec.key, "vendor", "--json", "--workspace", in.Workspace, "--key", in.Source + "/" + in.Name, "--action", in.Action}
		return b.cliJob(sec.key+".vendor.resolve", sec.group, args, b.syncTimeout(), func(context.Context, io.Writer, []byte) (json.RawMessage, error) {
			res := map[string]any{"action": in.Action, "workspace": in.Workspace, "name": in.Name, "changed": false}
			if in.Action == "overwrite" {
				sec.sync(b)
				return json.Marshal(res)
			}
			next, changed, err := b.applyPatch(func(cur config.Config) (map[string]any, error) {
				a, ok := sec.of(cur)[in.Source].Attached[in.Name]
				if _, on := a.Workspaces[in.Workspace]; !ok || !on {
					return nil, nil
				}
				var entry any = map[string]any{"workspaces": map[string]any{in.Workspace: nil}}
				if a.Agents != nil && len(a.Agents) == 0 && len(a.Workspaces) == 1 {
					entry = nil // it reached nothing else
				}
				return sec.patch(map[string]any{in.Source: map[string]any{"attached": map[string]any{in.Name: entry}}}), nil
			})
			if err != nil {
				return nil, err
			}
			res["changed"], res["revision"] = changed, next.Revision
			return json.Marshal(res)
		})
	}
}
