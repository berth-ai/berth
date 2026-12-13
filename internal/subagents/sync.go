package subagents

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/berth-ai/berth/internal/agentset"
	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/locksource"
	"github.com/berth-ai/berth/internal/skills"
	"github.com/berth-ai/berth/internal/subagents/format"
)

// SyncTimeout bounds one berth subagents sync.
const SyncTimeout = 10 * time.Minute

// Syncer converges subagent definitions for the installed agent set: one
// export per attached definition, at its source's commit, placed in the
// definitions folder of every agent that reads its format. An agent whose
// descriptor says copy gets a copy, the others a link. It changes only
// the links and copies it made itself, and a copy only while it still
// holds what Berth wrote.
//
// It follows skills.Syncer closely without sharing its code: a definition
// is one file, not a folder; it reaches only the agents of its format;
// some agents need copies; and a workspace has no shared folder to vendor
// into. Fold the two together if a third converger of this shape appears.
type Syncer struct {
	Set        agentset.Set // the merged agent set
	Layer      string       // the wrapper layer, /var/lib/berth/bin
	Home       string       // the agent user's home
	ConfigHome string       // $XDG_CONFIG_HOME; empty means Home/.config
	DataHome   string       // $XDG_DATA_HOME; empty means Home/.local/share
	Settings   string       // subagents.json; empty means no sources
	Workspaces string       // workspaces.json; empty means no workspaces
	Git        skills.Git
	Log        io.Writer
}

// target is one enabled agent that can receive definitions.
type target struct {
	dep, name   string
	format      string
	desc        string   // the descriptor's dir, as also lists it
	dir         string   // desc resolved
	also        []string // descriptor paths
	project     string   // its definitions folder in a workspace; empty means none
	projectAlso []string // other agents' project folders it reads too
	copy        bool     // the agent skips symlinked files
}

// attachment is one attached definition of one source.
type attachment struct {
	source, name string
	src          config.Source
	att          config.Attachment
	format       format.Format
}

// key names the attachment's export, <source>/<name> under the store.
func (a attachment) key() string { return a.source + "/" + a.name }

// file is the definition's file name in the store and in agents' folders.
func (a attachment) file() string { return a.name + a.format.Ext }

func (a attachment) label() string { return a.name + " from " + a.source }

// Run converges every attachment. One that fails keeps what it placed and
// does not stop the others; the error names every failed one. A missing
// attachment (its source no longer holds a valid definition of that name)
// keeps what it placed and its export and is only logged.
func (s Syncer) Run(ctx context.Context) error {
	targets := s.targets()
	sources := map[string]config.Source{}
	if s.Settings != "" {
		var err error
		if sources, err = config.ReadSubagentsFile(s.Settings); err != nil {
			return err
		}
	}
	statePath := StatePath(s.Home)
	st, err := loadState(statePath)
	if err != nil {
		s.logf("%v; starting over", err)
	}
	keep, used := map[string]placed{}, map[string]bool{}
	wants := map[string][]wsWant{}
	var failed []string
	for _, id := range slices.Sorted(maps.Keys(sources)) {
		src := sources[id]
		f, known := format.Lookup(src.Format)
		for _, name := range slices.Sorted(maps.Keys(src.Attached)) {
			a := attachment{source: id, name: name, src: src, att: src.Attached[name], format: f}
			used[a.key()] = true
			if !a.att.Enabled {
				continue
			}
			// hold: keep what agents and workspaces have, change nothing.
			hold := false
			if fr, ok := src.Found[name]; !ok || !fr.Valid() {
				s.logf("%s is not in %s at %s; keeping it where it is", name, id, short(src.Commit))
				hold = true
			} else if !known {
				s.logf("%s: this Berth does not know the format %q; leaving it as it was", a.label(), src.Format)
				failed = append(failed, a.label())
				hold = true
			} else if err := s.ensureExport(ctx, a, &st); err != nil {
				s.logf("%s: %v; leaving it as it was", a.label(), err)
				failed = append(failed, a.label())
				hold = true
			}
			for _, ws := range slices.Sorted(maps.Keys(a.att.Workspaces)) {
				wants[ws] = append(wants[ws], s.wsWant(a, ws, hold))
			}
			if hold {
				s.keepFiles(st, a.key(), keep)
				continue
			}
			for _, t := range reach(targets, a.att.Agents, f.ID) {
				p := filepath.Join(t.dir, a.file())
				prev, had := st.Files[p]
				got, err := s.place(p, s.exportPath(a.key(), a.file()), t.copy, prev.Content)
				switch {
				case err != nil:
					s.logf("%s for %s: %v", a.label(), t.name, err)
					failed = append(failed, a.label())
					if had {
						keep[p] = prev
					}
				case got == "":
					s.logf("subagent %s is already defined by the user in %s; skipping it", a.name, t.dir)
				default:
					keep[p] = placed{Key: a.key(), Content: got}
				}
			}
		}
	}
	failed = append(failed, s.syncWorkspaces(targets, wants)...)
	for _, p := range slices.Sorted(maps.Keys(st.Files)) {
		if _, ok := keep[p]; ok {
			continue
		}
		if err := s.remove(p, st.Files[p].Content); err != nil {
			s.logf("cannot remove %s: %v", p, err)
			keep[p] = st.Files[p]
		}
	}
	st.Files = keep
	s.pruneExports(&st, used)
	s.pruneCaches(ctx, sources)
	if err := saveState(statePath, st); err != nil {
		return fmt.Errorf("save %s: %w", statePath, err)
	}
	if len(failed) > 0 {
		slices.Sort(failed)
		return fmt.Errorf("subagents failed: %s", strings.Join(slices.Compact(failed), ", "))
	}
	return nil
}

