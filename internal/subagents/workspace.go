package subagents

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"path"
	"path/filepath"
	"slices"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/wsstate"
)

// errLocalEdits stops a vendored definition whose copy the user changed.
var errLocalEdits = errors.New("has local edits")

// wsWant is one attached definition a workspace should have.
type wsWant struct {
	key, name, file, mode string
	format                string
	export                string // the store file links point to and copies come from
	commit, from          string // the export's commit and file in the source
	hold                  bool   // missing or failing: keep what is there, change nothing
}

func (s Syncer) wsWant(a attachment, ws string, hold bool) wsWant {
	return wsWant{key: a.key(), name: a.name, file: a.file(), mode: a.att.Workspaces[ws], format: a.src.Format,
		export: s.exportPath(a.key(), a.file()), commit: a.src.Commit, from: a.src.Found[a.name].Path, hold: hold}
}

// projectDir is one project folder definitions of a format go into.
type projectDir struct {
	dir  string
	copy bool // an agent reading it skips symlinked files
}

// projectDirs lists, sorted, the project folders definitions of format f
// go into: the enabled agents' own, minus those an agent reads through
// another agent's (reach's also rule, for workspaces).
func projectDirs(targets []target, f string) []projectDir {
	var picked []target
	for _, t := range targets {
		if t.format == f && t.project != "" {
			picked = append(picked, t)
		}
	}
	set := map[string]bool{}
	for _, t := range picked {
		through := slices.ContainsFunc(picked, func(o target) bool {
			return o.project != t.project && slices.Contains(t.projectAlso, o.project) && !slices.Contains(o.projectAlso, t.project)
		})
		if !through {
			set[t.project] = set[t.project] || t.copy
		}
	}
	var out []projectDir
	for _, d := range slices.Sorted(maps.Keys(set)) {
		out = append(out, projectDir{dir: d, copy: set[d]})
	}
	return out
}

// syncWorkspaces converges every published workspace's attached
// definitions, then releases what Berth wrote into workspaces no longer
// published. It returns a label per workspace that failed.
func (s Syncer) syncWorkspaces(targets []target, wants map[string][]wsWant) []string {
	if s.Workspaces == "" {
		return nil
	}
	store := wsstate.Store{Home: s.Home, Published: s.Workspaces}
	pub, err := store.Workspaces()
	if err != nil {
		s.logf("%v", err)
		return []string{"workspaces"}
	}
	var failed []string
	for _, id := range slices.Sorted(maps.Keys(pub)) {
		err := store.Update(id, func(ws string, st *wsstate.State) error {
			return s.convergeWorkspace(id, ws, &st.Subagents, wants[id], targets)
		})
		if err != nil && !errors.Is(err, wsstate.ErrGone) {
			s.logf("workspace %s: %v", id, err)
			failed = append(failed, fmt.Sprintf("workspace %s (%v)", id, err))
		}
	}
	ids, err := store.IDs()
	if err != nil {
		s.logf("%v", err)
	}
	for _, id := range ids {
		if _, ok := pub[id]; ok {
			continue
		}
		if err := store.Release(id, func(st *wsstate.State) { s.Release(id, &st.Subagents) }); err != nil {
			s.logf("releasing workspace %s: %v", id, err)
		}
	}
	return failed
}

