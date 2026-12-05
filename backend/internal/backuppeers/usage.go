package backuppeers

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path"
	"sync"
	"time"
)

// What the folders a keeper keeps hold, for the backupPeers heartbeat key
// (hub-link-protocol.md 7.9.3) and the Backups page. A folder can hold
// hundreds of archives, so it is walked at most every 10 minutes, in a
// goroutine of its own, never on the heartbeat's path: a read that finds the
// figures older than that asks for new ones and answers with what it has.

// UsageEvery is how often the folders are walked at most.
const UsageEvery = 10 * time.Minute

// A sender writes what it likes in its folder, millions of empty files
// included, and the walk runs as root: it reads each directory a batch at a
// time, and stops a folder at walkMaxEntries entries or after walkMaxTime,
// when its figures are a lower bound (Kept.Partial).
var (
	walkMaxEntries = 100_000
	walkMaxTime    = 30 * time.Second
)

const walkBatch = 256

// Kept is one sender a keeper keeps backups for, as the heartbeat and the
// Backups page show it.
type Kept struct {
	Sender string    `json:"sender"`
	User   string    `json:"user"`
	Since  time.Time `json:"since,omitzero"`
	// Known is false until the folder has been walked once.
	Known bool  `json:"known"`
	Bytes int64 `json:"bytes"`
	Files int64 `json:"files"`
	// LastWriteAt is the newest file's time; nil for an empty folder.
	LastWriteAt *time.Time `json:"lastWriteAt,omitempty"`
	// Partial says the walk stopped at its bound: Bytes and Files are at
	// least these.
	Partial bool `json:"partial,omitempty"`
	// Paused, while partners' writes are paused for the disk floor, says so
	// in words (space.go).
	Paused string `json:"paused,omitempty"`
}

type reading struct {
	bytes, files int64
	last         time.Time
	partial      bool
}

type usage struct {
	mu       sync.Mutex
	readings map[string]reading
	at       time.Time
	running  bool
	dirty    bool
}

// stale asks for the next read to walk again.
func (u *usage) stale() {
	u.mu.Lock()
	u.dirty = true
	u.mu.Unlock()
}

// List is every sender this keeper keeps backups for, oldest first, with
// what each folder held when it was last walked. It never waits for a walk.
func (k *Keeper) List(ctx context.Context) ([]Kept, error) {
	recs, err := k.load(ctx)
	if err != nil {
		return nil, err
	}
	k.usage.mu.Lock()
	due := !k.usage.running && (k.usage.dirty || k.usage.at.IsZero() || k.now().Sub(k.usage.at) >= UsageEvery)
	if due {
		k.usage.running, k.usage.dirty = true, false
	}
	readings := k.usage.readings
	k.usage.mu.Unlock()
	if due {
		go k.walk(recs)
	}
	_, note := k.Paused()
	out := make([]Kept, 0, len(recs))
	for _, r := range recs {
		e := Kept{Sender: r.Sender, User: r.User, Since: r.Since, Paused: note}
		if got, ok := readings[r.Sender]; ok {
			e.Known, e.Bytes, e.Files, e.Partial = true, got.bytes, got.files, got.partial
			if !got.last.IsZero() {
				last := got.last.UTC()
				e.LastWriteAt = &last
			}
		}
		out = append(out, e)
	}
	return out, nil
}

// Refresh walks the folders now and waits for it; for tests and for the
// first read after start.
func (k *Keeper) Refresh(ctx context.Context) error {
	recs, err := k.load(ctx)
	if err != nil {
		return err
	}
	k.usage.mu.Lock()
	k.usage.running = true
	k.usage.mu.Unlock()
	k.walk(recs)
	return nil
}

func (k *Keeper) walk(recs []record) {
	readings := map[string]reading{}
	for _, r := range recs {
		if got, err := walkFolder(k.folder(r.Sender), k.now); err == nil {
			readings[r.Sender] = got
		}
	}
	k.usage.mu.Lock()
	k.usage.readings, k.usage.at, k.usage.running = readings, k.now(), false
	k.usage.mu.Unlock()
}

// walkFolder counts the regular files under dir and their bytes, and the
// newest one's time. It reads through an os.Root, so nothing it opens is
// outside dir whatever links the sender made, and it never follows a link to
// a file it counts. It reads each directory walkBatch entries at a time, so a
// directory of millions holds no more than that in memory, and it stops at
// walkMaxEntries entries or walkMaxTime, with the reading marked partial.
func walkFolder(dir string, now func() time.Time) (reading, error) {
	var got reading
	root, err := os.OpenRoot(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return got, nil
		}
		return got, err
	}
	defer root.Close()
	deadline := now().Add(walkMaxTime)
	entries := 0
	pending := []string{"."}
	for len(pending) > 0 {
		name := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		f, err := root.Open(name)
		if err != nil {
			continue
		}
		for {
			batch, err := f.ReadDir(walkBatch)
			for _, d := range batch {
				entries++
				switch {
				case d.IsDir():
					pending = append(pending, path.Join(name, d.Name()))
				case d.Type().IsRegular():
					info, err := d.Info()
					if err != nil || !info.Mode().IsRegular() {
						continue
					}
					got.bytes += info.Size()
					got.files++
					if info.ModTime().After(got.last) {
						got.last = info.ModTime()
					}
				}
				if entries >= walkMaxEntries || !now().Before(deadline) {
					got.partial = true
					f.Close()
					return got, nil
				}
			}
			if err != nil || len(batch) == 0 {
				break
			}
		}
		f.Close()
	}
	return got, nil
}
