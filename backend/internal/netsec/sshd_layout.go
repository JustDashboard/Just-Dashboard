package netsec

import (
	"bufio"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Where sshd's configuration lives is not the same question on every
// distribution this runs on.
//
// Debian, Ubuntu, the RHEL family and Arch keep /etc/ssh/sshd_config, and every
// current one includes /etc/ssh/sshd_config.d/*.conf at its top. RHEL 8 has no
// Include at all, so a drop-in there is a file sshd never opens. openSUSE
// Tumbleweed ships no /etc/ssh/sshd_config: sshd falls back to the vendor file
// /usr/etc/ssh/sshd_config, which includes both /etc/ssh/sshd_config.d and
// /usr/etc/ssh/sshd_config.d — and /usr is not mounted into this container, so
// it is read through the host's root.
//
// And the order is the whole point: sshd keeps the first value it reads for a
// keyword. A drop-in named 99-… loses to cloud-init's 50-cloud-init.conf
// setting PasswordAuthentication yes, so the dashboard's file is named to sort
// first, and every value is traced to the file and line it came from, so a
// value some other file still wins is said rather than reported as applied.

// sshHost opens the host's files. root is set only by tests, which build a
// host under a temporary directory.
type sshHost struct{ root string }

// sshdHost is the host this process configures.
var sshdHost = sshHost{}

// path maps a path on the host to one this process can open. The stack mounts
// the host's /etc, /home and /root at their own paths and the whole host under
// HostPath; /usr is not mounted at all, and the container's own /usr is not
// the host's.
func (h sshHost) path(p string) string {
	if h.root != "" {
		return filepath.Join(h.root, p)
	}
	if strings.HasPrefix(p, "/usr/") {
		return hostexec.HostPath(p)
	}
	if _, err := os.Lstat(p); err != nil {
		if hp := hostexec.HostPath(p); hp != p {
			if _, err := os.Lstat(hp); err == nil {
				return hp
			}
		}
	}
	return p
}

func (h sshHost) exists(p string) bool {
	_, err := os.Stat(h.path(p))
	return err == nil
}

// sshdMainCandidates are where sshd looks for its main file, in its order:
// /etc first, then openSUSE's vendor file when /etc has none.
var sshdMainCandidates = []string{"/etc/ssh/sshd_config", "/usr/etc/ssh/sshd_config"}

// mainConfig is the file sshd reads first on this host.
func (h sshHost) mainConfig() string {
	for _, c := range sshdMainCandidates {
		if h.exists(c) {
			return c
		}
	}
	return sshdMainCandidates[0]
}

// sshValue is one value for a keyword, with where it was read.
type sshValue struct {
	Value string
	File  string
	Line  int
}

// SSHMatch is one conditional block: what it matches and where it is.
type SSHMatch struct {
	Criteria string `json:"criteria"`
	File     string `json:"file"`
	Line     int    `json:"line"`
	// Own marks the dashboard's own blocks (the backup partners' drop-in),
	// which are not an override somebody else left behind.
	Own bool `json:"own,omitempty"`
	// Keys are the keywords the block sets, lowercase, so a change to one of
	// them can say that this block still decides it for whom it matches.
	Keys []string `json:"keys,omitempty"`

	// criteria is the whole criteria (Criteria is clipped for the page),
	// body the block's lines as read, and cut says a keyword past the ones
	// Keys keeps was left out. The Match order rule reads these, so a long
	// User list or a block with the same criteria and other values is not
	// taken for something it is not.
	criteria string
	body     []string
	cut      bool
	// settings are the block's own values, the first one per keyword as sshd
	// takes it, Included files' too, so the lockout guard can tell a block
	// that leaves whoever it matches no way to authenticate.
	settings map[string]string
}

// fullCriteria is the whole criteria line, and whether it is known whole.
func (m SSHMatch) fullCriteria() (string, bool) {
	if m.criteria != "" {
		return m.criteria, true
	}
	return m.Criteria, !strings.HasSuffix(m.Criteria, "…")
}

// sshTree is the configuration as sshd reads it: every unconditional value in
// the order read, the conditional blocks, and the files in reading order.
type sshTree struct {
	Values  map[string][]sshValue
	Matches []SSHMatch
	Files   []string
	// IncludesDropIns says the main file includes /etc/ssh/sshd_config.d,
	// which is where the dashboard can write.
	IncludesDropIns bool
}

// first is the value sshd uses for key, and where it came from.
func (t *sshTree) first(key string) (sshValue, bool) {
	vs := t.Values[key]
	if len(vs) == 0 {
		return sshValue{}, false
	}
	return vs[0], true
}

// flat is the tree as parseSSHDDump returns `sshd -T`: values only.
func (t *sshTree) flat() map[string][]string {
	out := map[string][]string{}
	for k, vs := range t.Values {
		for _, v := range vs {
			out[k] = append(out[k], v.Value)
		}
	}
	return out
}

// readTree parses the main file and everything it includes. overrides stand in
// for a file's content (an empty string for a file about to be removed), so a
// planned write can be read as sshd would read it before anything is written.
func (h sshHost) readTree(main string, overrides map[string]*string) (*sshTree, error) {
	t := &sshTree{Values: map[string][]sshValue{}}
	if err := h.readConfig(t, main, overrides, 0); err != nil {
		return nil, err
	}
	return t, nil
}

func (h sshHost) open(p string, overrides map[string]*string) (*bufio.Scanner, func(), error) {
	if content, ok := overrides[p]; ok {
		if content == nil {
			return nil, nil, os.ErrNotExist
		}
		sc := bufio.NewScanner(strings.NewReader(*content))
		sc.Buffer(make([]byte, 0, 8192), 1<<20)
		return sc, func() {}, nil
	}
	f, err := os.Open(h.path(p))
	if err != nil {
		return nil, nil, err
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 8192), 1<<20)
	return sc, func() { f.Close() }, nil
}

