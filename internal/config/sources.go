package config

import (
	"fmt"
	"maps"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// Skills is the skills section: the repositories skills come from.
type Skills struct {
	Sources map[string]Source `json:"sources"`
}

// Subagents is the subagents section: the repositories subagent
// definitions come from. Its sources have a Format; skills sources do not.
type Subagents struct {
	Sources map[string]Source `json:"sources"`
}

// SubagentFormats are the subagent definition formats, sorted; package
// subagents/format reads each one.
var SubagentFormats = []string{"claude-md", "codex-toml", "copilot-agent-md", "gemini-md", "opencode-md"}

// Source is a repository folder at a ref, pinned to a commit. Found is its
// last scan, by skill name; Attached says which of those skills reach whom.
// A subagents source holds definition files of one Format instead.
//
// A well-known source (Kind KindWellKnown) is a website's Agent Skills
// index instead: Repo is the index's URL, Ref and Path are empty, Commit
// is the digest of the index as last scanned, and each Found row names the
// artifact to download and its digest.
type Source struct {
	Kind     string                `json:"kind,omitempty"` // KindGit or KindWellKnown
	Repo     string                `json:"repo"`
	Ref      string                `json:"ref"`              // what the user asked for; Commit is what it resolved to
	Path     string                `json:"path"`             // the folder scanned; empty is the whole repository
	Format   string                `json:"format,omitempty"` // a SubagentFormats entry; empty in a skills source
	Commit   string                `json:"commit"`
	Found    map[string]Found      `json:"found"`
	Attached map[string]Attachment `json:"attached"`
}

// The kinds of source: a git repository, or a website's well-known index.
const (
	KindGit       = ""
	KindWellKnown = "well-known"
)

// The artifact types of a well-known index entry.
const (
	ArtifactSkillMD = "skill-md"
	ArtifactArchive = "archive"
)

// ValidPin reports whether c can pin a source of kind: a commit for a git
// repository, a digest for a well-known index.
func ValidPin(kind, c string) bool {
	if kind == KindWellKnown {
		return ValidDigest(c)
	}
	return ValidCommit(c)
}

// Found is one SKILL.md of a source's last scan, or one definition file of
// a subagents source. A row with Error has no description and cannot be
// attached. URL, Digest and Type are set only in a well-known source,
// whose rows' Path is the skill's name. Risky, set only in a subagents
// source, lists the definition's keys that run code or widen permissions.
type Found struct {
	Path        string   `json:"path"`
	Description string   `json:"description,omitempty"`
	Risky       []string `json:"risky,omitempty"`
	Error       string   `json:"error,omitempty"`
	URL         string   `json:"url,omitempty"`
	Digest      string   `json:"digest,omitempty"`
	Type        string   `json:"type,omitempty"`
}

// Valid reports whether f can be attached.
func (f Found) Valid() bool { return f.Error == "" }

// Equal reports whether f and g are the same row.
func (f Found) Equal(g Found) bool {
	return f.Path == g.Path && f.Description == g.Description && slices.Equal(f.Risky, g.Risky) &&
		f.Error == g.Error && f.URL == g.URL && f.Digest == g.Digest && f.Type == g.Type
}

// Attachment gives one found skill to agents and workspaces. Agents nil
// means every agent, including ones added later; empty means none.
// Workspaces maps a workspace id to ModeLink or ModeVendor.
type Attachment struct {
	Enabled    bool              `json:"enabled"`
	Agents     []string          `json:"agents"`
	Workspaces map[string]string `json:"workspaces"`
}

// How a workspace gets a skill: linked and hidden from git, or copied in.
const (
	ModeLink   = "link"
	ModeVendor = "vendor"
)

// MaxFound is the most skills one source lists; berth skills scan stops
// there too.
const MaxFound = 200

// Missing lists, sorted, the attached names s has no valid found row for:
// an update dropped them or broke their SKILL.md.
func (s Source) Missing() []string {
	var out []string
	for _, name := range slices.Sorted(maps.Keys(s.Attached)) {
		if f, ok := s.Found[name]; !ok || !f.Valid() {
			out = append(out, name)
		}
	}
	return out
}

// IDFrom turns text into an id of lowercase letters, digits and dashes, at
// most 64 long; "" when nothing usable is left.
func IDFrom(s string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(s) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			b.WriteRune(r)
			dash = false
			continue
		}
		dash = true
	}
	return strings.TrimRight(cut(b.String(), 64), "-")
}

