package forgex

import (
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

type rotationFixtureTransport struct{}

func (rotationFixtureTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"login":"fixture","default_branch":"main"}`))}, nil
}

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx, path := t.Context(), t.TempDir()
	f := rotationtest.New(t)
	s := New(f.Store, f.Sealer)
	s.http.Transport = rotationFixtureTransport{}
	if _, err := s.Configure(ctx, path, Setup{Kind: "gitea", URL: "https://git.example.test", Project: "test/repo", Token: "fixture"}); err != nil {
		t.Fatal(err)
	}
	f.Rotate(t)
	got, err := New(f.Store, f.Sealer).load(ctx, path)
	if err != nil || got == nil || got.Token != "fixture" {
		t.Fatal("forge credential lost")
	}
}
