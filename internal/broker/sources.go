package broker

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/berth-ai/berth/internal/config"
)

// section is the config section a source verb works on: skills, whose
// sources hold skill folders, or subagents, whose sources hold definition
// files of one format.
type section struct {
	key    string // the config key, berth command and verb prefix
	unit   string // what one found row is, in messages
	plural string
	group  string // the job group of its source verbs
	path   string // an example path, in messages
	of     func(config.Config) map[string]config.Source
	sync   func(*Broker)
}

var (
	skillsSec = section{key: "skills", unit: "skill", plural: "skills", group: skillsGroup, path: "skills/pdf",
		of: func(c config.Config) map[string]config.Source { return c.Skills.Sources }, sync: (*Broker).startSkillsSync}
	subagentsSec = section{key: "subagents", unit: "definition", plural: "definitions", group: subagentsGroup, path: ".claude/agents",
		of: func(c config.Config) map[string]config.Source { return c.Subagents.Sources }, sync: (*Broker).startSubagentsSync}
)

func (sec section) subagents() bool { return sec.key == subagentsSec.key }

// patch is the config merge patch that applies sources to sec.
func (sec section) patch(sources map[string]any) map[string]any {
	return map[string]any{sec.key: map[string]any{"sources": sources}}
}

// foundOf turns a scan into found rows: valid ones by name, broken ones by
// their folder's name (a definition's file name, up to its first dot) made
// into an id ("root" at the repository root), suffixed when that is taken.
func foundOf(sec section, rows []scanRow) map[string]config.Found {
	out := make(map[string]config.Found, len(rows))
	for _, r := range rows {
		if r.Error == "" && r.Name != "" {
			out[r.Name] = config.Found{Path: r.Path, Description: r.Description, Risky: r.Risky, URL: r.URL, Digest: r.Digest, Type: r.Type}
		}
	}
	for _, r := range rows {
		if r.Error == "" && r.Name != "" {
			continue
		}
		base, noName := path.Base(r.Path), "SKILL.md has no name"
		if sec.subagents() {
			base, _, _ = strings.Cut(base, ".")
			noName = "the definition has no name"
		}
		base = cmp.Or(config.IDFrom(base), "root")
		key := base
		for n := 2; ; n++ {
			if _, taken := out[key]; !taken {
				break
			}
			key = config.Suffixed(base, n)
		}
		out[key] = config.Found{Path: r.Path, Error: clip(cmp.Or(r.Error, noName), 1024)}
	}
	return out
}

