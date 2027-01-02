package dockerx

import (
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"time"
)

// A stack's page asks compose which services its files declare at every poll,
// and each answer is a `docker compose` process: a fifth of a second of a
// processor every ten seconds, for as long as the page is open, about files
// nobody has touched. The answer is kept while the files it was read from are
// the same ones (declaredInputs), and for declaredAge at most, which is how
// late the page may learn that an env_file a service names has gone.
//
// A stack whose files bring in others, through include or extends, is asked
// every time: the others are not known here, so a change to one of them could
// not be told.
type declaredServices struct {
	stamp    string
	at       time.Time
	services []string
}

const (
	declaredAge  = time.Minute
	declaredKept = 256
)

// declaredInputs identifies the files compose reads for a project, as they are
// now, from the arguments it is called with. ok is false for a project that
// reads more than those. A refused file stops the command even when an
// earlier file already ruled out caching.
func declaredInputs(dir string, base []string) (stamp string, ok bool, err error) {
	var b strings.Builder
	write := func(path string) {
		fi, err := os.Stat(path)
		if err != nil {
			fmt.Fprintf(&b, "%s absent\n", path)
			return
		}
		fmt.Fprintf(&b, "%s %d %d %d\n", path, fi.ModTime().UnixNano(), fi.Size(), inodeOf(fi))
	}
	write(filepath.Join(dir, ".env"))
	ok = true
	for i := 0; i+1 < len(base); i++ {
		switch base[i] {
		case "--env-file":
			write(base[i+1])
		case "-f":
			// A file can grow or be replaced after composeBase checked it.
			content, err := ReadComposeFile(base[i+1])
			if err != nil {
				return "", false, fmt.Errorf("%w: %w", ErrComposeProject, err)
			}
			if strings.Contains(content, "include") || strings.Contains(content, "extends") {
				ok = false
			}
			write(base[i+1])
		}
	}
	return b.String(), ok, nil
}

func inodeOf(fi os.FileInfo) uint64 {
	if st, ok := fi.Sys().(*syscall.Stat_t); ok {
		return st.Ino
	}
	return 0
}

// declaredFor is the kept answer for a project called with base.
func (c *Client) declaredFor(base []string, stamp string, now time.Time) ([]string, bool) {
	c.declaredMu.Lock()
	defer c.declaredMu.Unlock()
	kept, ok := c.declared[strings.Join(base, "\x00")]
	if !ok || kept.stamp != stamp || now.Sub(kept.at) >= declaredAge {
		return nil, false
	}
	return slices.Clone(kept.services), true
}

func (c *Client) keepDeclared(base []string, stamp string, asked time.Time, services []string) {
	c.declaredMu.Lock()
	defer c.declaredMu.Unlock()
	if c.declared == nil || len(c.declared) >= declaredKept {
		c.declared = map[string]declaredServices{}
	}
	c.declared[strings.Join(base, "\x00")] = declaredServices{stamp: stamp, at: asked, services: slices.Clone(services)}
}
