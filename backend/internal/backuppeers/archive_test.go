package backuppeers

import (
	"os"
	"testing"
)

func TestMoveArchiveAckRequiresTheActivePair(t *testing.T) {
	e := newKeeperEnv(t)
	ctx := t.Context()
	if _, err := e.k.Accept(ctx, own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	p, err := e.k.ArchivePair(ctx, senderA)
	if err != nil {
		t.Fatal(err)
	}
	if err = e.k.AcknowledgeArchive(ctx, p, "binding"); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(e.k.inChroot(senderA, "/archive-received"))
	if err != nil || string(raw) != "binding" {
		t.Fatal("missing acknowledgement", err)
	}
	if _, err = e.k.Accept(ctx, own, senderA, newKey(t)); err != nil {
		t.Fatal(err)
	}
	if err = e.k.AcknowledgeArchive(ctx, p, "rotated"); err == nil {
		t.Fatal("old key acknowledged")
	}
	if _, err = e.k.Remove(ctx, senderA, false); err != nil {
		t.Fatal(err)
	}
	if _, err = e.k.ArchivePair(ctx, senderA); err == nil {
		t.Fatal("orphaned folder is a pairing")
	}
}
