package skills

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/url"
	"path"
	"slices"
	"strings"

	"github.com/berth-ai/berth/internal/config"
)

// MaxScan is the most skills one scan lists, and the most paths it takes.
const MaxScan = 200

// ScanRequest names folders of a repository at a ref.
type ScanRequest struct {
	Repo  string
	Ref   string
	Paths []string // folders, or SKILL.md files, to look in; none, or "", is the whole tree
	Since string   // a commit to compare Paths with; empty compares nothing
}

// ScanRow is one unit a scan found, such as a SKILL.md; a row with Error
// has no name. A well-known scan's rows also name the artifact to
// download. Risky lists the keys of a subagent definition that run code or
// widen permissions; a skill never has any.
type ScanRow struct {
	Path        string   `json:"path"`
	Name        string   `json:"name,omitempty"`
	Description string   `json:"description,omitempty"`
	Risky       []string `json:"risky,omitempty"`
	Error       string   `json:"error,omitempty"`
	URL         string   `json:"url,omitempty"`
	Digest      string   `json:"digest,omitempty"`
	Type        string   `json:"type,omitempty"`
}

// Scan is a ref pinned to a commit and the skills found there, by path.
// Unchanged is true when Since holds the same skill folders below Paths,
// each with the same files; other files may differ.
// Index is the URL a well-known scan read its index from.
type Scan struct {
	Commit    string    `json:"commit"`
	Index     string    `json:"index,omitempty"`
	Unchanged bool      `json:"unchanged,omitempty"`
	Skills    []ScanRow `json:"skills"`
}

// Error is a scan failure the panel shows next to one field.
type Error struct {
	Code    string // invalid_request, ref_not_found, no_skill, no_subagent, too_many, auth_required, fetch_failed
	Field   string // repo, path or ref
	Message string
}

func (e *Error) Error() string { return e.Message }

// A Matcher tells a scan what it looks for. A unit is what one row
// stands for: a skill is the folder holding a SKILL.md, a subagent
// definition is the file itself.
type Matcher struct {
	// Unit returns the unit whose main file is file; ok is false for any
	// other file.
	Unit func(file string) (unit string, ok bool)
	// Read parses the main file of unit.
	Read   func(unit string, data []byte) (name, description string, risky []string, err error)
	File   string // a unit's main file in messages, such as SKILL.md
	Plural string // units in messages, such as skills
	None   string // the error code when there is no unit, such as no_skill
}

// skillMatcher finds the folders holding a SKILL.md.
var skillMatcher = Matcher{
	Unit: func(file string) (string, bool) {
		if path.Base(file) != "SKILL.md" {
			return "", false
		}
		return strings.TrimSuffix(strings.TrimSuffix(file, "SKILL.md"), "/"), true
	},
	Read: func(_ string, data []byte) (string, string, []string, error) {
		m, err := ParseFrontmatter(data)
		return m.Name, m.Description, nil, err
	},
	File:   "SKILL.md",
	Plural: "skills",
	None:   "no_skill",
}

// Scan fetches r.Ref, pins it to a commit and reads every SKILL.md at or
// below r.Paths. A bad SKILL.md becomes a row with an error; every failure
// of the scan itself is an *Error. It fetches the trees of the commit and
// the SKILL.md files, never the other files.
func (g Git) Scan(ctx context.Context, home string, r ScanRequest) (Scan, error) {
	return g.ScanWith(ctx, CacheDir(home, r.Repo), r, skillMatcher)
}

