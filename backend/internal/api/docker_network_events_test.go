package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/gorilla/websocket"
)

const (
	eventsShopNet  = "dddddddddddd4444dddddddddddd4444dddddddddddd4444dddddddddddd4444"
	eventsProxyNet = "eeeeeeeeeeee5555eeeeeeeeeeee5555eeeeeeeeeeee5555eeeeeeeeeeee5555"
)

// networkEngineEvent is a network's event as the Engine writes it: its name
// and driver, and for a connect or a disconnect the container's id only.
func networkEngineEvent(at time.Time, action, id, name, container string) map[string]any {
	attrs := map[string]string{"name": name, "type": "bridge"}
	if container != "" {
		attrs["container"] = container
	}
	return engineEvent(at, "network", action, id, attrs)
}

func networkEventHistory(base time.Time) []map[string]any {
	at := func(s int) time.Time { return base.Add(time.Duration(s) * time.Second) }
	return []map[string]any{
		networkEngineEvent(at(0), "create", eventsShopNet, "shop_default", ""),
		networkEngineEvent(at(1), "connect", eventsShopNet, "shop_default", eventsWebID),
		shopContainerEvent(at(2), "start", eventsWebID, "shop-web-1",
			"io.just-dashboard.webhook.token", "s3cret-owner"),
		networkEngineEvent(at(3), "connect", eventsProxyNet, "proxy", eventsWebID),
		networkEngineEvent(at(4), "connect", eventsShopNet, "shop_default", eventsDBID),
	}
}

// serveNetworkEvents starts the recorder on the history and waits until the
// joins, which the host feed does not show, are in too.
func serveNetworkEvents(t *testing.T, s *Server, past []map[string]any) chan<- map[string]any {
	t.Helper()
	// Written after the stream opens: the helper waits for the host feed to
	// hold all of its past, and the joins are not the host feed's.
	more := serveFakeEventEngine(t, s)
	for _, ev := range past {
		more <- ev
	}
	deadline := time.Now().Add(10 * time.Second)
	held := func() int {
		events := s.modules.dockerEvents
		return len(events.Find(50, dockerx.EventFilter{Kinds: []string{"network"}})) +
			len(events.Find(50, dockerx.EventFilter{Kinds: []string{"container"}}))
	}
	for held() < len(past) {
		if time.Now().After(deadline) {
			t.Fatal("the recorder never read the joins")
		}
		time.Sleep(10 * time.Millisecond)
	}
	return more
}

// A network's page reads its own events — made, who joined, who left — by
// id, by twelve characters of it or by name, for an administrator and for a
// reader alike; the host feed keeps its old answer, and a parameter that
// could not name a network is refused.
func TestDockerEventsNarrowToANetwork(t *testing.T) {
	s := testServer(t)
	serveNetworkEvents(t, s, networkEventHistory(time.Now().Add(-time.Minute)))
	admin := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "reader", auth.RoleReadOnly)}

	want := []string{"shop_default connect", "shop_default connect", "shop_default create"}
	for _, c := range []*client{admin, reader} {
		for _, ref := range []string{eventsShopNet, eventsShopNet[:12], "shop_default"} {
			rec := c.do(http.MethodGet, "/api/v1/docker/events?network="+ref, "", nil)
			if rec.Code != http.StatusOK {
				t.Fatalf("network=%s: %d %s", ref, rec.Code, rec.Body)
			}
			if got := eventNames(t, rec.Body.Bytes()); !slices.Equal(got, want) {
				t.Errorf("network=%s = %v, want %v", ref, got, want)
			}
		}
	}
	// The joins say who moved, by id.
	var feed struct {
		Events []dockerx.Event `json:"events"`
		Since  *time.Time      `json:"since"`
	}
	rec := admin.do(http.MethodGet, "/api/v1/docker/events?network=shop_default", "", nil)
	if err := json.Unmarshal(rec.Body.Bytes(), &feed); err != nil {
		t.Fatal(err)
	}
	if feed.Events[0].Container != eventsDBID || feed.Events[1].Container != eventsWebID || feed.Since == nil {
		t.Errorf("the joins = %+v, since %v", feed.Events, feed.Since)
	}
	// The host feed, unasked about networks, shows no joins.
	if got := eventNames(t, admin.do(http.MethodGet, "/api/v1/docker/events", "", nil).Body.Bytes()); !slices.Equal(got, []string{"shop-web-1 start", "shop_default create"}) {
		t.Errorf("the host feed = %v", got)
	}
	// Below an administrator the withhold still applies to what else is read.
	if body := reader.do(http.MethodGet, "/api/v1/docker/events", "", nil).Body.String(); strings.Contains(body, "s3cret-owner") {
		t.Errorf("a reader was handed a label: %s", body)
	}

	for _, query := range []string{"network=../etc", "network=" + url.QueryEscape("a b"), "network=" + url.QueryEscape("-x")} {
		if rec := admin.do(http.MethodGet, "/api/v1/docker/events?"+query, "", nil); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", query, rec.Code)
		}
	}
}

