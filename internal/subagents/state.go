package subagents

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// StoreDir holds the exports, one folder per source with one file per
// attached definition.
func StoreDir(home string) string {
	return filepath.Join(home, ".local", "share", "berth", "subagents")
}

// StatePath records what Berth owns: store files, and the links and
// copies in the agents' definition folders.
func StatePath(home string) string {
	return filepath.Join(home, ".local", "state", "berth", "subagents-state.json")
}

type state struct {
	Exports map[string]export `json:"exports"` // "<source>/<name>" → what that store file holds
	Files   map[string]placed `json:"files"`   // absolute path → what Berth put there
}

// export is what one store file holds.
type export struct {
	Commit string `json:"commit"`
	Path   string `json:"path"` // the definition's file in the source
	File   string `json:"file"` // the store file's name: <name><ext>
}

// placed is one link or copy Berth made in an agent's folder.
type placed struct {
	Key     string `json:"key"`     // the export it came from
	Content string `json:"content"` // "link:<target>" or "sha256:<hex>"
}

func newState() state {
	return state{Exports: map[string]export{}, Files: map[string]placed{}}
}

func loadState(path string) (state, error) {
	st := newState()
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		return newState(), fmt.Errorf("%s: %w", path, err)
	}
	if st.Exports == nil {
		st.Exports = map[string]export{}
	}
	if st.Files == nil {
		st.Files = map[string]placed{}
	}
	return st, nil
}

func saveState(path string, st state) error {
	raw, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	raw = append(raw, '\n')
	if old, err := os.ReadFile(path); err == nil && bytes.Equal(old, raw) {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// content describes what is at p the way state records it: "link:<target>"
// for a symlink, "sha256:<hex>" for a regular file, "" when nothing is
// there, and "other" for anything else.
func content(p string) (string, error) {
	fi, err := os.Lstat(p)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return "", nil
	case err != nil:
		return "", err
	case fi.Mode()&fs.ModeSymlink != 0:
		target, err := os.Readlink(p)
		return "link:" + target, err
	case !fi.Mode().IsRegular():
		return "other", nil
	}
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), nil
}

// want is what placing export at a path records: a link to it, or (copy)
// a copy of it.
func want(export string, copy bool) (string, error) {
	if !copy {
		return "link:" + export, nil
	}
	return content(export)
}

// write makes p hold c, a link to export or a copy of it, through a
// temporary file beside it.
func write(p, export, c string) error {
	tmp := p + ".berth-tmp"
	os.Remove(tmp)
	if target, ok := strings.CutPrefix(c, "link:"); ok {
		if err := os.Symlink(target, tmp); err != nil {
			return err
		}
	} else {
		data, err := os.ReadFile(export)
		if err != nil {
			return err
		}
		if err := os.WriteFile(tmp, data, 0o644); err != nil {
			os.Remove(tmp)
			return err
		}
	}
	if err := os.Rename(tmp, p); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}
