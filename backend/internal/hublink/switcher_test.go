package hublink

import (
	"fmt"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// The switcher reads the cached status, so exercise the HTTP reply, strict
// decoder, transactional cache write and non-admin status together.
func TestSwitcherRetainsTheWholeFleet(t *testing.T) {
	e := newEnv(t)
	e.link(accountlink.ScopeObserve)
	const capacity = 1000
	fleet := make([]map[string]any, capacity+1)
	for i := range fleet {
		id := fmt.Sprintf("5b1f9a20-0000-4000-8000-%012d", i)
		if i == 0 {
			id = vectorServerID
		}
		fleet[i] = map[string]any{"serverId": id, "name": fmt.Sprintf("server-%04d", i), "state": "online", "version": "", "self": i == 0, "endpoint": fmt.Sprintf("https://server-%04d.tailed39ba.ts.net:8443", i)}
	}
	e.hub.setReply("fleet", fleet)
	if err := e.svc.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	got, err := e.svc.Status(t.Context(), false)
	if err != nil || len(got.Fleet) != capacity {
		t.Fatalf("cached %d servers, want %d: %v", len(got.Fleet), capacity, err)
	}
	for i, srv := range got.Fleet {
		if srv.ServerID != fleet[i]["serverId"] || srv.Self != (i == 0) || srv.Endpoint != fleet[i]["endpoint"] {
			t.Fatalf("server %d: %+v", i, srv)
		}
	}

	// A constrained heartbeat replaces the previous list and directs the
	// operator to the full list on the linked Hub's own origin.
	e.advance(16 * time.Second)
	e.hub.setReply("fleet", fleet[:523])
	href := e.hub.URL() + "/servers/"
	e.hub.setReply("notices", []map[string]any{{"id": "fleet-directory", "level": "info", "title": "Open the full server list", "body": "The fleet has 1000 servers.", "href": href, "at": vectorNow}})
	if err := e.svc.Sync(t.Context()); err != nil {
		t.Fatal(err)
	}
	got, err = e.svc.Status(t.Context(), false)
	if err != nil || len(got.Fleet) != 523 || len(got.Notices) != 1 || got.Notices[0].Href != href {
		t.Fatalf("partial list: %d entries, notices %+v, err %v", len(got.Fleet), got.Notices, err)
	}
}
