package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
)

// SubagentsFileSchema is the schema of subagents.json, the copy of the
// subagent sources that berth subagents sync reads: it runs as agent,
// which cannot read config.json.
const SubagentsFileSchema = 1

// WriteSubagentsFile publishes s for the agent-side converger; mode 0640,
// owned by uid:gid (-1 keeps it).
func WriteSubagentsFile(path string, s map[string]Source, uid, gid int) error {
	raw, err := json.MarshalIndent(skillsFile{Schema: SubagentsFileSchema, Sources: s}, "", "  ")
	if err != nil {
		return err
	}
	return WriteFileAtomic(path, append(raw, '\n'), 0o640, uid, gid)
}

// ReadSubagentsFile reads subagents.json; a missing file holds no
// sources. Any other schema is refused: the broker rewrites the file when
// it starts.
func ReadSubagentsFile(path string) (map[string]Source, error) {
	out := map[string]Source{}
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	var f skillsFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return out, fmt.Errorf("%s: %w", path, err)
	}
	if f.Schema != SubagentsFileSchema {
		return out, fmt.Errorf("%s has schema %d; this Berth reads schema %d", path, f.Schema, SubagentsFileSchema)
	}
	if f.Sources != nil {
		out = f.Sources
	}
	return out, nil
}
