package backuppeers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
)

// Moving an app with its data (hub-link-protocol.md 7.10.6, 7.10.7). The
// sender hands its archive key to this keeper over the SFTP link it already
// backs up over, never through the hub. The keeper lays out two more names at
// the top of the sender's chroot, beside /backups:
//
//   - /archive-recipient, the public key the sender seals to: root's and
//     readable by all, so the sender's account reads it and cannot change it
//     (the chroot's top is root's, so it cannot replace it either);
//   - /transfer, a folder only that account can write, where the sender puts
//     /transfer/archive-key.age.
//
// The account owns what is in /transfer and can put anything there: a link
// to a file of this host, a pipe, a file far too large. The sealed file is
// read the way an archive in /backups is: without following a link, only a
// regular file, no further than a bound.

// The names, as the sender's SFTP session sees them from the chroot's top.
const (
	RecipientFile = "/archive-recipient"
	TransferDir   = "/transfer"
	SealedKeyFile = "/transfer/archive-key.age"
)

var (
	// ErrNotKept is a sender this keeper keeps no backups for.
	ErrNotKept = errors.New("this server keeps no backups for that sender")
	// ErrSealedKeyFile is a sealed key that is not a regular file within
	// its bound: a link, a pipe, a folder or something too large.
	ErrSealedKeyFile = errors.New("the sealed archive key in the sender's folder is not a regular file of the size one key takes")
)

func (k *Keeper) inChroot(sender, name string) string {
	return filepath.Join(k.chroot(sender), filepath.FromSlash(name))
}

// OfferTransfer writes recipient to sender's /archive-recipient, makes
// /transfer for sender's account, and removes a sealed key an earlier move
// left there. Done again, it leaves the same.
func (k *Keeper) OfferTransfer(ctx context.Context, sender, recipient string) error {
	if !SenderIDRule.MatchString(sender) {
		return ErrNotKept
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	recs, err := k.load(ctx)
	if err != nil {
		return err
	}
	i, ok := find(recs, sender)
	if !ok {
		return ErrNotKept
	}
	acct, found, err := k.Accounts.Lookup(recs[i].User)
	if err != nil {
		return err
	}
	if !found {
		return fmt.Errorf("%w: its account %s is gone", ErrNotKept, recs[i].User)
	}
	chroot := k.chroot(sender)
	st, err := os.Lstat(chroot)
	if err != nil || !st.IsDir() {
		return fmt.Errorf("%w: its folder is not a directory", ErrNotKept)
	}
	if err := writeRootFile(k.inChroot(sender, RecipientFile), recipient+"\n", k.chown); err != nil {
		return err
	}
	dir := k.inChroot(sender, TransferDir)
	if err := k.ensureDir(dir, 0o700, acct.UID, acct.GID); err != nil {
		return err
	}
	return k.dropSealed(sender)
}

// SealedKey reads sender's /transfer/archive-key.age, at most limit bytes,
// once: opened without following a link and without waiting on a pipe, and
// read only when it is a regular file no larger than limit. ok is false when
// there is none.
func (k *Keeper) SealedKey(_ context.Context, sender string, limit int64) (raw []byte, ok bool, err error) {
	if !SenderIDRule.MatchString(sender) {
		return nil, false, nil
	}
	// The chroot's top is root's, so the account cannot put a link where
	// /transfer is; it is checked all the same.
	if st, err := os.Lstat(k.inChroot(sender, TransferDir)); err != nil {
		if os.IsNotExist(err) {
			return nil, false, nil
		}
		return nil, false, err
	} else if !st.IsDir() {
		return nil, false, ErrSealedKeyFile
	}
	fd, err := syscall.Open(k.inChroot(sender, SealedKeyFile), syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if errors.Is(err, syscall.ENOENT) {
		return nil, false, nil
	}
	if errors.Is(err, syscall.ELOOP) {
		return nil, false, ErrSealedKeyFile
	}
	if err != nil {
		return nil, false, err
	}
	f := os.NewFile(uintptr(fd), SealedKeyFile)
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, false, err
	}
	if !st.Mode().IsRegular() || st.Size() > limit {
		return nil, false, ErrSealedKeyFile
	}
	raw, err = io.ReadAll(io.LimitReader(f, st.Size()))
	if err != nil {
		return nil, false, err
	}
	return raw, true, nil
}

// DropSealedKey removes sender's /transfer/archive-key.age, whatever it is,
// following no link: once the key is imported, or when a new move begins.
func (k *Keeper) DropSealedKey(_ context.Context, sender string) error {
	if !SenderIDRule.MatchString(sender) {
		return nil
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.dropSealed(sender)
}

func (k *Keeper) dropSealed(sender string) error {
	dir := k.inChroot(sender, TransferDir)
	if st, err := os.Lstat(dir); err != nil || !st.IsDir() {
		return nil
	}
	for _, name := range []string{SealedKeyFile, SealedKeyFile + ".partial"} {
		// RemoveAll removes a link and not what it points to, and a folder
		// the account made in its place with all it holds.
		if err := os.RemoveAll(k.inChroot(sender, name)); err != nil {
			return err
		}
	}
	return nil
}
