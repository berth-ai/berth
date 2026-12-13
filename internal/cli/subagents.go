package cli

import (
	"context"
	"errors"
	"fmt"
	"io"

	"github.com/berth-ai/berth/internal/output"
	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/subagents"
)

const subagentsUsage = "usage: berth subagents scan --format FORMAT --repo URL [--ref REF] [--path P]... [--since COMMIT] [--json]"

// runSubagents is the hidden `berth subagents scan`, run as agent: the
// broker scans a repository before adding or updating a subagents source.
func runSubagents(ctx context.Context, a *app, args []string) error {
	if len(args) == 0 || args[0] != "scan" {
		return usageErr(errors.New(subagentsUsage))
	}
	g := skills.Git{AllowFile: a.cfg.Getenv("BERTH_SKILLS_ALLOW_FILE") == "1", Log: a.p.Stderr}
	return a.subagentsScan(ctx, g, args[1:])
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