// convergeWorkspace makes ws hold exactly the wanted definitions, as sec
// records them. Entries no longer wanted are removed; held ones stay.
func (s Syncer) convergeWorkspace(id, ws string, sec *wsstate.Subagents, wants []wsWant, targets []target) error {
	if sec.Path != "" && sec.Path != ws {
		s.Release(id, sec) // the id now names another folder
	}
	if sec.Entries == nil {
		sec.Entries = map[string]wsstate.Subagent{}
	}
	sec.Path, sec.Error, sec.Skipped = ws, "", map[string]string{}
	if fi, err := os.Stat(ws); err != nil || !fi.IsDir() {
		if len(wants) == 0 && len(sec.Entries) == 0 {
			return nil // nothing to place or remove
		}
		sec.Error = fmt.Sprintf("the folder %s is missing", ws)
		return errors.New(sec.Error)
	}
	wanted := map[string]wsWant{}
	for _, w := range wants {
		wanted[w.key] = w
	}
	var errs []error
	for _, key := range slices.Sorted(maps.Keys(sec.Entries)) {
		e := sec.Entries[key]
		if w, ok := wanted[key]; ok && (w.hold || w.mode == e.Mode) {
			continue
		}
		if err := s.removeEntry(ws, &e); err != nil {
			sec.Entries[key] = e
			errs = append(errs, entryError(e.Name, id, err))
			continue
		}
		delete(sec.Entries, key)
	}
	for _, w := range wants {
		e, had := sec.Entries[w.key]
		if w.hold || had && e.Mode != w.mode {
			continue // held, or a mode switch stopped by local edits
		}
		err := s.placeEntry(ws, w, projectDirs(targets, w.format), &e, sec)
		if len(e.Files) > 0 || e.Edited {
			sec.Entries[w.key] = e
		} else {
			delete(sec.Entries, w.key)
		}
		if err != nil {
			errs = append(errs, entryError(w.name, id, err))
		}
	}
	sec.Dirs = wsstate.RemoveEmpty(ws, sec.Dirs)
	if err := errors.Join(errs...); err != nil {
		sec.Error = err.Error()
		return err
	}
	return nil
}

// entryError names the definition and workspace: "reviewer in api has
// local edits".
func entryError(name, id string, err error) error {
	if errors.Is(err, errLocalEdits) {
		return fmt.Errorf("%s in %s %w", name, id, err)
	}
	return fmt.Errorf("%s in %s: %w", name, id, err)
}

// placeEntry puts w's file in every folder of dirs: links (copies for an
// agent that skips links) in link mode, copies in vendor mode. A vendored
// copy the user changed stops it, unless e.Force says Overwrite.
func (s Syncer) placeEntry(ws string, w wsWant, dirs []projectDir, e *wsstate.Subagent, sec *wsstate.Subagents) error {
	vendor := w.mode == config.ModeVendor
	if vendor && e.Mode == config.ModeVendor && !e.Force {
		edited, err := s.edited(ws, e.Files)
		if err != nil {
			return err
		}
		if edited {
			e.Edited = true
			return errLocalEdits
		}
	}
	want := map[string]bool{} // relative path → copy
	for _, d := range dirs {
		want[path.Join(d.dir, w.file)] = vendor || d.copy
	}
	files := map[string]string{}
	var errs []error
	for _, rel := range slices.Sorted(maps.Keys(e.Files)) {
		if _, ok := want[rel]; ok {
			continue
		}
		if err := s.removeRel(ws, rel, e.Files[rel], e.Force); err != nil {
			files[rel] = e.Files[rel]
			errs = append(errs, err)
		}
	}
	for _, rel := range slices.Sorted(maps.Keys(want)) {
		dir := path.Dir(rel)
		if err := wsstate.Plain(ws, dir); err != nil {
			sec.Skipped[rel] = err.Error()
			s.logf("%s: %v; leaving it alone", rel, err)
			continue
		}
		made, err := wsstate.MkdirAll(ws, dir)
		sec.Dirs = wsstate.AddDirs(sec.Dirs, made...)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		full := filepath.Join(ws, filepath.FromSlash(rel))
		prev, had := e.Files[rel]
		if had && e.Force {
			if prev, err = content(full); err != nil {
				errs = append(errs, err)
				continue
			}
		}
		got, err := s.place(full, w.export, want[rel], prev)
		switch {
		case err != nil:
			errs = append(errs, err)
			if had {
				files[rel] = e.Files[rel]
			}
		case got == "" && had:
			sec.Skipped[rel] = "changed since Berth placed it; Berth left it alone"
			s.logf("%s changed in %s; Berth no longer manages it", rel, ws)
		case got == "":
			sec.Skipped[rel] = "already exists; Berth left it alone"
			s.logf("%s already exists in %s; leaving it alone", rel, ws)
		default:
			files[rel] = got
		}
	}
	*e = wsstate.Subagent{Name: w.name, Mode: w.mode, Commit: w.commit, From: w.from, Files: files}
	return errors.Join(errs...)
}

