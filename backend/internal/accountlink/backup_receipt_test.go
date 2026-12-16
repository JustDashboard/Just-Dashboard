package accountlink

import (
	"context"
	"testing"
)

type receiptHost struct {
	*fakeHost
	id, server string
}

func (h *receiptHost) RunHubBackup(_ context.Context, _ string, _ int64, server, id string) (string, error) {
	h.id, h.server = id, server
	return "started", nil
}

func TestHubBackupReceiptUsesVerifiedCommand(t *testing.T) {
	h := &receiptHost{fakeHost: &fakeHost{}}
	s := &Service{host: h, p: Profile{ActorPrefix: "hub:"}}
	c := Command{Kind: KindBackupRun, ID: "01J0ZZZZZZZZZZZZZZZZZZZZZZ"}
	if _, err := s.execute(t.Context(), c, Args{JobID: 1}, State{Owner: "ops", ServerID: "old-link"}); err != nil || h.id != c.ID || h.server != "old-link" {
		t.Fatalf("id=%q err=%v", h.id, err)
	}
	h.id = ""
	s.p.ActorPrefix = "account:"
	if _, err := s.execute(t.Context(), c, Args{JobID: 1}, State{Owner: "op@example.test", ServerID: "site-link"}); err != nil || h.id != "" {
		t.Fatalf("account id=%q err=%v", h.id, err)
	}
}
