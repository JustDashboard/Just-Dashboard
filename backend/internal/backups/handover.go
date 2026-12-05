package backups

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"filippo.io/age"
)

// Handing this server's archive key to a keeper (hub-link-protocol.md
// 7.10.6, the hub's backup.key.seal). The key travels over the SFTP link a
// partner job already writes to that keeper, and nowhere else: signed in
// with this server's own key, the keeper's host key pinned when the pair was
// made, its address checked to be on the tailnet when it is dialled. The
// keeper names the key the archive key is sealed to by a file at the top of
// the folder it keeps for this server, which this server's account there can
// read and cannot change; the hub names nothing and carries nothing.

// What the keeper lays out at the top of the sender's chroot (the keeper's
// backuppeers.RecipientFile and SealedKeyFile).
const (
	handOverRecipient = "/archive-recipient"
	handOverDir       = "/transfer"
	handOverKey       = "/transfer/archive-key.age"
	// maxRecipientFile bounds the recipient file: one line of 63 characters.
	maxRecipientFile = 1 << 10
)

var (
	// ErrNoRecipient is a keeper whose folder names no recipient: it was
	// not asked for backup.key.recipient, or its file is not one.
	ErrNoRecipient = errors.New("the keeper's folder holds no /archive-recipient; ask the keeper for backup.key.recipient first")
	// ErrBadRecipient is a recipient file that is not exactly one age
	// X25519 recipient on one line.
	ErrBadRecipient = errors.New("the keeper's /archive-recipient is not one age X25519 recipient")
)

// sftpDial opens the TCP connection an SFTP session runs over; tests point a
// checked tailnet address at a server of their own.
var sftpDial = func(ctx context.Context, address string) (net.Conn, error) {
	dialer := net.Dialer{Timeout: 30 * time.Second}
	return dialer.DialContext(ctx, "tcp", address)
}

// HandOverKey reads the recipient keeper names over the link of this server's
// oldest partner job to it, asks seal for the sealed file (seal decides
// whether that recipient may have it), and writes what seal answers to the
// keeper's /transfer/archive-key.age, replacing what was there only once the
// whole file is written. It answers the recipient. ErrNotFound when no
// partner job writes to keeper.
func (s *Store) HandOverKey(ctx context.Context, keeper string, seal func(recipient string) ([]byte, error)) (string, error) {
	jobs, err := s.PartnerJobs(ctx, keeper)
	if err != nil {
		return "", err
	}
	if len(jobs) == 0 {
		return "", ErrNotFound
	}
	job := jobs[0]
	if err := checkPartner(job); err != nil {
		return "", err
	}
	if err := checkPartnerPin(job); err != nil {
		return "", err
	}
	secrets, err := s.Secrets(ctx, job.ID)
	if err != nil {
		return "", err
	}
	// No pinner: the key pinned at pairing is the only one accepted.
	session, err := dialSFTP(ctx, job, secrets, nil)
	if err != nil {
		return "", err
	}
	defer session.Close()
	recipient, err := readRecipient(session)
	if err != nil {
		return "", err
	}
	sealed, err := seal(recipient)
	if err != nil {
		return "", err
	}
	if err := writeSealed(session, sealed); err != nil {
		return "", err
	}
	return recipient, nil
}

func readRecipient(session *sftpSession) (string, error) {
	info, err := session.Lstat(handOverRecipient)
	if errors.Is(err, os.ErrNotExist) {
		return "", ErrNoRecipient
	}
	if err != nil {
		return "", fmt.Errorf("the keeper's %s could not be read: %w", handOverRecipient, err)
	}
	if !info.Mode().IsRegular() || info.Size() > maxRecipientFile {
		return "", ErrBadRecipient
	}
	f, err := session.Open(handOverRecipient)
	if err != nil {
		return "", fmt.Errorf("the keeper's %s could not be read: %w", handOverRecipient, err)
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, maxRecipientFile+1))
	if err != nil {
		return "", fmt.Errorf("the keeper's %s could not be read: %w", handOverRecipient, err)
	}
	if len(raw) > maxRecipientFile {
		return "", ErrBadRecipient
	}
	text := strings.TrimSuffix(string(raw), "\n")
	if strings.ContainsAny(text, "\r\n") {
		return "", ErrBadRecipient
	}
	r, err := age.ParseX25519Recipient(text)
	if err != nil || r.String() != text {
		return "", ErrBadRecipient
	}
	return text, nil
}

// writeSealed puts the file under a temporary name and renames it into
// place, so the keeper never reads half of one.
func writeSealed(session *sftpSession, sealed []byte) error {
	if info, err := session.Lstat(handOverDir); err != nil || !info.IsDir() {
		return fmt.Errorf("the keeper made no %s folder for this server; ask the keeper for backup.key.recipient first", handOverDir)
	}
	partial := handOverKey + ".partial"
	f, err := session.OpenFile(partial, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return fmt.Errorf("cannot write %s on the keeper: %w", handOverKey, err)
	}
	if _, err := f.Write(sealed); err != nil {
		_ = f.Close()
		_ = session.Remove(partial)
		return fmt.Errorf("cannot write %s on the keeper: %w", handOverKey, err)
	}
	if err := f.Close(); err != nil {
		_ = session.Remove(partial)
		return fmt.Errorf("cannot write %s on the keeper: %w", handOverKey, err)
	}
	if err := session.PosixRename(partial, handOverKey); err != nil {
		// Without posix-rename a rename does not replace.
		_ = session.Remove(handOverKey)
		if err := session.Rename(partial, handOverKey); err != nil {
			_ = session.Remove(partial)
			return fmt.Errorf("could not move %s into place on the keeper: %w", handOverKey, err)
		}
	}
	return nil
}