// The stream answers the same question: the network's past, then a join as
// it happens, and not a join to another network a moment before.
func TestDockerEventStreamFollowsOneNetwork(t *testing.T) {
	s := testServer(t)
	more := serveNetworkEvents(t, s, networkEventHistory(time.Now().Add(-time.Minute)))
	cookie := signInAs(t, s, "reader", auth.RoleReadOnly)
	srv := httptest.NewServer(s.Routes())
	defer srv.Close()
	base := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/v1/docker/events/stream?"

	if _, resp, err := websocket.DefaultDialer.Dial(base+"network=..", http.Header{"Cookie": {cookie}}); err == nil || resp == nil || resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("a bad network was not refused before the upgrade: %v %v", resp, err)
	}
	conn, resp, err := websocket.DefaultDialer.Dial(base+"network="+eventsShopNet[:12], http.Header{"Cookie": {cookie}})
	if err != nil {
		status := 0
		if resp != nil {
			status = resp.StatusCode
		}
		t.Fatalf("could not open the stream (%d): %v", status, err)
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	read := func() []string {
		kind, data := readFrame(t, conn)
		if kind != "events" {
			t.Fatalf("frame %s %s", kind, data)
		}
		var batch []dockerx.Event
		if err := json.Unmarshal(data, &batch); err != nil {
			t.Fatal(err)
		}
		out := []string{}
		for _, ev := range batch {
			out = append(out, ev.Name+" "+ev.Action)
		}
		return out
	}
	if got := read(); !slices.Equal(got, []string{"shop_default connect", "shop_default connect", "shop_default create"}) {
		t.Fatalf("the buffered past = %v", got)
	}
	now := time.Now()
	more <- networkEngineEvent(now, "connect", eventsProxyNet, "proxy", eventsDBID)
	more <- shopContainerEvent(now.Add(time.Second), "die", eventsWebID, "shop-web-1", "exitCode", "1")
	more <- networkEngineEvent(now.Add(2*time.Second), "disconnect", eventsShopNet, "shop_default", eventsWebID)
	if got := read(); !slices.Equal(got, []string{"shop_default disconnect"}) {
		t.Fatalf("the first live frame = %v, want only the network's leave", got)
	}
}

// "This dashboard" is said for a join pressed here, and only for that join:
// not the database compose put on the same network in the same minute, nor
// the network's creation, which another entry explains.
func TestANetworkJoinIsTracedToTheAttachPressedForIt(t *testing.T) {
	s := testServer(t)
	now := time.Now().UTC()
	attach := func(action, target, detail string, at time.Time) {
		s.Audit.Record(t.Context(), audit.Entry{
			TS: at, Action: action, Target: target, Username: "operator", Success: true, Detail: detail,
		})
	}
	attach("docker.network.create", "shop_default", `{"driver":"bridge"}`, now.Add(-20*time.Second))
	attach("docker.network.connect", "shop_default", `{"id":"`+eventsShopNet+`","container":"shop-web-1","containerId":"`+eventsWebID+`"}`, now.Add(-10*time.Second))
	attach("docker.network.disconnect", "proxy", `{"containerId":"`+eventsWebID[:12]+`"}`, now.Add(-5*time.Second))
	attach("docker.network.prune", "", `{"deleted":["old_default"]}`, now.Add(-time.Second))

	ev := func(action, id, name, container string, at time.Time) dockerx.Event {
		return dockerx.Event{Type: "network", Action: action, ID: id, Name: name, Container: container, Time: at, Source: "docker"}
	}
	events := []dockerx.Event{
		ev("destroy", "ffff", "old_default", "", now),
		ev("disconnect", eventsProxyNet, "proxy", eventsWebID, now.Add(-4*time.Second)),
		ev("connect", eventsShopNet, "shop_default", eventsDBID, now.Add(-8*time.Second)),
		ev("connect", eventsShopNet, "shop_default", eventsWebID, now.Add(-9*time.Second)),
		ev("create", eventsShopNet, "shop_default", "", now.Add(-19*time.Second)),
		ev("destroy", eventsProxyNet, "proxy", "", now.Add(-3*time.Second)),
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	s.correlateEvents(r, events)
	wants := []string{"docker.network.prune", "docker.network.disconnect", "", "docker.network.connect", "docker.network.create", ""}
	for i, want := range wants {
		got := ""
		if events[i].Trigger != nil {
			got = events[i].Trigger.Action
		}
		if got != want {
			t.Errorf("%s %s (%s) traced to %q, want %q", events[i].Name, events[i].Action, events[i].Container, got, want)
		}
	}
	if events[3].Source != "dashboard" || events[2].Source != "docker" {
		t.Errorf("sources = %q, %q", events[3].Source, events[2].Source)
	}
}

// The matcher reads only its own two fields from an entry's detail, and a
// detail that is not JSON matches nothing rather than everything.
func TestNetworkAuditDetailIsReadSafely(t *testing.T) {
	ev := &dockerx.Event{Type: "network", Action: "connect", Name: "proxy", Container: eventsWebID}
	for _, detail := range []string{"", "not json", `{"containerId":""}`, `{"containerId":"aaaa"}`, `[1,2]`} {
		entry := &audit.Entry{Action: "docker.network.connect", Target: "proxy", Detail: detail}
		if auditNames(entry, ev) {
			t.Errorf("detail %q matched", detail)
		}
	}
	// A container's own start never explains a network's event of the same name.
	if auditNames(&audit.Entry{Action: "docker.container.start", Target: "proxy"}, ev) {
		t.Error("a container's start explained a join")
	}
}