func (s Syncer) logf(format string, args ...any) {
	if s.Log != nil {
		fmt.Fprintf(s.Log, "berth subagents sync: "+format+"\n", args...)
	}
}

func short(commit string) string { return commit[:min(12, len(commit))] }

// targets lists the enabled agents with a subagents descriptor of a format
// this build knows, by package.
func (s Syncer) targets() []target {
	var out []target
	for _, dep := range slices.Sorted(maps.Keys(s.Set.Descriptors.Agents)) {
		t := s.Set.Descriptors.Agents[dep].Subagents
		if t == nil || !s.Set.Enabled(s.Layer, dep) {
			continue
		}
		if _, ok := format.Lookup(t.Format); !ok {
			continue
		}
		out = append(out, target{dep: dep, name: s.Set.Packages[dep].Meta.Name, format: t.Format, desc: t.Dir,
			dir: s.resolve(t.Dir), also: t.Also, project: t.Project, projectAlso: t.ProjectAlso, copy: t.Copy})
	}
	return out
}

// resolve expands a descriptor path; ParseDescriptors guarantees the prefix.
func (s Syncer) resolve(p string) string {
	return locksource.HomeDirs{Home: s.Home, ConfigHome: s.ConfigHome, DataHome: s.DataHome}.Expand(p)
}

// reach lists the agents of format f that get a file of their own: those
// in list (all when nil, none when empty), minus any that already see the
// definition through also.
func reach(targets []target, list []string, f string) []target {
	var picked []target
	for _, t := range targets {
		if t.format == f && (list == nil || slices.Contains(list, t.dep)) {
			picked = append(picked, t)
		}
	}
	var out []target
	for _, t := range picked {
		through := slices.ContainsFunc(picked, func(o target) bool {
			return o.dep != t.dep && slices.Contains(t.also, o.desc) && !slices.Contains(o.also, t.desc)
		})
		if !through {
			out = append(out, t)
		}
	}
	return out
}

// exportPath is the store file of export key, <source>/<name>: file in
// the source's folder.
func (s Syncer) exportPath(key, file string) string {
	source, _, _ := strings.Cut(key, "/")
	return filepath.Join(StoreDir(s.Home), source, file)
}

