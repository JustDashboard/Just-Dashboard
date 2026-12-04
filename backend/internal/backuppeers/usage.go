package backuppeers

import (
	"context"
	"io/fs"
	"path/filepath"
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
}

type reading struct {
	bytes, files int64
	last         time.Time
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
	out := make([]Kept, 0, len(recs))
	for _, r := range recs {
		e := Kept{Sender: r.Sender, User: r.User, Since: r.Since}
		if got, ok := readings[r.Sender]; ok {
			e.Known, e.Bytes, e.Files = true, got.bytes, got.files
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
		var got reading
		// WalkDir never follows a link, so a sender cannot point the count
		// at anything outside its folder.
		err := filepath.WalkDir(k.folder(r.Sender), func(_ string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if !d.Type().IsRegular() {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return nil
			}
			got.bytes += info.Size()
			got.files++
			if info.ModTime().After(got.last) {
				got.last = info.ModTime()
			}
			return nil
		})
		if err == nil {
			readings[r.Sender] = got
		}
	}
	k.usage.mu.Lock()
	k.usage.readings, k.usage.at, k.usage.running = readings, k.now(), false
	k.usage.mu.Unlock()
}