// edited reports whether a vendored copy in files no longer holds what
// Berth wrote. A missing copy has nothing left to protect.
func (s Syncer) edited(ws string, files map[string]string) (bool, error) {
	for _, rel := range slices.Sorted(maps.Keys(files)) {
		cur, err := content(filepath.Join(ws, filepath.FromSlash(rel)))
		if err != nil {
			return false, err
		}
		if cur != "" && cur != files[rel] {
			return true, nil
		}
	}
	return false, nil
}

// removeRel removes ws/rel if it still holds c, or (force) whatever file
// is there.
func (s Syncer) removeRel(ws, rel, c string, force bool) error {
	full := filepath.Join(ws, filepath.FromSlash(rel))
	if err := wsstate.Plain(ws, path.Dir(rel)); err != nil {
		s.logf("%s: %v; leaving it alone", rel, err)
		return nil
	}
	if force {
		cur, err := content(full)
		if err != nil {
			return err
		}
		if cur != "other" {
			c = cur
		}
	}
	return s.remove(full, c)
}

// removeEntry removes everything e placed in ws. A vendored copy with
// local edits stops it (errLocalEdits, e.Edited set) unless e.Force; the
// entry's other files stay then too.
func (s Syncer) removeEntry(ws string, e *wsstate.Subagent) error {
	if e.Mode == config.ModeVendor && !e.Force {
		edited, err := s.edited(ws, e.Files)
		if err != nil {
			return err
		}
		if edited {
			e.Edited = true
			return errLocalEdits
		}
	}
	var errs []error
	for _, rel := range slices.Sorted(maps.Keys(e.Files)) {
		if err := s.removeRel(ws, rel, e.Files[rel], e.Force); err != nil {
			errs = append(errs, err)
			continue
		}
		delete(e.Files, rel)
	}
	if err := errors.Join(errs...); err != nil {
		return err
	}
	if e.Mode == config.ModeVendor {
		s.logf("removed the vendored copies of %s from %s", e.Name, ws)
	}
	return nil
}

// Release removes everything sec records, for a workspace Berth forgot or
// whose id now names another folder, empties sec and returns what it had
// to leave in place.
func (s Syncer) Release(id string, sec *wsstate.Subagents) []string {
	var kept []string
	if ws := sec.Path; ws != "" {
		for _, key := range slices.Sorted(maps.Keys(sec.Entries)) {
			e := sec.Entries[key]
			e.Force = false
			if err := s.removeEntry(ws, &e); err != nil {
				msg := entryError(e.Name, id, err).Error()
				s.logf("%s; leaving it in place", msg)
				kept = append(kept, msg)
			}
		}
		wsstate.RemoveEmpty(ws, sec.Dirs)
	}
	*sec = wsstate.Subagents{}
	return kept
}

// Resolve settles a vendored definition of workspace id that local edits
// stopped: skills.ResolveOverwrite lets the next sync replace or remove
// it anyway, skills.ResolveRelease makes Berth forget it, leaving its
// files.
func Resolve(store wsstate.Store, id, key, action string) error {
	if action != skills.ResolveOverwrite && action != skills.ResolveRelease {
		return &skills.Error{Code: "invalid_request", Field: "action", Message: "The action must be overwrite or release"}
	}
	return store.Update(id, func(_ string, st *wsstate.State) error {
		e, ok := st.Subagents.Entries[key]
		if !ok || e.Mode != config.ModeVendor {
			return &skills.Error{Code: "not_vendored", Field: "name", Message: fmt.Sprintf("Berth has no vendored copy of %s in %s", key, id)}
		}
		if action == skills.ResolveRelease {
			delete(st.Subagents.Entries, key)
			return nil
		}
		e.Force = true
		st.Subagents.Entries[key] = e
		return nil
	})
}
