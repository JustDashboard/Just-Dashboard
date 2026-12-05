package backuppeers

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

const transferRecipient = "age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq"

func TestOfferTransferLaysOutTheRecipientAndAFolderOnlyTheSenderWrites(t *testing.T) {
	e := newKeeperEnv(t)
	ctx := t.Context()
	if err := e.k.OfferTransfer(ctx, senderA, transferRecipient); !errors.Is(err, ErrNotKept) {
		t.Fatalf("a sender this keeper keeps nothing for = %v", err)
	}
	if _, err := e.k.Accept(ctx, own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	chroot := filepath.Join(e.k.Root, senderA)
	transfer := filepath.Join(chroot, "transfer")
	// What an earlier move left is removed, a link without what it names.
	outside := filepath.Join(t.TempDir(), "host-file")
	if err := os.WriteFile(outside, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(transfer, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(transfer, "archive-key.age")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(transfer, "archive-key.age.partial"), []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}

	for range 2 {
		if err := e.k.OfferTransfer(ctx, senderA, transferRecipient); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(filepath.Join(chroot, "archive-recipient"))
	if err != nil || string(raw) != transferRecipient+"\n" {
		t.Fatalf("recipient file = %q %v", raw, err)
	}
	st, err := os.Lstat(filepath.Join(chroot, "archive-recipient"))
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0o644 {
		t.Fatalf("recipient file = %v %v", st.Mode(), err)
	}
	if e.owners[filepath.Join(chroot, "archive-recipient")] != [2]int{0, 0} || e.owners[transfer] != [2]int{901, 901} {
		t.Fatalf("owners = %v", e.owners)
	}
	if st, err := os.Stat(transfer); err != nil || st.Mode().Perm() != 0o700 {
		t.Fatalf("transfer = %v %v", st.Mode(), err)
	}
	entries, _ := os.ReadDir(transfer)
	if len(entries) != 0 {
		t.Fatalf("transfer still holds %v", entries)
	}
	if got, _ := os.ReadFile(outside); string(got) != "keep" {
		t.Fatal("removing the link touched what it named")
	}
}

func TestTheSealedKeyIsReadOnlyAsARegularFileWithinItsBound(t *testing.T) {
	e := newKeeperEnv(t)
	ctx := t.Context()
	if _, err := e.k.Accept(ctx, own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	if raw, ok, err := e.k.SealedKey(ctx, senderA, 64); raw != nil || ok || err != nil {
		t.Fatalf("no transfer folder yet = %q %v %v", raw, ok, err)
	}
	if err := e.k.OfferTransfer(ctx, senderA, transferRecipient); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := e.k.SealedKey(ctx, senderA, 64); ok || err != nil {
		t.Fatalf("nothing sealed yet = %v %v", ok, err)
	}
	file := filepath.Join(e.k.Root, senderA, "transfer", "archive-key.age")
	if err := os.WriteFile(file, []byte("sealed"), 0o600); err != nil {
		t.Fatal(err)
	}
	if raw, ok, err := e.k.SealedKey(ctx, senderA, 64); !ok || err != nil || string(raw) != "sealed" {
		t.Fatalf("sealed = %q %v %v", raw, ok, err)
	}
	// Larger than the bound.
	if err := os.WriteFile(file, []byte(strings.Repeat("x", 65)), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.k.SealedKey(ctx, senderA, 64); !errors.Is(err, ErrSealedKeyFile) {
		t.Fatalf("too large = %v", err)
	}
	// A link to a file of this host is not followed.
	_ = os.Remove(file)
	host := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(host, []byte("host"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(host, file); err != nil {
		t.Fatal(err)
	}
	if raw, _, err := e.k.SealedKey(ctx, senderA, 64); !errors.Is(err, ErrSealedKeyFile) || raw != nil {
		t.Fatalf("link = %q %v", raw, err)
	}
	// A pipe is not waited on.
	_ = os.Remove(file)
	if err := syscall.Mkfifo(file, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.k.SealedKey(ctx, senderA, 64); !errors.Is(err, ErrSealedKeyFile) {
		t.Fatalf("pipe = %v", err)
	}
	// A folder in its place.
	_ = os.Remove(file)
	if err := os.MkdirAll(filepath.Join(file, "inside"), 0o700); err != nil {
		t.Fatal(err)
	}
	if _, _, err := e.k.SealedKey(ctx, senderA, 64); !errors.Is(err, ErrSealedKeyFile) {
		t.Fatalf("folder = %v", err)
	}
	// Dropping it descends into nothing the account built: the folder stays,
	// and is still refused; an empty one goes.
	if err := e.k.DropSealedKey(ctx, senderA); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(filepath.Join(file, "inside")); err != nil {
		t.Fatalf("the drop descended into the account's folder: %v", err)
	}
	if _, _, err := e.k.SealedKey(ctx, senderA, 64); !errors.Is(err, ErrSealedKeyFile) {
		t.Fatalf("folder after a drop = %v", err)
	}
	_ = os.Remove(filepath.Join(file, "inside"))
	if err := e.k.DropSealedKey(ctx, senderA); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(file); !os.IsNotExist(err) {
		t.Fatalf("dropped = %v", err)
	}
	if got, _ := os.ReadFile(host); string(got) != "host" {
		t.Fatal("a file of the host was touched")
	}
	// A file with a second name, a hard link the account made, is not read.
	if err := os.WriteFile(file, []byte("sealed"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(file, filepath.Join(filepath.Dir(file), "second-name")); err != nil {
		t.Fatal(err)
	}
	if raw, _, err := e.k.SealedKey(ctx, senderA, 64); !errors.Is(err, ErrSealedKeyFile) || raw != nil {
		t.Fatalf("hard link = %q %v", raw, err)
	}
	// A sender id that is no id reads nothing.
	if raw, ok, err := e.k.SealedKey(ctx, "../etc", 64); raw != nil || ok || err != nil {
		t.Fatalf("bad sender = %q %v %v", raw, ok, err)
	}
}

// A sender removed without its folder: /archive-recipient goes, and
// /transfer goes, or, holding what the account left, becomes root's with no
// access for anyone else, so a later account with the same uid reaches
// nothing in it.
func TestRemoveRetiresTheTransferFolderOfARemovedSender(t *testing.T) {
	e := newKeeperEnv(t)
	ctx := t.Context()
	for _, s := range []string{senderA, senderB} {
		if _, err := e.k.Accept(ctx, own, s, newKey(t)); err != nil {
			t.Fatal(err)
		}
		if err := e.k.OfferTransfer(ctx, s, transferRecipient); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(e.k.Root, s, "transfer", "archive-key.age"), []byte("sealed"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// senderB's account left a tree of its own beside the sealed file.
	left := filepath.Join(e.k.Root, senderB, "transfer", "left", "deep")
	if err := os.MkdirAll(left, 0o700); err != nil {
		t.Fatal(err)
	}
	for _, s := range []string{senderA, senderB} {
		if _, err := e.k.Remove(ctx, s, false); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Lstat(filepath.Join(e.k.Root, s, "archive-recipient")); !os.IsNotExist(err) {
			t.Fatalf("%s: the recipient file stayed: %v", s, err)
		}
		if _, err := os.Lstat(filepath.Join(e.k.Root, s, "transfer", "archive-key.age")); !os.IsNotExist(err) {
			t.Fatalf("%s: the sealed file stayed: %v", s, err)
		}
	}
	if _, err := os.Lstat(filepath.Join(e.k.Root, senderA, "transfer")); !os.IsNotExist(err) {
		t.Fatalf("an empty transfer folder stayed: %v", err)
	}
	transfer := filepath.Join(e.k.Root, senderB, "transfer")
	st, err := os.Lstat(transfer)
	if err != nil || !st.IsDir() || st.Mode().Perm() != 0o700 || e.owners[transfer] != [2]int{0, 0} {
		t.Fatalf("transfer = %v %v, owner %v", st, err, e.owners[transfer])
	}
	if _, err := os.Lstat(left); err != nil {
		t.Fatalf("the account's tree was descended into: %v", err)
	}
}
