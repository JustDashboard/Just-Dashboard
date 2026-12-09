package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// A deployment's pages draw an exit by the level the server sends, where the
// container and stack pages settle asked-for exits in the browser
// (settleAskedExits). The feed settles them by the same rule, so a restart's
// 143 is a stop on both and a reload that crashed is a crash on both.

func deployedEvent(at time.Time, action, id string, environmentID int64, extra ...string) map[string]any {
	attrs := map[string]string{
		"name": "shop-api-1", "image": "example/api:3",
		"io.just-dashboard.managed":        "true",
		"io.just-dashboard.environment-id": strconv.FormatInt(environmentID, 10),
		"io.just-dashboard.release-id":     "21",
	}
	for i := 0; i+1 < len(extra); i += 2 {
		attrs[extra[i]] = extra[i+1]
	}
	return engineEvent(at, "container", action, id, attrs)
}

func exitLevelsOf(events []dockerx.Event) []string {
	out := []string{}
	for _, ev := range events {
		if ev.Action == "die" {
			out = append(out, ev.ExitCode+" "+ev.Level)
		}
	}
	slices.Sort(out)
	return out
}

func TestDeploymentFeedSettlesAnExitItsStopAskedFor(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "lifecycle-asked", auth.RoleAdmin)}
	projectID, environmentID := seedDeployment(t, s, "asked-project")
	base := time.Now().Add(-10 * time.Minute)
	at := func(ms int) time.Time { return base.Add(time.Duration(ms) * time.Millisecond) }
	more := serveFakeEventEngine(t, s,
		// docker restart, Docker 29's order: kill, stop, die, start.
		deployedEvent(at(0), "kill", eventsWebID, environmentID, "signal", "15"),
		deployedEvent(at(680), "stop", eventsWebID, environmentID),
		deployedEvent(at(687), "die", eventsWebID, environmentID, "exitCode", "143"),
		deployedEvent(at(1128), "start", eventsWebID, environmentID),
		// A reload's HUP and the crash four seconds on.
		deployedEvent(at(60000), "kill", eventsWebID, environmentID, "signal", "1"),
		deployedEvent(at(64400), "die", eventsWebID, environmentID, "exitCode", "1"),
		deployedEvent(at(64500), "start", eventsWebID, environmentID),
		// An image's own stop signal, the stop written just after the exit.
		deployedEvent(at(120000), "kill", eventsWebID, environmentID, "signal", "28"),
		deployedEvent(at(121300), "die", eventsWebID, environmentID, "exitCode", "130"),
		deployedEvent(at(121320), "stop", eventsWebID, environmentID),
	)

	feed := readLifecycle(t, c, projectID, "")
	if got, want := exitLevelsOf(feed.Events), []string{"1 error", "130 notice", "143 notice"}; !slices.Equal(got, want) {
		t.Fatalf("exits %v, want %v", got, want)
	}

	// Followed rather than polled: an exit a kill just before it asked for is
	// settled as it passes; a reload's crash is not.
	live := httptest.NewServer(s.Routes())
	t.Cleanup(live.Close)
	conn := dial(t, live, c.cookie, fmt.Sprintf("/api/v1/deploy/%d/lifecycle/stream", projectID))
	defer conn.Close()
	streamed := func(want int) []dockerx.Event {
		t.Helper()
		got := []dockerx.Event{}
		_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
		for len(got) < want {
			_, raw, err := conn.ReadMessage()
			if err != nil {
				t.Fatalf("the socket closed after %d of %d events: %v", len(got), want, err)
			}
			var envelope struct {
				Type string          `json:"type"`
				Data []dockerx.Event `json:"data"`
			}
			if json.Unmarshal(raw, &envelope) == nil && envelope.Type == "events" {
				got = append(got, envelope.Data...)
			}
		}
		return got
	}
	if past := streamed(10); len(exitLevelsOf(past)) != 3 {
		t.Fatalf("the socket opens with the settled past: %+v", past)
	}
	now := time.Now()
	more <- deployedEvent(now, "kill", eventsDBID, environmentID, "signal", "SIGTERM")
	more <- deployedEvent(now.Add(time.Second), "die", eventsDBID, environmentID, "exitCode", "143")
	more <- deployedEvent(now.Add(1500*time.Millisecond), "start", eventsDBID, environmentID)
	more <- deployedEvent(now.Add(2*time.Second), "kill", eventsDBID, environmentID, "signal", "SIGHUP")
	more <- deployedEvent(now.Add(3*time.Second), "die", eventsDBID, environmentID, "exitCode", "1")
	if got, want := exitLevelsOf(streamed(5)), []string{"1 error", "143 notice"}; !slices.Equal(got, want) {
		t.Fatalf("streamed exits %v, want %v", got, want)
	}
}