// ensureExport makes a's store file hold its definition at its source's
// commit, checked again with the format.
func (s Syncer) ensureExport(ctx context.Context, a attachment, st *state) error {
	f, src := a.src.Found[a.name], a.src
	final := s.exportPath(a.key(), a.file())
	want := export{Commit: src.Commit, Path: f.Path, File: a.file()}
	if fi, err := os.Stat(final); err == nil && fi.Mode().IsRegular() && st.Exports[a.key()] == want {
		return nil
	}
	switch {
	case !config.WorkspaceIDPattern.MatchString(a.source) || !config.SkillIDPattern.MatchString(a.name):
		return errors.New("the published source or definition name is malformed")
	case src.Kind != config.KindGit || !config.ValidCommit(src.Commit):
		return fmt.Errorf("%q is not a commit", src.Commit)
	case f.Path == "" || !config.ValidSkillPath(f.Path):
		return fmt.Errorf("%q is not a file", f.Path)
	}
	if !s.Git.AllowFile || !strings.HasPrefix(src.Repo, "file://") {
		if msg := config.CheckSkillRepo(src.Repo); msg != "" {
			return fmt.Errorf("repository %s", msg)
		}
	}
	data, err := s.Git.ReadFile(ctx, CacheDir(s.Home, src.Repo), src.Repo, src.Commit, f.Path, format.MaxSize)
	if err != nil {
		return err
	}
	switch d := a.format.Parse(f.Path, data); {
	case d.Err != nil:
		return fmt.Errorf("%s at %s: %w", f.Path, short(src.Commit), d.Err)
	case d.Name != a.name:
		return fmt.Errorf("%s at %s defines %s", f.Path, short(src.Commit), d.Name)
	}
	if err := os.MkdirAll(filepath.Dir(final), 0o755); err != nil {
		return err
	}
	tmp := final + ".berth-tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, final); err != nil {
		os.Remove(tmp)
		return err
	}
	if old, ok := st.Exports[a.key()]; ok && old.File != want.File {
		os.Remove(s.exportPath(a.key(), old.File)) // the source's format changed
	}
	st.Exports[a.key()] = want
	s.logf("installed %s at %s", a.label(), short(src.Commit))
	return nil
}

// keepFiles keeps what Berth placed from export key.
func (s Syncer) keepFiles(st state, key string, keep map[string]placed) {
	for p, pl := range st.Files {
		if pl.Key == key {
			keep[p] = pl
		}
	}
}

// pruneExports deletes the exports no attachment names, then the source
// folders that leaves empty.
func (s Syncer) pruneExports(st *state, used map[string]bool) {
	for _, key := range slices.Sorted(maps.Keys(st.Exports)) {
		if used[key] {
			continue
		}
		p := s.exportPath(key, st.Exports[key].File)
		if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
			s.logf("cannot remove %s: %v", key, err)
			continue
		}
		delete(st.Exports, key)
		os.Remove(filepath.Dir(p)) // only succeeds once the source folder is empty
		s.logf("removed %s", key)
	}
}

// place makes p hold export: a link to it, or (copy) a copy of it. prev
// is what Berth last placed there; something else at p is left alone, and
// got is "" then. got is what p holds afterwards.
func (s Syncer) place(p, export string, copy bool, prev string) (got string, err error) {
	w, err := want(export, copy)
	if err != nil {
		return "", err
	}
	cur, err := content(p)
	switch {
	case err != nil:
		return "", err
	case cur == w:
		return w, nil
	case cur != "" && (prev == "" || cur != prev):
		return "", nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return "", err
	}
	if err := write(p, export, w); err != nil {
		return "", err
	}
	if copy {
		s.logf("copied %s into %s", filepath.Base(p), filepath.Dir(p))
	} else {
		s.logf("linked %s into %s", filepath.Base(p), filepath.Dir(p))
	}
	return w, nil
}

// remove deletes p if it still holds c, what Berth placed there; anything
// else stays, and Berth forgets it.
func (s Syncer) remove(p, c string) error {
	cur, err := content(p)
	switch {
	case err != nil:
		return err
	case cur == "":
		return nil
	case cur != c:
		s.logf("%s changed; Berth no longer manages it", p)
		return nil
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	s.logf("removed %s", p)
	return nil
}

// pruneCaches deletes cache repositories no source uses, and drops from
// the others every commit no source pins.
func (s Syncer) pruneCaches(ctx context.Context, sources map[string]config.Source) {
	want := map[string][]string{}
	for _, src := range sources {
		dir := CacheDir(s.Home, src.Repo)
		want[dir] = append(want[dir], src.Commit)
	}
	s.Git.PruneCaches(ctx, CacheRoot(s.Home), want, s.logf)
}
