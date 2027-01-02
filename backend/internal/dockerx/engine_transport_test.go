package dockerx

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/docker/docker/client"
)

func TestOnlyAChangeForgetsTheListing(t *testing.T) {
	for _, tc := range []struct {
		method, path string
		nothing      bool
	}{
		{"GET", "/v1.47/containers/json", true},
		{"HEAD", "/_ping", true},
		{"POST", "/v1.47/containers/api/exec", true},
		{"POST", "/v1.47/exec/e1/start", true},
		{"POST", "/containers/api/wait", true},
		{"POST", "/v1.47/containers/exec/stop", false},
		{"DELETE", "/v1.47/containers/wait", false},
		{"POST", "/v1.47/containers/create", false},
		{"POST", "/v1.47/containers/prune", false},
		{"POST", "/v1.47/networks/n1/connect", false},
		{"POST", "/v1.47/images/app/tag", false},
		{"PUT", "/v1.47/containers/api/archive", false},
	} {
		if got := changesNothing(&http.Request{Method: tc.method, URL: &url.URL{Path: tc.path}}); got != tc.nothing {
			t.Errorf("%s %s changes nothing: %v, want %v", tc.method, tc.path, got, tc.nothing)
		}
	}
}

// The transport that watches for changes is the SDK's own underneath, on the
// socket the dashboard is really given.
func TestTheWatchedClientSpeaksToASocket(t *testing.T) {
	changes := 0
	cli, err := newEngineClient("unix:///var/run/docker.sock", func() { changes++ }, client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer cli.Close()
	watch, ok := cli.HTTPClient().Transport.(engineTransport)
	if !ok {
		t.Fatalf("the SDK did not keep the client it was given: %T", cli.HTTPClient().Transport)
	}
	watch.changed()
	if changes != 1 || cli.DaemonHost() != "unix:///var/run/docker.sock" {
		t.Fatalf("changes=%d host=%s", changes, cli.DaemonHost())
	}
}

// A daemon that takes a question and says nothing fails the read, and is left
// alone where the answer takes the time it takes.
func TestASilentEngineFailsAPlainReadOnly(t *testing.T) {
	stuck := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-stuck:
		case <-r.Context().Done():
		case <-time.After(300 * time.Millisecond):
			_, _ = w.Write([]byte("{}"))
		}
	}))
	defer server.Close()
	defer close(stuck)
	engine := http.Client{Transport: engineTransport{next: http.DefaultTransport, changed: func() {}, within: 40 * time.Millisecond}}
	for _, tc := range []struct {
		method, path string
		bounded      bool
	}{
		{"GET", "/v1.47/containers/json?all=1", true},
		{"GET", "/v1.47/containers/api/json", true},
		{"GET", "/v1.47/networks", true},
		{"GET", "/v1.47/volumes/data", true},
		{"GET", "/info", true},
		{"GET", "/v1.47/containers/json?size=1", false},
		{"GET", "/v1.47/containers/api/logs", false},
		{"GET", "/v1.47/containers/api/changes", false},
		{"GET", "/v1.47/system/df", false},
		{"GET", "/v1.47/events", false},
		{"POST", "/v1.47/containers/api/stop", false},
	} {
		req, err := http.NewRequestWithContext(t.Context(), tc.method, server.URL+tc.path, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := engine.Do(req)
		if resp != nil {
			_ = resp.Body.Close()
		}
		if got := errors.Is(err, context.DeadlineExceeded); got != tc.bounded || (err != nil) != tc.bounded {
			t.Errorf("%s %s: %v, want it bounded: %v", tc.method, tc.path, err, tc.bounded)
		}
	}
}