// The store judged an exit with its kill or its stop in hand. A list that no
// longer holds either — a search for "exited", a window that starts after
// the kill — still draws it as the stop it was.
func TestDeploymentFeedKeepsTheStoresWordOnAnAskedExit(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "lifecycle-kept", auth.RoleAdmin)}
	projectID, environmentID := seedDeployment(t, s, "kept-project")
	base := time.Now().UTC().Add(-time.Hour)
	keep := func(at time.Time, action, exit, signal string) {
		t.Helper()
		ev := dockerx.Event{Time: at, Type: "container", Action: action, Name: "kept-r3", ID: "c0ffee", ExitCode: exit, Signal: signal,
			Owner: map[string]string{"managed": "true", "environment-id": strconv.FormatInt(environmentID, 10), "release-id": "21"}}
		if action == "die" {
			ev.Level, ev.Message = "error", "kept-r3 exited with status "+exit
		} else {
			ev.Level, ev.Message = "notice", "kept-r3 "+action
		}
		if _, err := s.modules.deployEvents.Record(t.Context(), ev); err != nil {
			t.Fatal(err)
		}
	}
	keep(base, "kill", "", "15")
	keep(base.Add(time.Second), "die", "143", "")
	keep(base.Add(10*time.Minute), "kill", "", "1")
	keep(base.Add(10*time.Minute+4*time.Second), "die", "1", "")

	feed := readLifecycle(t, c, projectID, "search=exited")
	if got, want := exitLevelsOf(feed.Events), []string{"1 error", "143 notice"}; !slices.Equal(got, want) {
		t.Fatalf("searched exits %v, want %v", got, want)
	}
	since := readLifecycle(t, c, projectID, "since="+base.Add(500*time.Millisecond).Format(time.RFC3339Nano))
	if got, want := exitLevelsOf(since.Events), []string{"1 error", "143 notice"}; !slices.Equal(got, want) {
		t.Fatalf("exits since after the kill %v, want %v", got, want)
	}
}

// A stop pressed just before the page opened: its kill is in the past the
// socket opens with, and its exit arrives on the socket. The settler has
// heard that past, so the exit is the stop it was on the socket as on the
// poll, rather than a crash until the next poll replaces it.
func TestDeploymentStreamSettlesAnExitWhoseKillCameBeforeItOpened(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "lifecycle-opened", auth.RoleAdmin)}
	projectID, environmentID := seedDeployment(t, s, "opened-project")
	killed := time.Now().Add(-2 * time.Second)
	more := serveFakeEventEngine(t, s,
		deployedEvent(killed.Add(-time.Minute), "start", eventsWebID, environmentID),
		deployedEvent(killed, "kill", eventsWebID, environmentID, "signal", "15"),
	)
	live := httptest.NewServer(s.Routes())
	t.Cleanup(live.Close)
	conn := dial(t, live, c.cookie, fmt.Sprintf("/api/v1/deploy/%d/lifecycle/stream", projectID))
	defer conn.Close()
	got := []dockerx.Event{}
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	for sent := false; len(exitLevelsOf(got)) == 0; {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("the socket closed after %+v: %v", got, err)
		}
		var envelope struct {
			Type string          `json:"type"`
			Data []dockerx.Event `json:"data"`
		}
		if json.Unmarshal(raw, &envelope) != nil || envelope.Type != "events" {
			continue
		}
		got = append(got, envelope.Data...)
		if !sent && len(got) >= 2 {
			// The past is in; the exit the kill asked for comes live.
			sent = true
			more <- deployedEvent(killed.Add(1500*time.Millisecond), "die", eventsWebID, environmentID, "exitCode", "143")
		}
	}
	if levels := exitLevelsOf(got); !slices.Equal(levels, []string{"143 notice"}) {
		t.Fatalf("the streamed exit %v, want the stop it was", levels)
	}
}