// ScanWith is Scan for the units m finds, with the cache repository at
// dir. Unchanged compares the units' trees, or blobs for file units.
func (g Git) ScanWith(ctx context.Context, dir string, r ScanRequest, m Matcher) (Scan, error) {
	if err := g.check(r); err != nil {
		return Scan{}, err
	}
	unlock, err := lock(dir, true)
	if err != nil {
		return Scan{}, &Error{Code: "fetch_failed", Field: "repo", Message: "Could not lock the cache: " + err.Error()}
	}
	defer unlock()
	if err := g.open(ctx, dir, r.Repo); err != nil {
		return Scan{}, &Error{Code: "fetch_failed", Field: "repo", Message: "Could not prepare the cache: " + err.Error()}
	}
	commit, err := g.fetch(ctx, dir, r.Ref)
	if err != nil {
		return Scan{}, fetchError(r.Repo, r.Ref, err)
	}
	listErr := func(err error) error {
		return &Error{Code: "fetch_failed", Field: "repo", Message: "Could not list the repository: " + err.Error()}
	}
	if err := g.run(ctx, dir, io.Discard, "update-ref", latestRef, commit); err != nil {
		return Scan{}, listErr(err)
	}
	// A since that cannot be fetched only means the scan compares nothing.
	sinceOK := r.Since != "" && g.ensure(ctx, dir, r.Since) == nil
	// Drop what older scans fetched; the commit this one compares with stays.
	if err := g.compact(ctx, dir, r.Since); err != nil {
		return Scan{}, listErr(err)
	}
	unitFiles, err := g.unitFiles(ctx, dir, commit, r.Paths, m)
	if err != nil {
		return Scan{}, listErr(err)
	}
	found := slices.Sorted(maps.Keys(unitFiles))
	switch {
	case len(found) == 0:
		return Scan{}, &Error{Code: m.None, Field: "path",
			Message: fmt.Sprintf("No %s at or below %s in that commit", m.File, where(r.Paths))}
	case len(found) > MaxScan:
		return Scan{}, &Error{Code: "too_many", Field: "path",
			Message: fmt.Sprintf("Narrow the path; this folder holds more than %d %s", MaxScan, m.Plural)}
	}
	if err := g.fetchUnitFiles(ctx, dir, commit, slices.Collect(maps.Values(unitFiles))); err != nil {
		return Scan{}, fetchError(r.Repo, r.Ref, err)
	}
	seen := map[string]bool{}
	rows := make([]ScanRow, 0, len(found))
	for _, p := range found {
		row := ScanRow{Path: p}
		name, desc, risky, err := g.read(ctx, dir, p, unitFiles[p], m)
		switch {
		case err != nil:
			row.Error = err.Error()
		case seen[name]:
			row.Error = "Another " + m.File + " in this repository is also named " + name
		default:
			seen[name] = true
			row.Name, row.Description, row.Risky = name, desc, risky
		}
		rows = append(rows, row)
	}
	unchanged := sinceOK && g.sameUnits(ctx, dir, r.Since, commit, found, r.Paths, m)
	return Scan{Commit: commit, Unchanged: unchanged, Skills: rows}, nil
}

// unitFiles maps each unit m finds at or below paths at commit to its main
// file's object.
func (g Git) unitFiles(ctx context.Context, dir, commit string, paths []string, m Matcher) (map[string]string, error) {
	files, err := g.files(ctx, dir, commit, paths)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	for _, f := range files {
		if unit, ok := m.Unit(f.path); ok && within(f.path, paths) {
			out[unit] = f.oid
		}
	}
	return out, nil
}

// sameUnits reports whether since holds exactly the units found at commit
// below paths, each with the same tree. A file outside every unit, such as
// a README beside skill folders, does not count.
func (g Git) sameUnits(ctx context.Context, dir, since, commit string, found, paths []string, m Matcher) bool {
	if since == commit {
		return true
	}
	before, err := g.unitFiles(ctx, dir, since, paths, m)
	if err != nil || !slices.Equal(slices.Sorted(maps.Keys(before)), found) {
		return false
	}
	for _, unit := range found {
		a, aerr := g.probe(ctx, dir, "rev-parse", "--verify", "-q", treeish(since, unit))
		b, berr := g.probe(ctx, dir, "rev-parse", "--verify", "-q", treeish(commit, unit))
		if aerr != nil || berr != nil || a != b {
			return false
		}
	}
	return true
}

