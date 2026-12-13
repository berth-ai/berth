// Package skills installs agent skills: folders holding a SKILL.md, taken
// from git repositories and pinned to a commit. berth skills scan lists and
// checks the skills at a ref; berth skills sync exports every configured
// skill once and links it into the agents' skills directories.
package skills

import (
	"errors"
	"fmt"
	"unicode/utf8"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/frontmatter"
)

// Meta is what Berth reads from a SKILL.md frontmatter.
type Meta struct {
	Name        string
	Description string
}

// ParseFrontmatter reads name and description from SKILL.md's YAML
// frontmatter, skipping every other key.
func ParseFrontmatter(data []byte) (Meta, error) {
	f, err := frontmatter.Parse(data, "SKILL.md", "name", "description")
	if err != nil {
		return Meta{}, err
	}
	m := Meta{Name: f.Values["name"], Description: f.Values["description"]}
	switch {
	case m.Name == "":
		return m, errors.New("SKILL.md has no name")
	case !config.SkillIDPattern.MatchString(m.Name):
		return m, fmt.Errorf("SKILL.md name %q must be 1 to 64 lowercase letters, digits and dashes", m.Name)
	case m.Description == "":
		return m, errors.New("SKILL.md has no description")
	case utf8.RuneCountInString(m.Description) > 1024:
		return m, errors.New("SKILL.md description is longer than 1024 characters")
	}
	return m, nil
}