// The feed settles an exit by every event's real owner and only then
// withholds, below system.admin, the labels each event carries
// (withholdEvents): a reader is told a restart's 143 was a stop, and is not
// told the token a label under the dashboard's own namespace holds, on the
// feed and on its socket alike. An administrator reads the label whole.
func TestDeploymentFeedWithholdsItsLabelsOnceSettled(t *testing.T) {
	s := testServer(t)
	admin := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "lifecycle-owner-admin", auth.RoleAdmin)}
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "lifecycle-owner-reader", auth.RoleReadOnly)}
	projectID, environmentID := seedDeployment(t, s, "owner-project")
	const secret = "s3cret-lifecycle"
	labelled := func(at time.Time, action, id string, extra ...string) map[string]any {
		return deployedEvent(at, action, id, environmentID,
			append([]string{"io.just-dashboard.webhook.token", secret}, extra...)...)
	}
	base := time.Now().Add(-10 * time.Minute)
	at := func(ms int) time.Time { return base.Add(time.Duration(ms) * time.Millisecond) }
	more := serveFakeEventEngine(t, s,
		labelled(at(0), "kill", eventsWebID, "signal", "15"),
		labelled(at(680), "stop", eventsWebID),
		labelled(at(687), "die", eventsWebID, "exitCode", "143"),
		labelled(at(1128), "start", eventsWebID),
	)
	owner := strconv.FormatInt(environmentID, 10)
	withheld := func(t *testing.T, events []dockerx.Event) {
		t.Helper()
		for _, ev := range events {
			if ev.Owner["webhook.token"] != dockerx.RedactedEnvValue || ev.Owner["environment-id"] != owner {
				t.Fatalf("a reader's event %s %s carries owner %v", ev.Action, ev.Name, ev.Owner)
			}
		}
	}

	if body := admin.do(http.MethodGet, fmt.Sprintf("/api/v1/deploy/%d/lifecycle", projectID), "", nil).Body.String(); !strings.Contains(body, secret) {
		t.Fatalf("an administrator lost the label: %s", body)
	}
	feed := readLifecycle(t, reader, projectID, "")
	if got, want := exitLevelsOf(feed.Events), []string{"143 notice"}; !slices.Equal(got, want) || len(feed.Events) != 4 {
		t.Fatalf("a reader's exits %v of %d events, want %v of 4", got, len(feed.Events), want)
	}
	withheld(t, feed.Events)

	live := httptest.NewServer(s.Routes())
	t.Cleanup(live.Close)
	conn := dial(t, live, reader.cookie, fmt.Sprintf("/api/v1/deploy/%d/lifecycle/stream", projectID))
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(10 * time.Second))
	var got []dockerx.Event
	for len(got) < 6 {
		_, raw, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("the socket closed after %d of 6 events: %v", len(got), err)
		}
		if strings.Contains(string(raw), secret) {
			t.Fatalf("a reader's socket carried the label: %s", raw)
		}
		var envelope struct {
			Type string          `json:"type"`
			Data []dockerx.Event `json:"data"`
		}
		if json.Unmarshal(raw, &envelope) == nil && envelope.Type == "events" {
			got = append(got, envelope.Data...)
		}
		if len(got) == 4 {
			// Settled as it passes, by the kill just before it.
			now := time.Now()
			more <- labelled(now, "kill", eventsDBID, "signal", "SIGTERM")
			more <- labelled(now.Add(time.Second), "die", eventsDBID, "exitCode", "143")
		}
	}
	if levels, want := exitLevelsOf(got), []string{"143 notice", "143 notice"}; !slices.Equal(levels, want) {
		t.Fatalf("streamed exits %v, want %v", levels, want)
	}
	withheld(t, got)
}
