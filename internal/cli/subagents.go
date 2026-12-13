package cli

import (
	"context"
	"errors"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/output"
	"github.com/berth-ai/berth/internal/runner"
	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/subagents"
	"github.com/berth-ai/berth/internal/wsstate"
)

const subagentsUsage = "usage: berth subagents scan --format FORMAT --repo URL [--ref REF] [--path P]... [--since COMMIT] [--json] | " +
	"berth subagents sync | berth subagents vendor --workspace ID --key SOURCE/NAME --action overwrite|release [--json]"

// runSubagents is the hidden `berth subagents scan|sync|vendor`, run as
// agent: the broker scans a repository before adding or updating a
// subagents source, and syncs after every change.
func runSubagents(ctx context.Context, a *app, args []string) error {
	if len(args) == 0 {
		return usageErr(errors.New(subagentsUsage))
	}
	g := skills.Git{AllowFile: a.cfg.Getenv("BERTH_SKILLS_ALLOW_FILE") == "1", Log: a.p.Stderr}
	switch args[0] {
	case "scan":
		return a.subagentsScan(ctx, g, args[1:])
	case "sync":
		if len(args) != 1 {
			return usageErr(errors.New(subagentsUsage))
		}
		return a.subagentsSync(ctx, g)
	case "vendor":
		return a.subagentsVendor(args[1:])
	}
	return usageErr(errors.New(subagentsUsage))
}

func (a *app) subagentsSync(ctx context.Context, g skills.Git) error {
	home, err := a.skillsHome()
	if err != nil {
		return err
	}
	set, err := a.agentSet(home)
	if err != nil {
		return output.Errorf(output.ExitFailure, "internal", "subagents", "%v", err)
	}
	s := subagents.Syncer{
		Set:        set,
		Layer:      filepath.Join(a.cfg.ConfigDir, "bin"),
		Home:       home,
		ConfigHome: a.cfg.Getenv("XDG_CONFIG_HOME"),
		DataHome:   a.cfg.Getenv("XDG_DATA_HOME"),
		Settings:   filepath.Join(a.cfg.ConfigDir, "subagents.json"),
		Workspaces: filepath.Join(a.cfg.ConfigDir, "workspaces.json"),
		Git:        g,
		Log:        a.p.Stderr,
	}
	if err := s.Run(ctx); err != nil {
		return output.Errorf(output.ExitFailure, "subagents_failed", "subagents", "%v", err)
	}
	return nil
}

// subagentsVendor settles a vendored definition that local edits stopped:
// overwrite lets the next sync replace it, release makes Berth forget it.
func (a *app) subagentsVendor(args []string) error {
	fs := newFlagSet("subagents vendor")
	ws := fs.String("workspace", "", "workspace id")
	key := fs.String("key", "", "SOURCE/NAME of the definition")
	action := fs.String("action", "", "overwrite or release")
	jsonOut := fs.Bool("json", false, "print JSON")
	pos, err := parseArgs(fs, args)
	src, name, _ := strings.Cut(*key, "/")
	if err != nil || len(pos) > 0 || !config.WorkspaceIDPattern.MatchString(*ws) ||
		!config.WorkspaceIDPattern.MatchString(src) || !config.SkillIDPattern.MatchString(name) {
		return usageErr(errors.New(subagentsUsage))
	}
	a.p.JSON = *jsonOut
	home, err := a.skillsHome()
	if err != nil {
		return err
	}
	store := wsstate.Store{Home: home, Published: filepath.Join(a.cfg.ConfigDir, "workspaces.json")}
	err = subagents.Resolve(store, *ws, *key, *action)
	var se *skills.Error
	switch {
	case errors.As(err, &se):
		return output.Errorf(output.ExitFailure, se.Code, se.Field, "%s", se.Message)
	case errors.Is(err, wsstate.ErrGone):
		return output.Errorf(output.ExitFailure, "unknown_workspace", "workspace", "There is no workspace %s", *ws)
	case err != nil:
		return output.Errorf(output.ExitFailure, "resolve_failed", "", "%v", err)
	}
	res := map[string]string{"workspace": *ws, "key": *key, "action": *action}
	return a.p.Result(res, func(w io.Writer) { fmt.Fprintf(w, "%s %s in %s\n", *action, *key, *ws) })
}

// setupSubagents converges subagent definitions; failures are logged,
// never fatal.
func (a *app) setupSubagents(ctx context.Context) {
	if len(a.cfg.SubagentsSync) == 0 {
		return
	}
	cmd := runner.Cmd{Path: a.cfg.SubagentsSync[0], Args: a.cfg.SubagentsSync[1:], AsAgent: true, Timeout: subagents.SyncTimeout}
	if err := a.cfg.Runner.Run(ctx, cmd); err != nil {
		a.p.Logf("warning: subagents setup failed: %v", err)
	}
}

func (a *app) subagentsScan(ctx context.Context, g skills.Git, args []string) error {
	fs := newFlagSet("subagents scan")
	format := fs.String("format", "", "the definition format, such as claude-md")
	repo := fs.String("repo", "", "repository URL")
	ref := fs.String("ref", "", "branch, tag or commit")
	var paths pathsFlag
	fs.Var(&paths, "path", "folder to look in; repeatable")
	since := fs.String("since", "", "commit to compare with")
	jsonOut := fs.Bool("json", false, "print JSON")
	pos, err := parseArgs(fs, args)
	if err != nil {
		return usageErr(err)
	}
	if len(pos) > 0 {
		return usageErr(errors.New(subagentsUsage))
	}
	a.p.JSON = *jsonOut
	home, err := a.skillsHome()
	if err != nil {
		return err
	}
	res, err := subagents.ScanFormat(ctx, g, home, *format, skills.ScanRequest{Repo: *repo, Ref: *ref, Paths: paths, Since: *since})
	var se *skills.Error
	switch {
	case errors.As(err, &se):
		// The step names the field the panel shows the error on.
		return output.Errorf(output.ExitFailure, se.Code, se.Field, "%s", se.Message)
	case err != nil:
		return output.Errorf(output.ExitFailure, "fetch_failed", "repo", "%v", err)
	}
	a.p.Logf("%s at %s is commit %s; found %d %s definitions", *repo, *ref, res.Commit, len(res.Subagents), res.Format)
	return a.p.Result(res, func(w io.Writer) {
		for _, s := range res.Subagents {
			if s.Error != "" {
				fmt.Fprintf(w, "%s\t-\t%s\n", s.Path, s.Error)
			} else {
				fmt.Fprintf(w, "%s\t%s\n", s.Path, s.Name)
			}
		}
	})
}
