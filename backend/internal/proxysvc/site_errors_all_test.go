package proxysvc

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// errorLogHost is a host of nginx sites under a temporary nginx directory,
// with nginx's log directory a temporary one too. The configuration nginx
// loads is seeded so mainErrorLog never runs the host's `nginx -T`.
type errorLogHost struct {
	service  *Service
	nginxDir string
	root     string
}

func newErrorLogHost(t *testing.T) errorLogHost {
	t.Helper()
	root := t.TempDir()
	previous := nginxLogRoot
	nginxLogRoot = root
	t.Cleanup(func() { nginxLogRoot = previous })
	nginxDir := t.TempDir()
	for _, dir := range []string{"sites-available", "sites-enabled"} {
		if err := os.MkdirAll(filepath.Join(nginxDir, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	service := New(nginxDir, "")
	service.effective.files = []ConfigFile{{
		Path:    filepath.Join(nginxDir, "nginx.conf"),
		Content: fmt.Sprintf("error_log %[1]s/error.log;\nhttp {\n    error_log %[1]s/error.log;\n}\n", root),
	}}
	service.effective.at = time.Now()
	return errorLogHost{service: service, nginxDir: nginxDir, root: root}
}

// site writes an enabled site; extra goes inside its server block.
func (h errorLogHost) site(t *testing.T, name, serverName, extra string) {
	t.Helper()
	content := fmt.Sprintf("server {\n    listen 80;\n    server_name %s;\n%s}\n", serverName, extra)
	available := filepath.Join(h.nginxDir, "sites-available", name)
	if err := os.WriteFile(available, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(available, filepath.Join(h.nginxDir, "sites-enabled", name)); err != nil {
		t.Fatal(err)
	}
}

func (h errorLogHost) log(t *testing.T, name string, lines ...string) string {
	t.Helper()
	path := filepath.Join(h.root, name)
	if err := os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func nginxAt(ago time.Duration) string {
	return time.Now().Add(-ago).Format("2006/01/02 15:04:05")
}

func refusedLine(ago time.Duration, server, upstream string) string {
	return fmt.Sprintf(`%s [error] 1234#1234: *7 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.9, server: %s, request: "GET / HTTP/1.1", upstream: "http://%s/", host: "%s"`,
		nginxAt(ago), server, upstream, server)
}

func bodyLine(ago time.Duration, server string, size int) string {
	return fmt.Sprintf(`%s [error] 1234#1234: *8 client intended to send too large body: %d bytes, client: 203.0.113.9, server: %s, request: "POST /upload HTTP/1.1", host: "%s"`,
		nginxAt(ago), size, server, server)
}

func groupOf(t *testing.T, report ErrorReport, site, pattern string) ErrorGroup {
	t.Helper()
	for _, g := range report.Groups {
		if g.Site == site && strings.Contains(g.Pattern, pattern) {
			return g
		}
	}
	t.Fatalf("no group of %q matching %q in %+v", site, pattern, report.Groups)
	return ErrorGroup{}
}

// The same failure in nginx's main log and two sites' own logs stays three
// groups, each pointing at where it was written; a site with no log of its
// own and one whose own log is the main one add nothing a second time.
func TestAllErrorsReadsEveryLogOnceAndStampsEachGroupWithItsSite(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log",
		refusedLine(3*time.Hour, "plain.test", "127.0.0.1:3000"),
		refusedLine(10*time.Minute, "plain.test", "127.0.0.1:3000"),
	)
	shop := h.log(t, "shop.error.log",
		refusedLine(2*time.Hour, "shop.test", "127.0.0.1:3000"),
		refusedLine(20*time.Minute, "shop.test", "127.0.0.1:3000"),
		refusedLine(5*time.Minute, "shop.test", "127.0.0.1:3000"),
	)
	blog := h.log(t, "blog.error.log",
		refusedLine(2*time.Hour, "blog.test", "127.0.0.1:3000"),
		refusedLine(15*time.Minute, "blog.test", "127.0.0.1:3000"),
		bodyLine(4*time.Minute, "blog.test", 3<<20),
	)
	h.site(t, "shop", "shop.test", fmt.Sprintf("    error_log %s;\n", shop))
	h.site(t, "blog", "blog.test", fmt.Sprintf("    error_log %s warn;\n    client_max_body_size 2m;\n", blog))
	h.site(t, "plain", "plain.test", "")
	h.site(t, "mainlog", "main.test", fmt.Sprintf("    error_log %s/error.log;\n", h.root))

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if report.Scope != "all" || report.Path != filepath.Join(h.root, "error.log") || !report.Exists || !report.Complete {
		t.Fatalf("report = %+v", report)
	}
	if report.Lines != 5 || report.Ungrouped != 0 || len(report.Groups) != 4 {
		t.Fatalf("lines %d, ungrouped %d, groups %+v", report.Lines, report.Ungrouped, report.Groups)
	}
	sources := fmt.Sprint(report.Sources)
	want := fmt.Sprintf("[{ %[1]s/error.log true 1 true } {blog %[1]s/blog.error.log true 2 true } {shop %[1]s/shop.error.log true 2 true }]", h.root)
	if sources != want {
		t.Fatalf("sources = %s\nwant      %s", sources, want)
	}
	if g := groupOf(t, report, "", "Connection refused"); g.Count != 1 || g.Server != "plain.test" {
		t.Fatalf("main group = %+v", g)
	}
	if g := groupOf(t, report, "shop", "Connection refused"); g.Count != 2 || g.Title != "Your app is not running on 127.0.0.1:3000" {
		t.Fatalf("shop group = %+v", g)
	}
	if g := groupOf(t, report, "blog", "Connection refused"); g.Count != 1 {
		t.Fatalf("blog group = %+v", g)
	}
	// The advice names the limit the blog's own file sets.
	if g := groupOf(t, report, "blog", "too large body"); !strings.Contains(g.Advice, "the limit is 2m") || !strings.Contains(g.Advice, "to 4m") {
		t.Fatalf("blog body group = %+v", g)
	}
	// Worst first, then most often: the shop's two come before the ones.
	if report.Groups[0].Site != "shop" {
		t.Fatalf("first group = %+v", report.Groups[0])
	}
}

// A log that is gone or cannot be read is said in its own source; the others
// are still read and grouped.
func TestAllErrorsReportsAFileItCannotReadAndReadsTheRest(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log")
	shop := h.log(t, "shop.error.log", refusedLine(5*time.Minute, "shop.test", "127.0.0.1:3000"))
	gone := filepath.Join(h.root, "gone.error.log")
	// A directory where the log should be: open succeeds, reading does not.
	odd := filepath.Join(h.root, "odd.error.log")
	if err := os.Mkdir(odd, 0o755); err != nil {
		t.Fatal(err)
	}
	h.site(t, "shop", "shop.test", fmt.Sprintf("    error_log %s;\n", shop))
	h.site(t, "gone", "gone.test", fmt.Sprintf("    error_log %s;\n", gone))
	h.site(t, "odd", "odd.test", fmt.Sprintf("    error_log %s;\n", odd))

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Sources) != 4 || report.Lines != 1 || len(report.Groups) != 1 || report.Groups[0].Site != "shop" {
		t.Fatalf("report = %+v", report)
	}
	byName := map[string]ErrorSource{}
	for _, s := range report.Sources {
		byName[s.Site] = s
	}
	if s := byName["gone"]; s.Exists || s.Note != "" || !s.Complete {
		t.Fatalf("gone = %+v", s)
	}
	if s := byName["odd"]; s.Exists || s.Note != "This log could not be read." || s.Complete {
		t.Fatalf("odd = %+v", s)
	}
	// An unread log leaves every count a floor.
	if report.Complete || !report.Exists {
		t.Fatalf("complete %v, exists %v", report.Complete, report.Exists)
	}
}

// Only when nothing at all could be read does the request fail.
func TestAllErrorsFailsOnlyWhenNothingWasRead(t *testing.T) {
	h := newErrorLogHost(t)
	if err := os.Mkdir(filepath.Join(h.root, "error.log"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour)); err == nil {
		t.Fatal("an unreadable main log and no site logs read nothing, and should say so")
	}
}

// One file whose byte bound cut into the window makes the whole report a
// floor, and that source says so; the others stay complete.
func TestAllErrorsIsIncompleteWhenOneFilesWindowWasCut(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log", refusedLine(2*time.Hour, "plain.test", "127.0.0.1:3000"))
	// Past the read's bound, every line inside the window.
	line := refusedLine(time.Minute, "busy.test", "127.0.0.1:3000")
	busy := filepath.Join(h.root, "busy.error.log")
	content := strings.Repeat(line+"\n", errorTailBytes/len(line)+100)
	if err := os.WriteFile(busy, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	h.site(t, "busy", "busy.test", fmt.Sprintf("    error_log %s;\n", busy))

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if report.Complete || len(report.Sources) != 2 || !report.Sources[0].Complete || report.Sources[1].Complete {
		t.Fatalf("complete %v, sources %+v", report.Complete, report.Sources)
	}
	if report.Sources[1].Lines == 0 || report.Lines != report.Sources[1].Lines || report.Groups[0].Site != "busy" {
		t.Fatalf("lines %d, sources %+v", report.Lines, report.Sources)
	}
}

// A request that is over stops between files and says what it did not read.
func TestAllErrorsStopsBetweenFilesWhenTheRequestIsOver(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log", refusedLine(time.Minute, "plain.test", "127.0.0.1:3000"))
	shop := h.log(t, "shop.error.log", refusedLine(time.Minute, "shop.test", "127.0.0.1:3000"))
	h.site(t, "shop", "shop.test", fmt.Sprintf("    error_log %s;\n", shop))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	report, err := h.service.AllErrors(ctx, time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if report.Complete || report.Lines != 0 || len(report.Sources) != 2 || report.Sources[1].Note == "" {
		t.Fatalf("report = %+v", report)
	}
}

// Two sites naming one file share it: it is read once, and each line goes to
// the site whose name it was for.
func TestAllErrorsSplitsASharedSiteLogByServerName(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log")
	shared := h.log(t, "apps.error.log",
		refusedLine(time.Minute, "a.test", "127.0.0.1:3000"),
		refusedLine(time.Minute, "b.test", "127.0.0.1:3000"),
		refusedLine(time.Minute, "b.test", "127.0.0.1:3000"),
	)
	h.site(t, "a", "a.test", fmt.Sprintf("    error_log %s;\n", shared))
	h.site(t, "b", "b.test", fmt.Sprintf("    error_log %s;\n", shared))
	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Sources) != 2 || report.Sources[1].Lines != 3 || report.Sources[1].Note != "Also the own log of b." {
		t.Fatalf("sources = %+v", report.Sources)
	}
	if groupOf(t, report, "a", "refused").Count != 1 || groupOf(t, report, "b", "refused").Count != 2 {
		t.Fatalf("groups = %+v", report.Groups)
	}
}

// The two reads that were there before are as they were: the main log whole
// with nothing stamped and no sources, and one site's own log.
func TestSiteErrorsMainAndSiteScopesAreUnchanged(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log",
		refusedLine(2*time.Hour, "plain.test", "127.0.0.1:3000"),
		refusedLine(time.Minute, "plain.test", "127.0.0.1:3000"),
		refusedLine(time.Minute, "other.test", "127.0.0.1:4000"),
	)
	shop := h.log(t, "shop.error.log", refusedLine(time.Minute, "shop.test", "127.0.0.1:3000"))
	h.site(t, "shop", "shop.test", fmt.Sprintf("    error_log %s;\n", shop))
	h.site(t, "plain", "plain.test", "")
	since := time.Now().Add(-time.Hour)

	main, err := h.service.SiteErrors(context.Background(), "", since)
	if err != nil {
		t.Fatal(err)
	}
	if main.Scope != "main" || main.Sources != nil || main.Lines != 2 || len(main.Groups) != 2 || !main.Complete || main.Groups[0].Site != "" {
		t.Fatalf("main = %+v", main)
	}
	own, err := h.service.SiteErrors(context.Background(), "shop", since)
	if err != nil {
		t.Fatal(err)
	}
	if own.Scope != "site" || own.Path != shop || own.Lines != 1 || own.Groups[0].Site != "" {
		t.Fatalf("site = %+v", own)
	}
	shared, err := h.service.SiteErrors(context.Background(), "plain", since)
	if err != nil {
		t.Fatal(err)
	}
	if shared.Scope != "shared" || shared.Lines != 1 || shared.Groups[0].Server != "plain.test" {
		t.Fatalf("shared = %+v", shared)
	}
}