// Suffixed is id with -n appended, shortened so it stays a valid id.
func Suffixed(id string, n int) string {
	tail := fmt.Sprintf("-%d", n)
	return strings.TrimRight(cut(id, 64-len(tail)), "-") + tail
}

func cut(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// SourceID derives a source id from repo's last two path segments
// (owner-repo), then owner-repo-<ref> when that is taken, then -2, -3 and
// so on.
func SourceID(repo, ref string, taken func(string) bool) string {
	base := "source"
	if u, err := url.Parse(repo); err == nil {
		segs := strings.Split(strings.TrimSuffix(strings.Trim(u.Path, "/"), ".git"), "/")
		if len(segs) > 2 {
			segs = segs[len(segs)-2:]
		}
		if id := IDFrom(strings.Join(segs, "-")); id != "" {
			base = id
		}
	}
	if !taken(base) {
		return base
	}
	id := IDFrom(base + "-" + ref)
	if !taken(id) {
		return id
	}
	for n := 2; ; n++ {
		if c := Suffixed(id, n); !taken(c) {
			return c
		}
	}
}

// ProviderOf names the source, other than skip, that already gives skill
// name to an agent that agents also picks, and that agent ("every agent"
// when both pick every agent). source is "" when there is none.
func ProviderOf(sources map[string]Source, name string, agents []string, skip string) (source, who string) {
	for _, id := range slices.Sorted(maps.Keys(sources)) {
		a, ok := sources[id].Attached[name]
		if !ok || id == skip {
			continue
		}
		if who, ok := overlap(a.Agents, agents); ok {
			return id, who
		}
	}
	return "", ""
}

// overlap names an agent both lists pick; nil picks every agent.
func overlap(a, b []string) (string, bool) {
	switch {
	case a == nil && b == nil:
		return "every agent", true
	case a == nil && len(b) > 0:
		return b[0], true
	case b == nil && len(a) > 0:
		return a[0], true
	}
	for _, p := range b {
		if slices.Contains(a, p) {
			return p, true
		}
	}
	return "", false
}

// A section is a config section that holds sources.
type section struct {
	name   string // skills or subagents
	unit   string // what a found row is: skill or subagent
	plural string
}

var (
	skillsSection    = section{"skills", "skill", "skills"}
	subagentsSection = section{"subagents", "subagent", "subagents"}
)

func (sec section) subagents() bool { return sec == subagentsSection }

// maxRisky caps a found row's risky keys, and riskyKeyPattern is one key.
const maxRisky = 32

var riskyKeyPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]{0,63}$`)

func validateSources(v *validator, sec section, sources map[string]Source, workspaces map[string]Workspace) {
	valid := map[string]Source{}
	for _, id := range slices.Sorted(maps.Keys(sources)) {
		s, field := sources[id], sec.name+".sources."+id
		if !WorkspaceIDPattern.MatchString(id) {
			v.add(field, "%q is not a source id: use 1 to 64 lowercase letters, digits and dashes", id)
			continue
		}
		valid[id] = s
		if msg := CheckSkillRepo(s.Repo); msg != "" {
			v.add(field+".repo", "%s", msg)
		}
		switch {
		case !sec.subagents() && s.Format != "":
			v.add(field+".format", "must be empty in a skills source")
		case sec.subagents() && !slices.Contains(SubagentFormats, s.Format):
			v.add(field+".format", "must be one of %s", strings.Join(SubagentFormats, ", "))
		}
		switch s.Kind {
		case KindGit:
			if !ValidGitRef(s.Ref) {
				v.add(field+".ref", "must be a branch, tag or commit")
			}
			if !ValidSkillPath(s.Path) {
				v.add(field+".path", "must be a folder inside the repository, such as %s", sec.plural)
			}
			if !ValidCommit(s.Commit) {
				v.add(field+".commit", "must be a full commit hash")
			}
		case KindWellKnown:
			if sec.subagents() {
				v.add(field+".kind", "must be empty: subagents come only from git repositories")
				continue
			}
			if s.Ref != "" {
				v.add(field+".ref", "must be empty for a well-known source")
			}
			if s.Path != "" {
				v.add(field+".path", "must be empty for a well-known source")
			}
			if !ValidDigest(s.Commit) {
				v.add(field+".commit", "must be a digest such as sha256:<64 hex digits>")
			}
		default:
			if sec.subagents() {
				v.add(field+".kind", "must be empty (a git repository)")
			} else {
				v.add(field+".kind", "must be empty (a git repository) or %s", KindWellKnown)
			}
		}
		validateFound(v, sec, field+".found", s)
		for _, name := range slices.Sorted(maps.Keys(s.Attached)) {
			validateAttachment(v, sec, field+".attached."+name, name, s.Attached[name], workspaces)
		}
	}
	validateProviders(v, sec, valid)
}

func validateFound(v *validator, sec section, field string, s Source) {
	if len(s.Found) > MaxFound {
		v.add(field, "must list at most %d %s", MaxFound, sec.plural)
		return
	}
	for _, name := range slices.Sorted(maps.Keys(s.Found)) {
		f, ff := s.Found[name], field+"."+name
		if !SkillIDPattern.MatchString(name) {
			v.add(ff, "%q is not a %s name: use 1 to 64 lowercase letters, digits and dashes", name, sec.unit)
			continue
		}
		if !ValidSkillPath(f.Path) || !within(f.Path, s.Path) {
			if sec.subagents() {
				v.add(ff+".path", "must be a file in the source's folder or below it")
			} else {
				v.add(ff+".path", "must be the source's folder or a folder inside it")
			}
		} else if sec.subagents() && f.Valid() && !strings.HasPrefix(path.Base(f.Path), name+".") {
			v.add(ff+".path", "must be a file named %s followed by the format's extension", name)
		}
		validateArtifact(v, ff, s.Kind, f)
		validateRisky(v, sec, ff+".risky", f)
		switch d, e := utf8.RuneCountInString(f.Description), utf8.RuneCountInString(f.Error); {
		case e > 1024:
			v.add(ff+".error", "must be at most 1024 characters")
		case e > 0 && d > 0:
			v.add(ff+".description", "must be empty when the %s has an error", sec.unit)
		case e == 0 && (d == 0 || d > 1024):
			v.add(ff+".description", "must be 1 to 1024 characters")
		}
	}
}

// validateRisky checks found row f's risky keys: only a valid row of a
// subagents source has any, sorted and each listed once.
func validateRisky(v *validator, sec section, field string, f Found) {
	switch {
	case len(f.Risky) == 0:
		return
	case !sec.subagents() || !f.Valid():
		v.add(field, "only a valid subagent has risky keys")
		return
	case len(f.Risky) > maxRisky:
		v.add(field, "must list at most %d keys", maxRisky)
		return
	}
	for i, k := range f.Risky {
		switch {
		case !riskyKeyPattern.MatchString(k):
			v.add(fmt.Sprintf("%s[%d]", field, i), "%q is not a key name", k)
		case i > 0 && f.Risky[i-1] >= k:
			v.add(fmt.Sprintf("%s[%d]", field, i), "keys must be sorted and listed once")
		}
	}
}

// validateArtifact checks the artifact fields of found row f: set and well
// formed in a valid row of a well-known source, empty everywhere else.
func validateArtifact(v *validator, field, kind string, f Found) {
	if kind != KindWellKnown || !f.Valid() {
		if f.URL != "" || f.Digest != "" || f.Type != "" {
			v.add(field, "only a valid skill of a well-known source has a url, digest and type")
		}
		return
	}
	if msg := CheckArtifactURL(f.URL); msg != "" {
		v.add(field+".url", "%s", msg)
	}
	if !ValidDigest(f.Digest) {
		v.add(field+".digest", "must be sha256:<64 hex digits>")
	}
	if f.Type != ArtifactSkillMD && f.Type != ArtifactArchive {
		v.add(field+".type", "must be %s or %s", ArtifactSkillMD, ArtifactArchive)
	}
}

// within reports whether folder p is dir or inside it; "" is the whole
// repository.
func within(p, dir string) bool { return dir == "" || p == dir || strings.HasPrefix(p, dir+"/") }

func validateAttachment(v *validator, sec section, field, name string, a Attachment, workspaces map[string]Workspace) {
	if !SkillIDPattern.MatchString(name) {
		v.add(field, "%q is not a %s name: use 1 to 64 lowercase letters, digits and dashes", name, sec.unit)
		return
	}
	for i, p := range a.Agents {
		if !packagePattern.MatchString(p) {
			v.add(fmt.Sprintf("%s.agents[%d]", field, i), "%q is not an npm package name", p)
		}
	}
	for _, ws := range slices.Sorted(maps.Keys(a.Workspaces)) {
		switch _, ok := workspaces[ws]; {
		case !ok:
			v.add(field+".workspaces."+ws, "there is no workspace %s", ws)
		case a.Workspaces[ws] != ModeLink && a.Workspaces[ws] != ModeVendor:
			v.add(field+".workspaces."+ws, "must be link or vendor")
		}
	}
}

// validateProviders enforces one provider per name per target in a
// section: for every agent and every workspace, at most one source
// attaches a name, enabled or not. The later source, in id order, carries
// the error.
func validateProviders(v *validator, sec section, sources map[string]Source) {
	earlier := map[string]Source{}
	for _, id := range slices.Sorted(maps.Keys(sources)) {
		s := sources[id]
		for _, name := range slices.Sorted(maps.Keys(s.Attached)) {
			a, field := s.Attached[name], sec.name+".sources."+id+".attached."+name
			if other, who := ProviderOf(earlier, name, a.Agents, ""); other != "" {
				v.add(field+".agents", "%s already gets %s from %s", who, name, other)
			}
			for _, ws := range slices.Sorted(maps.Keys(a.Workspaces)) {
				for _, oid := range slices.Sorted(maps.Keys(earlier)) {
					if _, ok := earlier[oid].Attached[name].Workspaces[ws]; ok {
						v.add(field+".workspaces."+ws, "workspace %s already gets %s from %s", ws, name, oid)
						break
					}
				}
			}
		}
		earlier[id] = s
	}
}

func validateMCPWorkspaces(v *validator, m map[string][]string, workspaces map[string]Workspace) {
	for _, id := range slices.Sorted(maps.Keys(m)) {
		field := "mcp.workspaces." + id
		if !serverIDPattern.MatchString(id) {
			v.add(field, "%q is not a server id", id)
			continue
		}
		if len(m[id]) == 0 {
			v.add(field, "must name at least one workspace; remove it to attach the server to none")
		}
		for i, ws := range m[id] {
			if _, ok := workspaces[ws]; !ok {
				v.add(fmt.Sprintf("%s[%d]", field, i), "there is no workspace %s", ws)
			}
		}
	}
}

// normalize fills empty maps and sorts agent lists, so equal sections
// compare and print the same.
func (s *Skills) normalize() { normalizeSources(&s.Sources) }

func (s *Subagents) normalize() { normalizeSources(&s.Sources) }

func normalizeSources(sources *map[string]Source) {
	if *sources == nil {
		*sources = map[string]Source{}
	}
	for id, src := range *sources {
		if src.Found == nil {
			src.Found = map[string]Found{}
		}
		if src.Attached == nil {
			src.Attached = map[string]Attachment{}
		}
		for name, a := range src.Attached {
			if a.Agents != nil {
				slices.Sort(a.Agents)
				a.Agents = slices.Compact(a.Agents)
			}
			if a.Workspaces == nil {
				a.Workspaces = map[string]string{}
			}
			src.Attached[name] = a
		}
		(*sources)[id] = src
	}
}
