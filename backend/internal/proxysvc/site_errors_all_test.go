package proxysvc

import (
	"context"
	"errors"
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

// A file last written before the window opens has no line in it, so it is
// not opened: it is a source that exists, with nothing in the window, read
// to its start. The proof it was not read is a line the file claims is
// recent while its modification time says it is not.
func TestAllErrorsDoesNotOpenAFileLastWrittenBeforeTheWindow(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log", refusedLine(time.Minute, "plain.test", "127.0.0.1:3000"))
	quiet := h.log(t, "quiet.error.log", refusedLine(time.Minute, "quiet.test", "127.0.0.1:3000"))
	old := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(quiet, old, old); err != nil {
		t.Fatal(err)
	}
	h.site(t, "quiet", "quiet.test", fmt.Sprintf("    error_log %s;\n", quiet))

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Sources) != 2 || !report.Complete || report.Lines != 1 {
		t.Fatalf("report = %+v", report)
	}
	if s := report.Sources[1]; s.Site != "quiet" || !s.Exists || !s.Complete || s.Lines != 0 || s.Note != "" {
		t.Fatalf("quiet = %+v", s)
	}
	for _, g := range report.Groups {
		if g.Site == "quiet" {
			t.Fatalf("a file older than the window was read: %+v", g)
		}
	}
}