func (h sshHost) readConfig(t *sshTree, p string, overrides map[string]*string, depth int) error {
	// sshd refuses deeply nested includes; the bound here is against a loop.
	if depth > 8 {
		return nil
	}
	sc, done, err := h.open(p, overrides)
	if err != nil {
		return err
	}
	defer done()
	t.Files = append(t.Files, p)
	n := 0
	for sc.Scan() {
		n++
		key, value, ok := splitDirective(sc.Text())
		if !ok {
			continue
		}
		if key == "match" {
			// Everything after a Match is conditional until the file ends:
			// sshd scopes a Match to the file it is in.
			t.Matches = append(t.Matches, SSHMatch{
				Criteria: clipText(value, 200), File: p, Line: n,
				Own: filepath.Base(p) == peersDropIn, criteria: strings.TrimSpace(value),
			})
			for sc.Scan() {
				n++
				k, v, ok := splitDirective(sc.Text())
				if !ok {
					continue
				}
				if k == "match" {
					t.Matches = append(t.Matches, SSHMatch{
						Criteria: clipText(v, 200), File: p, Line: n,
						Own: filepath.Base(p) == peersDropIn, criteria: strings.TrimSpace(v),
					})
					continue
				}
				last := &t.Matches[len(t.Matches)-1]
				if k == "include" {
					// An Include inside a Match is read under it: the
					// keywords its files set are the block's too.
					for _, inc := range h.includedFiles(v, overrides) {
						last.body = append(last.body, "include "+inc)
						h.addMatchKeys(last, inc, overrides)
					}
					continue
				}
				addMatchLine(last, k, v)
			}
			break
		}
		if key == "include" {
			for _, pattern := range strings.Fields(value) {
				if dropInPattern(includePattern(pattern)) {
					t.IncludesDropIns = true
				}
			}
			for _, inc := range h.includedFiles(value, overrides) {
				// A file that cannot be read is skipped as sshd would
				// fail on it: `sshd -t` is what reports that, not this.
				_ = h.readConfig(t, inc, overrides, depth+1)
			}
			continue
		}
		key = sshKeyword(key)
		t.Values[key] = append(t.Values[key], sshValue{Value: value, File: p, Line: n})
	}
	return sc.Err()
}

