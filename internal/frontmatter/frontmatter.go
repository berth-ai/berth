// Package frontmatter reads the YAML frontmatter that opens a Markdown file,
// shallowly: it lists the top-level keys and reads the scalar values of the
// keys a caller asks for. It handles the scalar forms agent files use
// (plain, quoted, and | or > blocks) and skips every other value, nested
// ones included. Skills and subagent definitions share it.
package frontmatter

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// Fields is one frontmatter block.
type Fields struct {
	Keys   []string          // every top-level key, in file order
	Values map[string]string // the scalar value of each asked key present
	Body   string            // the text after the closing ---
}

// Has reports whether the block sets key at the top level.
func (f Fields) Has(key string) bool { return slices.Contains(f.Keys, key) }

// Parse reads data's frontmatter; file names the file in errors, such as
// SKILL.md. Only the keys in scalars are read as values.
func Parse(data []byte, file string, scalars ...string) (Fields, error) {
	text := strings.TrimPrefix(strings.ReplaceAll(string(data), "\r\n", "\n"), "\ufeff")
	lines := strings.Split(text, "\n")
	if strings.TrimRight(lines[0], " ") != "---" {
		return Fields{}, fmt.Errorf("%s does not start with a --- frontmatter block", file)
	}
	var block []string
	end := -1
	for i, l := range lines[1:] {
		if strings.TrimRight(l, " ") == "---" {
			end = i + 1
			break
		}
		block = append(block, l)
	}
	if end < 0 {
		return Fields{}, fmt.Errorf("%s frontmatter has no closing ---", file)
	}
	f := Fields{Keys: []string{}, Values: map[string]string{}, Body: strings.Join(lines[end+1:], "\n")}
	for i := 0; i < len(block); i++ {
		l := block[i]
		if l == "" || indented(l) || strings.HasPrefix(l, "#") {
			continue
		}
		key, val, ok := strings.Cut(l, ":")
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		var cont []string
		for i+1 < len(block) && (block[i+1] == "" || indented(block[i+1])) {
			i++
			cont = append(cont, block[i])
		}
		if !ok {
			continue
		}
		f.Keys = append(f.Keys, key)
		if !slices.Contains(scalars, key) {
			continue
		}
		s, err := scalar(val, cont)
		if err != nil {
			return Fields{}, fmt.Errorf("%s %s %w", file, key, err)
		}
		f.Values[key] = s
	}
	return f, nil
}

func indented(l string) bool { return l[0] == ' ' || l[0] == '\t' }

func scalar(val string, cont []string) (string, error) {
	trimmed := make([]string, 0, len(cont))
	for _, c := range cont {
		trimmed = append(trimmed, strings.TrimSpace(c))
	}
	switch {
	case strings.HasPrefix(val, "|"):
		return strings.TrimRight(strings.Join(trimmed, "\n"), "\n"), nil
	case strings.HasPrefix(val, ">"):
		return fold(trimmed), nil
	case strings.HasPrefix(val, `"`):
		s, err := strconv.Unquote(strings.Join(append([]string{val}, trimmed...), " "))
		if err != nil {
			return "", errors.New("is a malformed double-quoted string")
		}
		return s, nil
	case strings.HasPrefix(val, "'"):
		s := strings.Join(append([]string{val}, trimmed...), " ")
		if len(s) < 2 || !strings.HasSuffix(s, "'") {
			return "", errors.New("is a malformed single-quoted string")
		}
		return strings.ReplaceAll(s[1:len(s)-1], "''", "'"), nil
	}
	s := fold(append([]string{val}, trimmed...))
	if i := strings.Index(s, " #"); i >= 0 {
		s = s[:i]
	}
	return strings.TrimSpace(s), nil
}

// fold joins lines with spaces; an empty line becomes a line break.
func fold(lines []string) string {
	var b strings.Builder
	for _, l := range lines {
		switch {
		case l == "":
			b.WriteString("\n")
		case b.Len() > 0 && !strings.HasSuffix(b.String(), "\n"):
			b.WriteString(" " + l)
		default:
			b.WriteString(l)
		}
	}
	return strings.TrimSpace(b.String())
}