// fetchUnitFiles fetches the main file objects oids that the cache lacks.
func (g Git) fetchUnitFiles(ctx context.Context, dir, commit string, oids []string) error {
	lacks, err := g.missing(ctx, dir, treeish(commit, ""))
	if err != nil {
		return err
	}
	var want []string
	for _, oid := range oids {
		if lacks[oid] {
			want = append(want, oid)
		}
	}
	return g.fetchBlobs(ctx, dir, want)
}

func (g Git) read(ctx context.Context, dir, unit, oid string, m Matcher) (name, desc string, risky []string, err error) {
	data, err := g.show(ctx, dir, oid)
	if err != nil {
		return "", "", nil, errors.New(m.File + " could not be read")
	}
	return m.Read(unit, data)
}

// within reports whether file is one of paths or below one; no paths, or
// "", means everywhere. Matching stops at folder boundaries.
func within(file string, paths []string) bool {
	if len(paths) == 0 {
		return true
	}
	for _, p := range paths {
		if p == "" || file == p || strings.HasPrefix(file, p+"/") {
			return true
		}
	}
	return false
}

func where(paths []string) string {
	switch {
	case len(paths) == 0 || slices.Contains(paths, ""):
		return "the repository root"
	case len(paths) == 1:
		return paths[0]
	}
	return "the chosen folders"
}

func (g Git) check(r ScanRequest) error {
	if !g.AllowFile || !strings.HasPrefix(r.Repo, "file://") {
		if msg := config.CheckSkillRepo(r.Repo); msg != "" {
			return &Error{Code: "invalid_request", Field: "repo", Message: "The repository URL " + msg}
		}
	}
	if len(r.Paths) > MaxScan {
		return &Error{Code: "invalid_request", Field: "path", Message: fmt.Sprintf("Choose at most %d folders", MaxScan)}
	}
	for _, p := range r.Paths {
		if !config.ValidSkillPath(p) {
			return &Error{Code: "invalid_request", Field: "path", Message: "The path must be a folder inside the repository, such as skills/pdf"}
		}
	}
	if !config.ValidGitRef(r.Ref) {
		return &Error{Code: "invalid_request", Field: "ref", Message: "The ref must be a branch, tag or commit"}
	}
	if r.Since != "" && !config.ValidCommit(r.Since) {
		return &Error{Code: "invalid_request", Field: "since", Message: "Since must be a full commit hash"}
	}
	return nil
}

// fetchError turns git's complaint about a fetch into a sentence.
func fetchError(repo, ref string, err error) *Error {
	said := err.Error()
	var ge *gitError
	if errors.As(err, &ge) && ge.stderr != "" {
		said = ge.stderr
	}
	return ClassifyFetch(repo, ref, said)
}

// ClassifyFetch turns what git said when fetching or cloning ref from repo
// failed into an *Error: ref_not_found, auth_required or fetch_failed.
func ClassifyFetch(repo, ref, said string) *Error {
	low := strings.ToLower(said)
	switch {
	case strings.Contains(low, "couldn't find remote ref") || strings.Contains(low, "not our ref") ||
		strings.Contains(low, "unadvertised object") || strings.Contains(low, "not found in upstream"):
		return &Error{Code: "ref_not_found", Field: "ref", Message: fmt.Sprintf("Ref %s not found in that repository", ref)}
	case strings.Contains(low, "authentication failed") || strings.Contains(low, "could not read username") ||
		strings.Contains(low, "terminal prompts disabled") || strings.Contains(low, "repository not found"):
		msg := "Repository not found, or it is private."
		if u, perr := url.Parse(repo); perr == nil && (u.Host == "github.com" || u.Host == "gitlab.com") {
			msg += fmt.Sprintf(" To use a private repository, sign in to %s on the Accounts page.", u.Host)
		}
		return &Error{Code: "auth_required", Field: "repo", Message: msg}
	}
	last := strings.TrimSpace(said)
	last = last[strings.LastIndex(last, "\n")+1:]
	return &Error{Code: "fetch_failed", Field: "repo", Message: "Could not fetch the repository: " + last}
}
