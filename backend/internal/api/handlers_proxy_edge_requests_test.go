package api

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
)

// Every site's requests are one window: the readings over all of them, the
// newest rows of all of them each saying whose it is, and every site listed
// with whether it keeps a record — a site that keeps none is a line with its
// reason, not a failed answer.
func TestEdgeRequestsReadEverySiteAsOne(t *testing.T) {
	s := testServer(t)
	nginx := t.TempDir()
	s.Cfg.NginxDir = nginx
	s.initModules()
	root := s.Cfg.LogRoots[0]
	if err := os.MkdirAll(filepath.Join(nginx, "sites-available"), 0o755); err != nil {
		t.Fatal(err)
	}
	site := func(name, directives string) {
		t.Helper()
		content := fmt.Sprintf("server {\n    listen 80;\n    server_name %s.example.com;\n%s\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n", name, directives)
		if err := os.WriteFile(filepath.Join(nginx, "sites-available", name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	shopLog, blogLog := filepath.Join(root, "shop.access.log"), filepath.Join(root, "blog.access.log")
	site("shop", "    access_log "+shopLog+";")
	site("blog", "    access_log "+blogLog+";")
	site("quiet", "    access_log off;")
	// Two sites writing one file are one record, read once: for the first
	// in the listing, which is in order of name.
	site("shop-mirror", "    access_log "+shopLog+";")

	now := time.Now().UTC()
	line := func(ago time.Duration, request string, status int) string {
		return fmt.Sprintf(`203.0.113.9 - - [%s] "%s HTTP/1.1" %d 100 "-" "Mozilla/5.0"`,
			now.Add(-ago).Format("02/Jan/2006:15:04:05 -0700"), request, status)
	}
	writeLog(t, shopLog, line(5*time.Minute, "GET /cart", 200), line(time.Minute, "POST /pay", 502))
	writeLog(t, blogLog, line(3*time.Minute, "GET /post", 200), line(2*time.Minute, "GET /missing", 404))

	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "edge-reader", auth.RoleReadOnly)}
	type answer struct {
		deploy.RequestWindow
		Sites []edgeRequestSite `json:"sites"`
	}
	got := decode[answer](t, reader.do("GET", "/api/v1/proxy/requests?limit=3", "", nil))
	if got.Status != "available" || got.Driver != "nginx" || got.Latency {
		t.Fatalf("status %q driver %q latency %v: %s", got.Status, got.Driver, got.Latency, got.Reason)
	}
	if got.Summary.Total != 4 || got.Summary.Classes["5xx"] != 1 || got.Summary.Classes["4xx"] != 1 {
		t.Fatalf("total %d classes %v", got.Summary.Total, got.Summary.Classes)
	}
	rows := []string{}
	for _, e := range got.Entries {
		rows = append(rows, e.Site+" "+e.Path)
	}
	if !reflect.DeepEqual(rows, []string{"shop /pay", "blog /missing", "blog /post"}) {
		t.Fatalf("rows %v", rows)
	}
	if got.Coverage.Cursor != 0 || !got.Coverage.Exists {
		t.Fatalf("coverage %+v", got.Coverage)
	}

	sites := map[string]edgeRequestSite{}
	for _, s := range got.Sites {
		sites[s.Site] = s
	}
	if len(sites) != 4 {
		t.Fatalf("sites %+v", got.Sites)
	}
	for name, want := range map[string]struct {
		status   string
		requests int
		reason   string
	}{
		"shop":        {"available", 2, ""},
		"blog":        {"available", 2, ""},
		"quiet":       {"unavailable", 0, "keeps no access log of its own"},
		"shop-mirror": {"available", 0, "same access log as shop"},
	} {
		s := sites[name]
		if s.Status != want.status || s.Requests != want.requests || s.Engine != "nginx" ||
			(want.reason == "") != (s.Reason == "") || !strings.Contains(s.Reason, want.reason) {
			t.Errorf("%s: %+v", name, s)
		}
	}

	// The filter is a single site's: narrowed, the rows and the counts are.
	failed := decode[answer](t, reader.do("GET", "/api/v1/proxy/requests?classes=4xx", "", nil))
	if failed.Summary.Total != 1 || len(failed.Entries) != 1 || failed.Entries[0].Site != "blog" {
		t.Fatalf("4xx: total %d rows %+v", failed.Summary.Total, failed.Entries)
	}
	if bad := reader.do("GET", "/api/v1/proxy/requests?who=everyone", "", nil); bad.Code != 400 {
		t.Fatalf("a bad filter answered %d", bad.Code)
	}
}

// With no site keeping a record, the answer says which nothing it is.
func TestEdgeRequestsSayWhyThereIsNothing(t *testing.T) {
	s := testServer(t)
	nginx := t.TempDir()
	s.Cfg.NginxDir = nginx
	s.initModules()
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "edge-empty", auth.RoleReadOnly)}
	got := decode[edgeRequestWindow](t, reader.do("GET", "/api/v1/proxy/requests", "", nil))
	if got.Status != "unavailable" || !strings.Contains(got.Reason, "No site is configured") || got.Sites == nil {
		t.Fatalf("no sites: %q %q %v", got.Status, got.Reason, got.Sites)
	}
	if err := os.MkdirAll(filepath.Join(nginx, "sites-available"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nginx, "sites-available", "quiet"),
		[]byte("server {\n    listen 80;\n    server_name quiet.example.com;\n    access_log off;\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got = decode[edgeRequestWindow](t, reader.do("GET", "/api/v1/proxy/requests", "", nil))
	if got.Status != "unavailable" || !strings.Contains(got.Reason, "No site keeps a request record") || got.Complete {
		t.Fatalf("no records: %q %q complete %v", got.Status, got.Reason, got.Complete)
	}
}

// The window is complete only when every record read was, names a driver
// only when every record agrees, and a record that failed is the site's
// line rather than the answer's.
func TestMergeEdgeAnswers(t *testing.T) {
	from := func(minutes int) *time.Time {
		at := time.Date(2026, 12, 11, 12, minutes, 0, 0, time.UTC)
		return &at
	}
	sites := []edgeRequestSite{
		{Site: "shop", route: "file:/shop", Status: "unavailable"},
		{Site: "app", route: "just-dashboard-app", Status: "unavailable"},
		{Site: "gone", route: "file:/gone", Status: "unavailable"},
	}
	readers := map[string]int{"file:/shop": 0, "just-dashboard-app": 1, "file:/gone": 2}
	answers := []accesslog.SourceAnswer{
		{Source: accesslog.Source{Route: "file:/shop"}, Matched: 3,
			Coverage: accesslog.Coverage{Exists: true, Complete: true, From: from(10), Held: 3},
			Facts:    accesslog.Facts{Driver: "nginx", Format: accesslog.FormatCombined}},
		{Source: accesslog.Source{Route: "just-dashboard-app"}, Matched: 5,
			Coverage: accesslog.Coverage{Exists: true, Complete: false, From: from(5), Held: 5},
			Facts:    accesslog.Facts{Driver: "caddy", Format: accesslog.FormatCaddyJSON, Latency: true}},
		{Source: accesslog.Source{Route: "file:/gone"}, Err: errors.New("unreadable")},
	}
	var out deploy.RequestWindow
	mergeEdgeAnswers(&out, sites, readers, answers)
	if out.Status != "available" || out.Complete || out.Coverage.Complete || !out.Latency {
		t.Fatalf("status %q complete %v/%v latency %v", out.Status, out.Complete, out.Coverage.Complete, out.Latency)
	}
	if out.Driver != "" || out.Format != "" {
		t.Fatalf("two drivers named one: %q %q", out.Driver, out.Format)
	}
	if !out.Coverage.Exists || out.Coverage.From == nil || !out.Coverage.From.Equal(*from(5)) || out.Coverage.Held != 8 {
		t.Fatalf("coverage %+v", out.Coverage)
	}
	if sites[0].Requests != 3 || sites[1].Requests != 5 || sites[0].Status != "available" ||
		sites[2].Status != "unavailable" || sites[2].err == nil {
		t.Fatalf("sites %+v", sites)
	}

	// A record the answer's time ran out inside keeps its line honest: read,
	// its requests in the window, and its count said to be partial.
	out = deploy.RequestWindow{}
	cut := []edgeRequestSite{{Site: "shop", route: "file:/shop", Status: "unavailable"}}
	mergeEdgeAnswers(&out, cut, readers, []accesslog.SourceAnswer{
		{Source: accesslog.Source{Route: "file:/shop"}, Matched: 2, Err: context.DeadlineExceeded},
	})
	if out.Status != "available" || out.Complete || out.Coverage.Complete {
		t.Fatalf("cut: status %q complete %v/%v", out.Status, out.Complete, out.Coverage.Complete)
	}
	if cut[0].Status != "available" || cut[0].Requests != 2 || cut[0].err != nil || !strings.Contains(cut[0].Reason, "partial") {
		t.Fatalf("cut site %+v", cut[0])
	}

	// Every record whole, and one driver: the answer is whole and names it.
	out = deploy.RequestWindow{}
	mergeEdgeAnswers(&out, sites[:1], readers, answers[:1])
	if !out.Complete || out.Driver != "nginx" || out.Format != string(accesslog.FormatCombined) {
		t.Fatalf("one record: complete %v driver %q format %q", out.Complete, out.Driver, out.Format)
	}
}