// Asked again moments later with the files unchanged, the report is the one
// already read; a file that changed, or a window that moved further than the
// cache stands for, is read again.
func TestAllErrorsAnswersUnchangedLogsFromMemory(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log")
	line := refusedLine(time.Minute, "shop.test", "127.0.0.1:3000")
	shop := h.log(t, "shop.error.log", line)
	h.site(t, "shop", "shop.test", fmt.Sprintf("    error_log %s;\n", shop))
	info, err := os.Stat(shop)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	ask := func(at time.Time) ErrorReport {
		t.Helper()
		report, err := h.service.allErrorsAt(context.Background(), at.Add(-time.Hour), at)
		if err != nil {
			t.Fatal(err)
		}
		return report
	}
	if first := ask(now); first.Lines != 1 {
		t.Fatalf("first = %+v", first)
	}
	// The same bytes' worth of something else, at the same modification
	// time: only a read would see it, and a cached answer does not read.
	swapped := strings.Replace(line, "shop.test", "shop.tset", 2)
	if err := os.WriteFile(shop, []byte(swapped+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(shop, info.ModTime(), info.ModTime()); err != nil {
		t.Fatal(err)
	}
	if again := ask(now.Add(10 * time.Second)); again.Lines != 1 || groupOf(t, again, "shop", "refused").Server != "shop.test" {
		t.Fatalf("the unchanged log was read again: %+v", again)
	}
	// Past the cache's time, the file is read and the change is seen.
	if later := ask(now.Add(allErrorsCacheFor + time.Second)); groupOf(t, later, "shop", "refused").Server != "shop.tset" {
		t.Fatalf("a report past the cache's time was not read again: %+v", later)
	}
	// A file that grew is read at once.
	appendLine(t, shop, refusedLine(0, "shop.test", "127.0.0.1:3000"))
	if grown := ask(now.Add(allErrorsCacheFor + 2*time.Second)); grown.Lines != 2 {
		t.Fatalf("a grown log was answered from memory: %+v", grown)
	}
}

// One report reads at most its budget across every file: a file past it is
// listed unread, with a note, and the report is a floor.
func TestAllErrorsStopsAtItsByteBudget(t *testing.T) {
	h := newErrorLogHost(t)
	line := refusedLine(time.Minute, "a.test", "127.0.0.1:3000")
	h.log(t, "error.log")
	a := h.log(t, "a.error.log", line, line)
	b := h.log(t, "b.error.log", refusedLine(time.Minute, "b.test", "127.0.0.1:3000"))
	c := h.log(t, "c.error.log", line, line, line, line)
	h.site(t, "a", "a.test", fmt.Sprintf("    error_log %s;\n", a))
	h.site(t, "b", "b.test", fmt.Sprintf("    error_log %s;\n", b))
	h.site(t, "c", "c.test", fmt.Sprintf("    error_log %s;\n", c))
	previous := errorReportBudget
	// The main log, a's two lines, b's one and half of c's four.
	size := int64(len(line) + 1)
	errorReportBudget = 1 + 3*size + 2*size
	t.Cleanup(func() { errorReportBudget = previous })

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if report.Complete || len(report.Sources) != 4 || !strings.Contains(report.Note, "at most") {
		t.Fatalf("report = %+v", report)
	}
	bySite := map[string]ErrorSource{}
	for _, s := range report.Sources {
		bySite[s.Site] = s
	}
	// The smaller files take what they hold, wherever their names sort.
	if s := bySite["a"]; s.Lines != 2 || !s.Complete || s.Note != "" {
		t.Fatalf("a = %+v", s)
	}
	if s := bySite["b"]; s.Lines != 1 || !s.Complete {
		t.Fatalf("b = %+v", s)
	}
	// The largest is read from its end as far as what is left reaches, which
	// is not its start, rather than not at all.
	if s := bySite["c"]; s.Complete || s.Lines == 0 || s.Lines >= 4 || s.Note != "" {
		t.Fatalf("c = %+v", s)
	}
}

// The budget is shared, not spent in the order of the files' names: with
// room for a tenth of each of ten large logs, every one is read from its end
// and none is left unopened, and the bytes read stay within the budget.
func TestAllErrorsSharesItsBudgetAcrossEveryLog(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log")
	line := refusedLine(time.Minute, "x.test", "127.0.0.1:3000")
	lines := make([]string, 50)
	for i := range lines {
		lines[i] = line
	}
	for i := 0; i < 10; i++ {
		name := fmt.Sprintf("s%d", i)
		path := h.log(t, name+".error.log", lines...)
		h.site(t, name, name+".test", fmt.Sprintf("    error_log %s;\n", path))
	}
	previous := errorReportBudget
	errorReportBudget = int64(10 * 5 * (len(line) + 1))
	t.Cleanup(func() { errorReportBudget = previous })

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	read := 0
	for _, s := range report.Sources {
		if s.Site == "" {
			continue
		}
		if s.Lines == 0 || s.Complete || strings.HasPrefix(s.Note, "Not read") {
			t.Fatalf("%s was not read as far as its share: %+v", s.Site, s)
		}
		read += s.Lines
	}
	if read > 10*5 {
		t.Fatalf("read %d lines, more than the budget holds", read)
	}
	if report.Complete || !strings.Contains(report.Note, "at most") {
		t.Fatalf("report = %+v", report)
	}
}

// With no budget left a log is not opened, and says it was not read.
func TestAllErrorsListsALogItHadNoBudgetFor(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log", refusedLine(time.Minute, "a.test", "127.0.0.1:3000"))
	a := h.log(t, "a.error.log", refusedLine(time.Minute, "a.test", "127.0.0.1:3000"))
	h.site(t, "a", "a.test", fmt.Sprintf("    error_log %s;\n", a))
	previous := errorReportBudget
	errorReportBudget = 0
	t.Cleanup(func() { errorReportBudget = previous })

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range report.Sources {
		if !strings.HasPrefix(s.Note, "Not read") || s.Lines != 0 {
			t.Fatalf("source = %+v", s)
		}
	}
	if report.Complete || !strings.Contains(report.Note, "at most") {
		t.Fatalf("report = %+v", report)
	}
}

// One report is read at a time: a request that comes while another reads
// waits for it, and one whose time runs out while it waits reads nothing.
func TestAllErrorsReadsOneReportAtATime(t *testing.T) {
	h := newErrorLogHost(t)
	h.log(t, "error.log", refusedLine(time.Minute, "a.test", "127.0.0.1:3000"))
	release, err := h.service.allErrors.acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := h.service.AllErrors(ctx, time.Now().Add(-time.Hour)); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("a report read while another was being read: err = %v", err)
	}
	release()
	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil || report.Lines != 1 {
		t.Fatalf("report = %+v, err = %v", report, err)
	}
}

// A request that waited while another read the report takes that report,
// though the log grew in the meantime: on a host whose logs are being
// written every waiter's sizes differ from the report's, and insisting on
// them would read the same files again for each waiter in turn.
func TestAllErrorsWaiterTakesTheReportReadWhileItWaited(t *testing.T) {
	h := newErrorLogHost(t)
	path := h.log(t, "error.log", refusedLine(time.Minute, "a.test", "127.0.0.1:3000"))
	resolved, err := confineLog(path)
	if err != nil {
		t.Fatal(err)
	}
	release, err := h.service.allErrors.acquire(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	since := time.Now().Add(-time.Hour)
	done := make(chan ErrorReport, 1)
	go func() {
		report, _ := h.service.AllErrors(context.Background(), since)
		done <- report
	}()
	// Let the waiter stat the log as it stands and start waiting.
	time.Sleep(200 * time.Millisecond)

	// The read under way finds the log a line longer than the waiter did.
	file, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := file.WriteString(refusedLine(time.Minute, "a.test", "127.0.0.1:3000") + "\n"); err != nil {
		t.Fatal(err)
	}
	file.Close()
	read := ErrorReport{Scope: "all", Lines: 42, Groups: []ErrorGroup{}}
	h.service.allErrors.put([]errorFileStat{statErrorFile(errorFile{path: resolved})}, since, time.Now(), read)
	release()

	select {
	case report := <-done:
		if report.Lines != 42 {
			t.Fatalf("the waiter read the log again: %d lines", report.Lines)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the waiter did not return")
	}

	// A report for other files is not one a waiter takes.
	var c allErrorsCache
	asked := c.generation()
	c.put([]errorFileStat{{path: "/a"}}, since, time.Now(), read)
	if _, ok := c.sharedSince(asked, []errorFileStat{{path: "/b"}}, since); ok {
		t.Fatal("took a report of other files")
	}
	if _, ok := c.sharedSince(c.generation(), []errorFileStat{{path: "/a"}}, since); ok {
		t.Fatal("took a report put before the wait")
	}
}

// Which sixty groups the report keeps is decided once every file is read:
// sixty kinds of warning in nginx's main log do not push a later site's
// error out of the report.
func TestAllErrorsKeepsTheWorstGroupsAcrossFiles(t *testing.T) {
	h := newErrorLogHost(t)
	warns := make([]string, 0, maxErrorGroups)
	for i := 0; i < maxErrorGroups; i++ {
		warns = append(warns, fmt.Sprintf("%s [warn] 1234#1234: *1 an upstream response is buffered to a temporary file kind %s",
			nginxAt(time.Minute), letters(i)))
	}
	h.log(t, "error.log", warns...)
	late := h.log(t, "zz.error.log", refusedLine(time.Minute, "zz.test", "127.0.0.1:3000"))
	h.site(t, "zz", "zz.test", fmt.Sprintf("    error_log %s;\n", late))

	report, err := h.service.AllErrors(context.Background(), time.Now().Add(-time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if len(report.Groups) != maxErrorGroups || report.Lines != maxErrorGroups+1 || report.Ungrouped != 1 {
		t.Fatalf("groups %d, lines %d, ungrouped %d", len(report.Groups), report.Lines, report.Ungrouped)
	}
	if g := report.Groups[0]; g.Site != "zz" || g.Level != "error" {
		t.Fatalf("the worst group is %+v", g)
	}
}

// letters spells n in letters, so a pattern stays distinct where a number
// would be folded into N.
func letters(n int) string {
	out := ""
	for {
		out = string(rune('a'+n%26)) + out
		n = n/26 - 1
		if n < 0 {
			return out
		}
	}
}

func appendLine(t *testing.T, path, line string) {
	t.Helper()
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := f.WriteString(line + "\n"); err != nil {
		t.Fatal(err)
	}
}