// clip keeps at most n runes of s.
func clip(s string, n int) string {
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// sourceTracking names the source of sources that already tracks repo at
// ref and path in format (empty for skills), or "".
func sourceTracking(sources map[string]config.Source, repo, ref, p, format string) string {
	for _, id := range slices.Sorted(maps.Keys(sources)) {
		if s := sources[id]; s.Repo == repo && s.Ref == ref && s.Path == p && s.Format == format {
			return id
		}
	}
	return ""
}

// newSource is what a new source of a section is asked to track.
type newSource struct {
	Kind   string `json:"kind"`
	Format string `json:"format"`
	Repo   string `json:"repo"`
	Ref    string `json:"ref"`
	Path   string `json:"path"`
}

// check checks a new source's kind, format, repository, ref and path.
func (n newSource) check(sec section) *fieldError {
	switch {
	case sec.subagents() && n.Kind != config.KindGit:
		return &fieldError{Code: "invalid_request", Field: "kind", Message: "Subagents come only from git repositories"}
	case sec.subagents() && !slices.Contains(config.SubagentFormats, n.Format):
		return &fieldError{Code: "invalid_request", Field: "format",
			Message: "The format must be one of " + strings.Join(config.SubagentFormats, ", ")}
	case !sec.subagents() && n.Format != "":
		return &fieldError{Code: "invalid_request", Field: "format", Message: "A skills source has no format"}
	}
	if field, msg := skillSourceError(n.Kind, n.Repo, n.Ref); field != "" {
		return &fieldError{Code: "invalid_request", Field: field, Message: msg}
	}
	if n.Kind == config.KindWellKnown && n.Path != "" {
		return &fieldError{Code: "invalid_request", Field: "path", Message: "A website has no path"}
	}
	if !config.ValidSkillPath(n.Path) {
		return &fieldError{Code: "invalid_request", Field: "path",
			Message: "The path must be a folder inside the repository, such as " + sec.path}
	}
	return nil
}

// target is the scan of n, at ref when it is set.
func (n newSource) target(ref string) scanTarget {
	if n.Kind == config.KindWellKnown {
		return scanTarget{Kind: n.Kind, Repo: n.Repo}
	}
	return scanTarget{Format: n.Format, Repo: n.Repo, Ref: cmp.Or(ref, n.Ref), Paths: []string{n.Path}}
}

// checkNewSource says why a source of sec tracking n with repo (a
// website's index may differ from n.Repo) and id (empty means derived)
// cannot be added to cur.
func checkNewSource(sec section, cur config.Config, n newSource, repo, id string) *fieldError {
	sources := sec.of(cur)
	if other := sourceTracking(sources, repo, n.Ref, n.Path, n.Format); other != "" {
		what := "this repository at that ref and path"
		if sec.subagents() {
			what += " in that format"
		}
		return &fieldError{Code: "source_exists", Field: "repo", Message: fmt.Sprintf("Source %s already tracks %s", other, what)}
	}
	switch _, taken := sources[id]; {
	case id == "":
	case !config.WorkspaceIDPattern.MatchString(id):
		return &fieldError{Code: "invalid_request", Field: "id", Message: "The id must be 1 to 64 lowercase letters, digits and dashes"}
	case taken:
		return &fieldError{Code: "id_exists", Field: "id", Message: fmt.Sprintf("A source named %s exists; choose another id", id)}
	}
	return nil
}

// sourceIDFor derives a free id for a new source of sources: owner-repo
// for a repository, the host name for a website.
func sourceIDFor(sources map[string]config.Source, kind, repo, ref string) string {
	return newSourceID(func(id string) bool { _, ok := sources[id]; return ok }, kind, repo, ref)
}

// newSourceID is sourceIDFor with the ids in use given by taken.
func newSourceID(taken func(string) bool, kind, repo, ref string) string {
	if kind == config.KindWellKnown {
		base := "site"
		if u, err := url.Parse(repo); err == nil {
			base = cmp.Or(config.IDFrom(strings.TrimPrefix(u.Hostname(), "www.")), base)
		}
		id := base
		for n := 2; taken(id); n++ {
			id = config.Suffixed(base, n)
		}
		return id
	}
	return config.SourceID(repo, ref, taken)
}

// diffRow is one skill or definition a preview reports; a moved row's
// From is the old path.
type diffRow struct {
	Name        string   `json:"name"`
	Path        string   `json:"path"`
	From        string   `json:"from,omitempty"`
	Description string   `json:"description,omitempty"`
	Risky       []string `json:"risky,omitempty"`
	Error       string   `json:"error,omitempty"`
	Attached    bool     `json:"attached"`
}

// sourceDiff is the sources.preview answer for an existing source.
type sourceDiff struct {
	ID        string    `json:"id"`
	Ref       string    `json:"ref"`
	From      string    `json:"from"`
	Commit    string    `json:"commit"`
	Changed   bool      `json:"changed"`
	Added     []diffRow `json:"added"`
	Removed   []diffRow `json:"removed"`
	Moved     []diffRow `json:"moved"`
	Described []diffRow `json:"described"`
}

// diffFound compares a source's found rows with a new scan's.
func diffFound(src config.Source, next map[string]config.Found) (added, removed, moved, described []diffRow) {
	added, removed, moved, described = []diffRow{}, []diffRow{}, []diffRow{}, []diffRow{}
	row := func(name string, f config.Found) diffRow {
		_, att := src.Attached[name]
		return diffRow{Name: name, Path: f.Path, Description: f.Description, Risky: f.Risky, Error: f.Error, Attached: att}
	}
	for _, name := range slices.Sorted(maps.Keys(next)) {
		n, r := next[name], row(name, next[name])
		switch o, had := src.Found[name]; {
		case !had:
			added = append(added, r)
		case o.Path != n.Path:
			r.From = o.Path
			moved = append(moved, r)
		case o.Description != n.Description || o.Error != n.Error || !slices.Equal(o.Risky, n.Risky):
			described = append(described, r)
		}
	}
	for _, name := range slices.Sorted(maps.Keys(src.Found)) {
		if _, ok := next[name]; !ok {
			removed = append(removed, row(name, src.Found[name]))
		}
	}
	return added, removed, moved, described
}

func (b *Broker) sourcesPreview(sec section) verbFunc {
	verb := sec.key + ".sources.preview"
	return func(_ context.Context, body []byte) (int, any) {
		var in struct {
			newSource
			ID string `json:"id"`
		}
		if err := decode(body, &in); err != nil {
			return badRequest(err)
		}
		if code, v, ok := b.normalMode(); !ok {
			return code, v
		}
		if in.ID == "" {
			if fe := in.check(sec); fe != nil {
				return rejectJob(fe)
			}
			return b.scanJob(sec, verb, in.target(""), func(s skillScan) (json.RawMessage, error) {
				now, _, _ := b.snapshot()
				repo := cmp.Or(s.Index, in.Repo)
				res := map[string]any{"commit": s.Commit, "found": foundOf(sec, s.Skills), "index": s.Index,
					"id": sourceIDFor(sec.of(now), in.Kind, repo, in.Ref), "exists": sourceTracking(sec.of(now), repo, in.Ref, in.Path, in.Format)}
				if sec.subagents() {
					res["format"] = in.Format
				}
				return json.Marshal(res)
			})
		}
		cur, _, _ := b.snapshot()
		src, ok := sec.of(cur)[in.ID]
		switch {
		case !ok:
			return fail(http.StatusNotFound, "unknown_source", "No source named %s", in.ID)
		case in.Repo != "" || in.Path != "" || in.Kind != "" || in.Format != "":
			return badRequest(errors.New("a preview of an existing source takes only id and ref"))
		}
		ref := cmp.Or(in.Ref, src.Ref)
		switch {
		case src.Kind == config.KindWellKnown && in.Ref != "":
			return rejectJob(&fieldError{Code: "invalid_request", Field: "ref", Message: "A website has no ref"})
		case src.Kind != config.KindWellKnown && !config.ValidGitRef(ref):
			return rejectJob(&fieldError{Code: "invalid_request", Field: "ref", Message: "The ref must be a branch, tag or commit"})
		}
		return b.scanJob(sec, verb, sourceScan(src, ref, src.Commit), func(s skillScan) (json.RawMessage, error) {
			return json.Marshal(previewDiff(sec, in.ID, src, ref, s))
		})
	}
}

// previewDiff is what moving source id to ref, scanned as s, changes. A
// new commit of the same ref whose folder holds the same files changes
// nothing: the source stays at its commit.
func previewDiff(sec section, id string, src config.Source, ref string, s skillScan) sourceDiff {
	if s.Unchanged && ref == src.Ref {
		s.Commit = src.Commit
	}
	d := sourceDiff{ID: id, Ref: ref, From: src.Commit, Commit: s.Commit, Changed: s.Commit != src.Commit || ref != src.Ref}
	next := foundOf(sec, s.Skills)
	if s.Commit == src.Commit {
		next = src.Found
	}
	d.Added, d.Removed, d.Moved, d.Described = diffFound(src, next)
	return d
}

// sourcesAdd scans a new source of sec and adds it. With attach_all it
// attaches every valid row another source does not already give; a
// definition that sets risky keys is attached only with accept_risky,
// and is otherwise listed in held.
func (b *Broker) sourcesAdd(sec section) verbFunc {
	return func(_ context.Context, body []byte) (int, any) {
		var in struct {
			newSource
			ID          string `json:"id"`
			Commit      string `json:"commit"`
			AttachAll   bool   `json:"attach_all"`
			AcceptRisky bool   `json:"accept_risky"`
		}
		if err := decode(body, &in); err != nil {
			return badRequest(err)
		}
		if fe := in.check(sec); fe != nil {
			return rejectJob(fe)
		}
		if in.Commit != "" && !config.ValidPin(in.Kind, in.Commit) {
			return rejectJob(&fieldError{Code: "invalid_request", Field: "commit", Message: "Find the " + sec.plural + " again; the scanned commit is missing"})
		}
		if code, v, ok := b.normalMode(); !ok {
			return code, v
		}
		cur, _, _ := b.snapshot()
		if fe := checkNewSource(sec, cur, in.newSource, in.Repo, in.ID); fe != nil {
			return rejectJob(fe)
		}
		return b.scanJob(sec, sec.key+".sources.add", in.target(in.Commit), func(s skillScan) (json.RawMessage, error) {
			if in.Commit != "" {
				if err := pinnedScan(in.Kind, in.Commit, s); err != nil {
					return nil, err
				}
			}
			found := foundOf(sec, s.Skills)
			repo := cmp.Or(s.Index, in.Repo) // a website's source keeps the index it read
			id, attached, skipped, held := in.ID, []string{}, []string{}, []string{}
			next, _, err := b.applyPatch(func(cur config.Config) (map[string]any, error) {
				attached, skipped, held = attached[:0], skipped[:0], held[:0]
				if fe := checkNewSource(sec, cur, in.newSource, repo, in.ID); fe != nil {
					return nil, fe
				}
				id = cmp.Or(in.ID, sourceIDFor(sec.of(cur), in.Kind, repo, in.Ref))
				att := map[string]any{}
				for _, name := range slices.Sorted(maps.Keys(found)) {
					switch other, _ := config.ProviderOf(sec.of(cur), name, nil, ""); {
					case !in.AttachAll || !found[name].Valid():
					case other != "":
						skipped = append(skipped, name)
					case len(found[name].Risky) > 0 && !in.AcceptRisky:
						held = append(held, name)
					default:
						att[name] = map[string]any{} // the template: enabled, every agent
						attached = append(attached, name)
					}
				}
				src := map[string]any{"repo": repo, "ref": in.Ref, "path": in.Path, "commit": s.Commit, "found": found, "attached": att}
				if in.Kind != config.KindGit {
					src["kind"] = in.Kind
				}
				if in.Format != "" {
					src["format"] = in.Format
				}
				return sec.patch(map[string]any{id: src}), nil
			})
			if err != nil {
				return nil, err
			}
			res := map[string]any{"id": id, "commit": s.Commit, "attached": attached, "skipped": skipped,
				"changed": true, "revision": next.Revision}
			if sec.subagents() {
				res["held"] = held
			}
			return json.Marshal(res)
		})
	}
}

// checkAttachments refuses a new skill or subagent attachment whose name
// is not a valid found row of its source. An existing one stays even
// after an update dropped its row; it is missing then.
func checkAttachments(cur, next config.Config) error {
	var fields []config.FieldError
	for _, sec := range []section{skillsSec, subagentsSec} {
		was, now := sec.of(cur), sec.of(next)
		for _, id := range slices.Sorted(maps.Keys(now)) {
			src := now[id]
			for _, name := range slices.Sorted(maps.Keys(src.Attached)) {
				if _, had := was[id].Attached[name]; had {
					continue
				}
				field := sec.key + ".sources." + id + ".attached." + name
				switch f, ok := src.Found[name]; {
				case !ok:
					fields = append(fields, config.FieldError{Field: field, Message: fmt.Sprintf("%s has no %s named %s; update the source first", id, sec.unit, name)})
				case !f.Valid():
					fields = append(fields, config.FieldError{Field: field, Message: fmt.Sprintf("%s can't be attached: %s", name, f.Error)})
				}
			}
		}
	}
	if len(fields) == 0 {
		return nil
	}
	return &config.ValidationError{Fields: fields}
}

func (b *Broker) sourcesUpdate(sec section) verbFunc {
	return func(_ context.Context, body []byte) (int, any) {
		var in struct {
			ID     string `json:"id"`
			Ref    string `json:"ref"`
			Commit string `json:"commit"`
		}
		if err := decode(body, &in); err != nil {
			return badRequest(err)
		}
		if code, v, ok := b.normalMode(); !ok {
			return code, v
		}
		cur, _, _ := b.snapshot()
		src, ok := sec.of(cur)[in.ID]
		if !ok {
			return fail(http.StatusNotFound, "unknown_source", "No source named %s", in.ID)
		}
		if !config.ValidPin(src.Kind, in.Commit) {
			return rejectJob(&fieldError{Code: "invalid_request", Field: "commit", Message: "Preview the update again; the commit is missing"})
		}
		ref := cmp.Or(in.Ref, src.Ref)
		switch {
		case src.Kind == config.KindWellKnown && in.Ref != "":
			return rejectJob(&fieldError{Code: "invalid_request", Field: "ref", Message: "A website has no ref"})
		case src.Kind != config.KindWellKnown && !config.ValidGitRef(ref):
			return rejectJob(&fieldError{Code: "invalid_request", Field: "ref", Message: "The ref must be a branch, tag or commit"})
		}
		return b.scanJob(sec, sec.key+".sources.update", sourceScan(src, in.Commit, ""), func(s skillScan) (json.RawMessage, error) {
			if err := pinnedScan(src.Kind, in.Commit, s); err != nil {
				return nil, err
			}
			missing := []string{}
			next, changed, err := b.applyPatch(func(cur config.Config) (map[string]any, error) {
				patch, m, err := sourceUpdate(sec, cur, in.ID, src, ref, s)
				if m != nil {
					missing = m
				}
				if err != nil || patch == nil {
					return nil, err
				}
				return sec.patch(map[string]any{in.ID: patch}), nil
			})
			if err != nil {
				return nil, err
			}
			return json.Marshal(map[string]any{"id": in.ID, "commit": s.Commit, "changed": changed, "revision": next.Revision, "missing": missing})
		})
	}
}

// sourceUpdate is the merge patch of source id that moves it to ref at
// scan s, nil when nothing changes, and the attached names it leaves
// missing. src is the source as the update found it; one removed or
// pointed elsewhere since is refused.
func sourceUpdate(sec section, cur config.Config, id string, src config.Source, ref string, s skillScan) (map[string]any, []string, error) {
	now, ok := sec.of(cur)[id]
	if !ok || now.Repo != src.Repo || now.Path != src.Path || now.Format != src.Format {
		return nil, nil, &fieldError{Code: "unknown_source", Message: fmt.Sprintf("The source %s was removed or changed meanwhile; try again", id)}
	}
	found := foundOf(sec, s.Skills)
	after := now
	after.Found = found
	missing := after.Missing()
	if missing == nil {
		missing = []string{}
	}
	if now.Ref == ref && now.Commit == s.Commit && maps.EqualFunc(now.Found, found, config.Found.Equal) {
		return nil, missing, nil
	}
	return map[string]any{"ref": ref, "commit": s.Commit, "found": replaceFound(sec, now.Found, found)}, missing, nil
}

// replaceFound is the merge patch that turns found rows old into next:
// every row whole, and null for each name next lacks. A merge patch keeps
// absent keys, so the nulls are what drop them.
func replaceFound(sec section, old, next map[string]config.Found) map[string]any {
	out := make(map[string]any, len(old)+len(next))
	for name := range old {
		out[name] = nil
	}
	for name, f := range next {
		// Each section's rows take only their own keys.
		if sec.subagents() {
			out[name] = map[string]any{"path": f.Path, "description": f.Description, "risky": f.Risky, "error": f.Error}
		} else {
			out[name] = map[string]any{"path": f.Path, "description": f.Description, "error": f.Error,
				"url": f.URL, "digest": f.Digest, "type": f.Type}
		}
	}
	return out
}

func (b *Broker) sourcesRemove(sec section) verbFunc {
	return func(_ context.Context, body []byte) (int, any) {
		var in struct {
			ID string `json:"id"`
		}
		if err := decode(body, &in); err != nil {
			return badRequest(err)
		}
		if code, v, ok := b.normalMode(); !ok {
			return code, v
		}
		if cur, _, _ := b.snapshot(); !hasSource(sec, cur, in.ID) {
			return fail(http.StatusNotFound, "unknown_source", "No source named %s", in.ID)
		}
		next, _, err := b.applyPatch(func(cur config.Config) (map[string]any, error) {
			if !hasSource(sec, cur, in.ID) {
				return nil, nil // removed meanwhile
			}
			return sec.patch(map[string]any{in.ID: nil}), nil
		})
		if err != nil {
			return fail(http.StatusInternalServerError, "write_failed", "%v", err)
		}
		return http.StatusOK, map[string]any{"id": in.ID, "revision": next.Revision}
	}
}

func hasSource(sec section, cur config.Config, id string) bool { _, ok := sec.of(cur)[id]; return ok }

// configUpgrade turns an exported config of any schema this Berth reads
// into the current shape, for the panel's import preview. It changes
// nothing; config.apply validates what the panel then sends.
func (b *Broker) configUpgrade(_ context.Context, body []byte) (int, any) {
	var in struct {
		Config json.RawMessage `json:"config"`
	}
	if err := decode(body, &in); err != nil {
		return badRequest(err)
	}
	if len(in.Config) == 0 || string(in.Config) == "null" {
		return badRequest(errors.New("send the exported config"))
	}
	c, err := config.Upgrade(in.Config)
	if err != nil {
		return fail(http.StatusBadRequest, "invalid_config", "That file is not a config this Berth can read: %v", err)
	}
	return http.StatusOK, map[string]any{"config": c}
}
