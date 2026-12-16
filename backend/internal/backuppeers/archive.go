package backuppeers

import (
	"context"
	"os"
	"time"
)

// ArchivePair is an active association. Folder alone also answers an
// orphaned folder after disconnection and must not authorize a receipt.
type ArchivePair struct {
	Sender, Folder, PublicKey string
	Updated                   time.Time
}

func (k *Keeper) ArchivePair(ctx context.Context, sender string) (ArchivePair, error) {
	if !SenderIDRule.MatchString(sender) {
		return ArchivePair{}, ErrNotKept
	}
	recs, err := k.load(ctx)
	if err != nil {
		return ArchivePair{}, err
	}
	i, ok := find(recs, sender)
	if !ok || recs[i].Key == "" {
		return ArchivePair{}, ErrNotKept
	}
	for _, dir := range []string{k.chroot(sender), k.folder(sender)} {
		st, err := os.Lstat(dir)
		if err != nil || !st.IsDir() {
			return ArchivePair{}, ErrNotKept
		}
	}
	return ArchivePair{Sender: sender, Folder: k.folder(sender), PublicKey: recs[i].Key, Updated: recs[i].Updated}, nil
}

// AcknowledgeArchive rechecks the pairing under the same lock as Accept and
// Remove. Only root can replace this file. The durable receipt already exists
// by now, so the keeper can repeat a lost acknowledgement after a restart.
func (k *Keeper) AcknowledgeArchive(ctx context.Context, pair ArchivePair, binding string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	current, err := k.ArchivePair(ctx, pair.Sender)
	if err != nil || current != pair {
		return ErrNotKept
	}
	return writeRootFile(k.inChroot(pair.Sender, "/archive-received"), binding, k.chown)
}
