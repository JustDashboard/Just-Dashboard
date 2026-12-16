package accountlink

import (
	"context"
	"testing"
)

type receiptHost struct {
	*fakeHost
	id string
}

func (h *receiptHost) RunHubBackup(_ context.Context, _ string, _ int64, id string) (string, error) {
	h.id = id
	return "started", nil
}

func TestHubBackupReceiptUsesVerifiedCommand(t *testing.T) {
	h := &receiptHost{fakeHost: &fakeHost{}}
	s := &Service{host: h, p: Profile{ActorPrefix: "hub:"}}
	c := Command{Kind: KindBackupRun, ID: "01J0ZZZZZZZZZZZZZZZZZZZZZZ"}
	if _, err := s.execute(t.Context(), c, Args{JobID: 1}, "hub:ops"); err != nil || h.id != c.ID {
		t.Fatalf("id=%q err=%v", h.id, err)
	}
	h.id = ""
	s.p.ActorPrefix = "account:"
	if _, err := s.execute(t.Context(), c, Args{JobID: 1}, "account:op@example.test"); err != nil || h.id != "" {
		t.Fatalf("account id=%q err=%v", h.id, err)
	}
}
