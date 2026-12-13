// Package subagents installs subagent definitions: the files that define a
// named agent an agent CLI can hand work to, taken from git repositories
// and pinned to a commit. Each source holds definitions of one format, and
// a definition reaches only the agents that read that format. berth
// subagents scan lists and checks the definitions at a ref.
package subagents

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/subagents/format"
)

// CacheRoot holds the bare cache repositories of subagent sources. They
// are apart from the skills caches, so pruning one never drops the
// commits the other pins.
func CacheRoot(home string) string { return filepath.Join(home, ".cache", "berth", "subagents") }

// CacheDir is the bare repository that caches repo.
func CacheDir(home, repo string) string {
	sum := sha256.Sum256([]byte(repo))
	return filepath.Join(CacheRoot(home), hex.EncodeToString(sum[:8])+".git")
}

// Scan is a ref pinned to a commit and the definitions of one format found
// there, by file. Unchanged is true when Since holds the same definition
// files below the paths, each with the same content.
type Scan struct {
	Commit    string           `json:"commit"`
	Format    string           `json:"format"`
	Unchanged bool             `json:"unchanged,omitempty"`
	Subagents []skills.ScanRow `json:"subagents"`
}

// Matcher finds the definition files of format f: every file with its
// extension, each one a unit.
func Matcher(f format.Format) skills.Matcher {
	return skills.Matcher{
		Unit: func(file string) (string, bool) {
			_, ok := f.Stem(file)
			return file, ok
		},
		Read: func(unit string, data []byte) (string, string, []string, error) {
			d := f.Parse(unit, data)
			return d.Name, d.Description, d.Risky, d.Err
		},
		File:   f.ID + " definition",
		Plural: "definitions",
		None:   "no_subagent",
	}
}

// ScanFormat fetches r.Ref, pins it to a commit and reads every definition
// file of format id at or below r.Paths. A bad definition becomes a row
// with an error; every failure of the scan itself is a *skills.Error.
func ScanFormat(ctx context.Context, g skills.Git, home, id string, r skills.ScanRequest) (Scan, error) {
	f, ok := format.Lookup(id)
	if !ok {
		return Scan{}, &skills.Error{Code: "invalid_request", Field: "format",
			Message: fmt.Sprintf("The format must be one of %s", strings.Join(format.IDs(), ", "))}
	}
	res, err := g.ScanWith(ctx, CacheDir(home, r.Repo), r, Matcher(f))
	if err != nil {
		return Scan{}, err
	}
	return Scan{Commit: res.Commit, Format: f.ID, Unchanged: res.Unchanged, Subagents: res.Skills}, nil
}