// includePattern is an Include pattern as sshd opens it: a relative one is
// resolved against /etc/ssh, not against the file it is written in.
func includePattern(pattern string) string {
	if !filepath.IsAbs(pattern) {
		return filepath.Join(sshConfigDir, pattern)
	}
	return pattern
}

// includedFiles are the files an Include line names, in sshd's order.
func (h sshHost) includedFiles(value string, overrides map[string]*string) []string {
	var out []string
	for _, pattern := range strings.Fields(value) {
		out = append(out, h.glob(includePattern(pattern), overrides)...)
	}
	return out
}

// addMatchKeys adds the keywords a file included under a Match sets. One
// level is read; an Include inside that file is not followed.
func (h sshHost) addMatchKeys(m *SSHMatch, p string, overrides map[string]*string) {
	sc, done, err := h.open(p, overrides)
	if err != nil {
		return
	}
	defer done()
	for sc.Scan() {
		if k, v, ok := splitDirective(sc.Text()); ok && k != "match" && k != "include" {
			addMatchLine(m, k, v)
		}
	}
}

func addMatchLine(m *SSHMatch, k, v string) {
	k = sshKeyword(k)
	v = strings.Join(strings.Fields(v), " ")
	m.body = append(m.body, k+" "+v)
	// Within a block, as everywhere, the first value counts.
	if m.settings == nil {
		m.settings = map[string]string{}
	}
	if _, ok := m.settings[k]; !ok {
		m.settings[k] = v
	}
	switch {
	case slices.Contains(m.Keys, k):
	case len(m.Keys) < 64:
		m.Keys = append(m.Keys, k)
	default:
		m.cut = true
	}
}

// sshKeyword folds a keyword onto the one name sshd keeps its value under.
// ChallengeResponseAuthentication is the old name of
// KbdInteractiveAuthentication since OpenSSH 8.7: whichever of the two comes
// first decides it, so a reader of either has to count both.
func sshKeyword(key string) string {
	if key == "challengeresponseauthentication" {
		return "kbdinteractiveauthentication"
	}
	return key
}

// glob expands an Include pattern in sshd's order (lexical), counting the
// files a planned write adds or removes.
func (h sshHost) glob(pattern string, overrides map[string]*string) []string {
	mapped := h.path(pattern)
	matches, _ := filepath.Glob(mapped)
	out := []string{}
	seen := map[string]bool{}
	prefix := strings.TrimSuffix(mapped, pattern)
	for _, m := range matches {
		hostPath := m
		if prefix != "" && strings.HasPrefix(m, prefix) {
			hostPath = m[len(prefix):]
		}
		if c, ok := overrides[hostPath]; ok && c == nil {
			continue
		}
		seen[hostPath] = true
		out = append(out, hostPath)
	}
	for p, c := range overrides {
		if c == nil || seen[p] {
			continue
		}
		if ok, _ := filepath.Match(pattern, p); ok {
			out = append(out, p)
		}
	}
	sort.Strings(out)
	return out
}

// dropInPattern reports whether an Include pattern takes in the drop-in
// directory the dashboard writes to.
func dropInPattern(pattern string) bool {
	probe := filepath.Join(sshConfigDir, "sshd_config.d", managedDropIn)
	ok, _ := filepath.Match(pattern, probe)
	return ok
}

// splitDirective reads one configuration line as sshd does: a keyword, then
// spaces, a tab or an equals sign, then the value; a quoted value loses its
// quotes; a comment or a blank line is nothing.
func splitDirective(line string) (string, string, bool) {
	line = strings.TrimSpace(line)
	if line == "" || strings.HasPrefix(line, "#") {
		return "", "", false
	}
	i := strings.IndexAny(line, " \t=")
	if i < 0 {
		return strings.ToLower(line), "", true
	}
	key := strings.ToLower(line[:i])
	rest := strings.TrimLeft(line[i:], " \t")
	rest = strings.TrimPrefix(rest, "=")
	rest = strings.TrimSpace(rest)
	return key, strings.Trim(rest, `"`), true
}
