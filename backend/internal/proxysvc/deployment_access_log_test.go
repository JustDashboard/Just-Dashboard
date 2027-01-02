package proxysvc

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
)

func TestRenderDockerCaddyRouteWritesAnAccessLog(t *testing.T) {
	content, err := renderDockerCaddyRoute(DeploymentRoute{
		Name: "just-dashboard-env-7.conf", Domains: []string{"app.example.com"},
		TLS: true, AccessLog: true,
	}, "http://172.18.0.4:3000")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(content, `output file "/config/just-dashboard/access/just-dashboard-env-7.log"`) {
		t.Fatalf("no access log in the rendered route:\n%s", content)
	}
	if !strings.Contains(content, "format json") {
		t.Fatalf("the console format carries no request duration, and latency is the point:\n%s", content)
	}
	// Caddy rolls this itself: the ingress volume is on no logrotate schedule
	// the dashboard controls, and an access log is the fastest-growing file a
	// deployment produces.
	if !strings.Contains(content, "roll_size") || !strings.Contains(content, "roll_keep") {
		t.Fatalf("no rotation on the access log:\n%s", content)
	}
	// Rolled generations stay readable from an offset, which is how the tail
	// of a generation that rolled between two reads is recovered.
	if !strings.Contains(content, "roll_uncompressed") {
		t.Fatalf("rolled generations must stay uncompressed to be followed:\n%s", content)
	}
	if !strings.Contains(content, `reverse_proxy "http://172.18.0.4:3000"`) {
		t.Fatalf("the route stopped proxying:\n%s", content)
	}
}

func TestRenderDockerCaddyRouteWithoutAccessLog(t *testing.T) {
	content, err := renderDockerCaddyRoute(DeploymentRoute{
		Name: "just-dashboard-env-7.conf", Domains: []string{"app.example.com"},
	}, "http://172.18.0.4:3000")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(content, "log {") {
		t.Fatalf("a route that did not ask for a record must not write one:\n%s", content)
	}
}

func TestAccessLogPathRefusesAnUnsafeName(t *testing.T) {
	// The path is handed to Caddy, which creates whatever it is pointed at, so
	// it goes through the same check as the route file rather than a looser one.
	for _, name := range []string{
		"../../etc/passwd",
		"other-tool.conf",
		"just-dashboard-env-1/../../x.conf",
		"just-dashboard\nenv.conf",
	} {
		if _, err := dockerCaddyAccessLogPath(name); err == nil {
			t.Fatalf("%q was accepted as an access log name", name)
		}
	}
}

func TestAccessLogPathMirrorsTheRouteName(t *testing.T) {
	got, err := dockerCaddyAccessLogPath("just-dashboard-env-12.conf")
	if err != nil {
		t.Fatal(err)
	}
	if got != "/config/just-dashboard/access/just-dashboard-env-12.log" {
		t.Fatalf("path = %q", got)
	}
}

func TestNginxAccessLogPathMatchesWhatTheSiteAsksFor(t *testing.T) {
	// deploymentSiteSpec sets AccessLog, and sites_render writes
	// /var/log/nginx/<name>.access.log. The reader must look where the writer
	// writes, and these are the only two places either is spelled.
	spec := deploymentSiteSpec(DeploymentRoute{Name: "just-dashboard-env-3.conf", Domains: []string{"a.example.com"}, Upstream: "http://127.0.0.1:8080"}, "")
	if !spec.AccessLog {
		t.Fatal("nginx deployment routes have always recorded their requests")
	}
	rendered, err := RenderNginx(spec)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rendered, nginxAccessLogPath("just-dashboard-env-3.conf")) {
		t.Fatalf("reader and writer disagree about the path:\n%s", rendered)
	}
	// The error file is read for why a request failed; it has to be the one
	// the same block writes.
	if !strings.Contains(rendered, "error_log  "+nginxErrorLogPath("just-dashboard-env-3.conf")+";") {
		t.Fatalf("reader and writer disagree about the error file:\n%s", rendered)
	}
}

func TestAccessLogReaderWithoutDockerIngressIsTheHostFile(t *testing.T) {
	s := New(t.TempDir(), filepath.Join(t.TempDir(), "Caddyfile"))
	reader, facts, err := s.AccessLogReader(context.Background(), "just-dashboard-env-3.conf")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := reader.(*fileAccessLog); !ok {
		t.Fatalf("reader = %T, want the host file", reader)
	}
	if facts.Driver != accessDriverNginx || facts.Format != accesslog.FormatCombined || facts.Latency {
		t.Fatalf("facts = %+v", facts)
	}
	if facts.ErrorLog != "/var/log/nginx/just-dashboard-env-3.conf.error.log" || facts.Container != "" {
		t.Fatalf("where nginx says why a request failed = %+v", facts)
	}
	if _, _, err := s.AccessLogReader(context.Background(), "../etc/passwd"); err == nil {
		t.Fatal("an unsafe route name must not become a path under /var/log")
	}
}

func TestParseCaddyReadFramesTheTwoReports(t *testing.T) {
	stdout := []byte("file 4517209 25 1789850644\nline1\nline2\npartial")
	stderr := []byte("live 4517300 40 1789850650\n")
	read, live, data := parseCaddyRead(stdout, stderr)
	if !read.Exists || read.Identity != "4517209" || read.Size != 25 || read.Modified.Unix() != 1789850644 {
		t.Fatalf("read = %+v", read)
	}
	if !live.Exists || live.Identity != "4517300" || live.Size != 40 {
		t.Fatalf("live = %+v", live)
	}
	if string(data) != "line1\nline2\npartial" {
		t.Fatalf("data = %q", data)
	}

	// Absent generation, live file present.
	read, live, data = parseCaddyRead([]byte("absent\n"), []byte("live 1 2 3\n"))
	if read.Exists || !live.Exists || data != nil {
		t.Fatalf("absent: read %+v live %+v data %q", read, live, data)
	}
	// Nothing at all — the shell died before reporting — reads as absent.
	read, live, _ = parseCaddyRead(nil, []byte("live absent\n"))
	if read.Exists || live.Exists {
		t.Fatalf("empty: read %+v live %+v", read, live)
	}
	// A limit of zero prints the report and no data, and no trailing newline.
	read, _, data = parseCaddyRead([]byte("file 9 9 9\n"), nil)
	if !read.Exists || len(data) != 0 {
		t.Fatalf("report only: read %+v data %q", read, data)
	}
}

// Run both production scripts against real files without needing a Docker
// daemon. Where BusyBox is installed, use the same tools as caddy:2-alpine.
func localCaddyAccessLog(t *testing.T, path string) *caddyAccessLog {
	t.Helper()
	bin := t.TempDir()
	script := "#!/bin/sh\n[ \"$1 $2 $3\" = 'exec -i fixture' ] || exit 1\nshift 3\nexec \"$@\"\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	if busybox, err := exec.LookPath("busybox"); err == nil {
		for _, name := range []string{"sh", "stat", "head", "tail"} {
			if err := os.Symlink(busybox, filepath.Join(bin, name)); err != nil {
				t.Fatal(err)
			}
		}
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return &caddyAccessLog{edge: dockerCaddy{ID: "fixture"}, path: path}
}

func TestCaddyAccessLogFollowsOnlyItsRoute(t *testing.T) {
	dir := t.TempDir()
	base := filepath.Join(dir, "just-dashboard-env-1")
	reader := localCaddyAccessLog(t, base+".log")
	write := func(name, contents string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(contents), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(reader.path, "/one\n")
	read, _, next, err := reader.Read(t.Context(), "", 0, 100, nil)
	if err != nil || !read.Exists || next != 5 {
		t.Fatalf("first read %+v, offset %d, %v", read, next, err)
	}
	// Reuse the inode under a different route, with the same byte count
	// as the vanished generation a restore would try to read again.
	other := filepath.Join(dir, "just-dashboard-env-2.log")
	if err := os.Rename(reader.path, other); err != nil {
		t.Fatal(err)
	}
	write(other, "/two\n")
	write(reader.path, "/new\n")
	if stat := statPath(other); stat.Identity != read.Identity || stat.Size != next {
		t.Fatalf("replacement %+v, want the old inode and size of %+v", stat, read)
	}
	if err := os.Symlink(other, base+"-2026-09-19T10-00-00.123-size.log"); err != nil {
		t.Fatal(err)
	}
	wrong := []string{
		other,
		base + "0-2026-09-19T10-00-00.123.log",
		base + "-preview.log",
		base + "-preview-2026-09-19T10-00-00.123.log",
		base + "-2026-09-19T10-00-00.123-extra.log",
		base + "-2026-09-19T10-00-00.123-size.log.gz",
	}
	for _, path := range wrong {
		write(path, "/two\n")
		var lines []string
		got, live, offset, err := reader.Read(t.Context(), statPath(path).Identity, 0, next, func(line string) {
			lines = append(lines, line)
		})
		if err != nil || got.Exists || live.Identity != statPath(reader.path).Identity || offset != 0 || len(lines) != 0 {
			t.Errorf("foreign %q read as %+v, live %+v, offset %d, %q, %v", path, got, live, offset, lines, err)
		}
	}
	if rolled, err := reader.Rolled(t.Context()); err != nil || len(rolled) != 0 {
		t.Errorf("foreign generations listed: %+v, %v", rolled, err)
	}
}

// Exercise the drain's cursor and the page's restore together. A directory-
// wide inode lookup would rewind into the other route after the cut.
func TestCaddyRestoreCannotSendAnotherRoutesRequestsToATail(t *testing.T) {
	dir := t.TempDir()
	reader := localCaddyAccessLog(t, filepath.Join(dir, "just-dashboard-env-1.log"))
	now := time.Now().UTC()
	request := func(at time.Time, path string) string {
		return fmt.Sprintf(`{"ts":%d,"request":{"method":"GET","uri":%q},"status":200}`+"\n", at.Unix(), path)
	}
	write := func(name, data string) {
		t.Helper()
		if err := os.WriteFile(name, []byte(data), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	first := request(now.Add(-3*time.Hour), "/a1") + request(now.Add(-2*time.Hour), "/a2") + request(now, "/a3")
	write(reader.path, first)
	// Fill the store through the public reader interface. The two other
	// records together leave room for just the recent request on this one.
	old := "127.0.0.1 - - [" + now.Add(-2*time.Hour).Format("02/Jan/2006:15:04:05 -0700") + "] \"GET / HTTP/1.1\" 200 1\n"
	for i, n := range []int{150_000, 149_999} {
		write(filepath.Join(dir, fmt.Sprintf("nginx-%d", i)), strings.Repeat(old, n))
	}
	opens := 0
	store := accesslog.NewStore(func(_ context.Context, route string) (accesslog.Reader, accesslog.Facts, error) {
		if route == "a" {
			opens++
			return reader, accesslog.Facts{}, nil
		}
		return &fileAccessLog{path: filepath.Join(dir, route)}, accesslog.Facts{}, nil
	})
	started := time.Now()
	_, cursor, err := store.After(t.Context(), "a", accesslog.FromNow, accesslog.Filter{}, 1)
	if err != nil || cursor != 3 {
		t.Fatalf("initial cursor %d, %v", cursor, err)
	}
	for _, route := range []string{"nginx-0", "nginx-1"} {
		if _, _, err := store.After(t.Context(), route, accesslog.FromNow, accesslog.Filter{}, 1); err != nil {
			t.Fatal(err)
		}
	}
	other := filepath.Join(dir, "just-dashboard-env-2.log")
	if err := os.Rename(reader.path, other); err != nil {
		t.Fatal(err)
	}
	write(other, strings.ReplaceAll(first, "/a", "/b"))
	write(reader.path, request(now, "/new"))
	// The widening read must be past the store's 400 ms refresh interval.
	time.Sleep(time.Until(started.Add(500 * time.Millisecond)))
	window, err := store.Window(t.Context(), "a", accesslog.Filter{})
	if err != nil || opens != 2 || window.Coverage.Complete || window.Coverage.Held != 2 {
		t.Fatalf("restored after %d opens: %+v, %v", opens, window.Coverage, err)
	}
	got, next, err := store.After(t.Context(), "a", cursor, accesslog.Filter{}, 10)
	if err != nil || len(got) != 1 || got[0].Path != "/new" || next != cursor+1 {
		t.Fatalf("tail got %+v, cursor %d, %v", got, next, err)
	}
}

func TestAccessLogRollOrderComesFromFilenames(t *testing.T) {
	for _, tc := range []struct {
		name     string
		suffixes []string
	}{
		{"Caddy", []string{
			"-2026-09-19T10-00-00.010.log",
			"-2026-09-19T10-00-00.020-size.log",
			"-2026-09-19T10-00-00.030-time.log",
			"-2026-09-19T10-00-01-size.log",
		}},
		{"nginx numbered", []string{".log.10", ".log.2", ".log.1"}},
		{"nginx dated", []string{".log-20260917", ".log-20260918", ".log-20260919"}},
		{"nginx dated and numbered", []string{".log-20260918.1", ".log-20260919.2", ".log-20260919.1", ".log-20260919"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			base := filepath.Join(dir, "just-dashboard-env-7")
			var reader accesslog.Reader = &fileAccessLog{path: base + ".log"}
			if tc.name == "Caddy" {
				reader = localCaddyAccessLog(t, base+".log")
			}
			// Give every file the same mtime and choose the filenames so
			// that sorting the inodes as strings puts them in reverse.
			at := time.Unix(1789812000, 0)
			var paths []string
			for i := range tc.suffixes {
				path := filepath.Join(dir, fmt.Sprintf("file%d", i))
				if err := os.WriteFile(path, []byte("first\ntail\n"), 0o600); err != nil {
					t.Fatal(err)
				}
				if err := os.Chtimes(path, at, at); err != nil {
					t.Fatal(err)
				}
				paths = append(paths, path)
			}
			sort.Slice(paths, func(i, j int) bool { return statPath(paths[i]).Identity > statPath(paths[j]).Identity })
			for i, path := range paths {
				if err := os.Rename(path, base+tc.suffixes[i]); err != nil {
					t.Fatal(err)
				}
			}
			rolled, err := reader.Rolled(t.Context())
			if err != nil || len(rolled) != len(paths) {
				t.Fatalf("rolled %+v, %v", rolled, err)
			}
			for i, gen := range rolled {
				want := statPath(base + tc.suffixes[i])
				if gen.Identity != want.Identity || !gen.Modified.Equal(at) {
					t.Fatalf("generation %d got %+v, want %+v (%s)", i, gen, want, tc.suffixes[i])
				}
				var lines []string
				got, _, next, err := reader.Read(t.Context(), gen.Identity, 6, 100, func(line string) {
					lines = append(lines, line)
				})
				if err != nil || got.Identity != gen.Identity || next != gen.Size || len(lines) != 1 || lines[0] != "tail" {
					t.Fatalf("following %s got %+v, offset %d, %q, %v", tc.suffixes[i], got, next, lines, err)
				}
			}
		})
	}
}

func TestFileAccessLogFollowsAppendsAndARename(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "site.access.log")
	reader := &fileAccessLog{path: path}
	ctx := context.Background()

	// Absent: nothing to read, and nothing wrong.
	read, live, next, err := reader.Read(ctx, "", 0, 1<<20, nil)
	if err != nil || read.Exists || live.Exists || next != 0 {
		t.Fatalf("absent: %+v %+v %d %v", read, live, next, err)
	}

	write := func(text string) {
		f, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if _, err := f.WriteString(text); err != nil {
			t.Fatal(err)
		}
	}
	write("one\ntwo\nthr")
	var lines []string
	read, live, next, err = reader.Read(ctx, "", 0, 1<<20, func(l string) { lines = append(lines, l) })
	if err != nil || !read.Exists || read.Identity == "" || read.Identity != live.Identity {
		t.Fatalf("first read: %+v %+v %v", read, live, err)
	}
	if strings.Join(lines, ",") != "one,two" || next != int64(len("one\ntwo\n")) {
		t.Fatalf("lines %v next %d: the half-written line stays for the next read", lines, next)
	}

	// Finish the line and add one; the read from `next` yields exactly those.
	write("ee\nfour\n")
	lines = nil
	_, _, next2, _ := reader.Read(ctx, read.Identity, next, 1<<20, func(l string) { lines = append(lines, l) })
	if strings.Join(lines, ",") != "three,four" {
		t.Fatalf("delta read: %v", lines)
	}

	// logrotate renames the file aside and nginx opens a new one. The old
	// generation is still readable by its identity, from where we left off.
	if err := os.Rename(path, path+".1"); err != nil {
		t.Fatal(err)
	}
	write("tail-of-old\n") // written to the NEW live file, not the old one
	lines = nil
	oldRead, live2, _, err := reader.Read(ctx, read.Identity, next2, 1<<20, func(l string) { lines = append(lines, l) })
	if err != nil || !oldRead.Exists || oldRead.Identity != read.Identity {
		t.Fatalf("the rolled generation must be found by identity: %+v %v", oldRead, err)
	}
	if live2.Identity == read.Identity {
		t.Fatal("after the rename the live file is a new generation")
	}
	if len(lines) != 0 {
		t.Fatalf("nothing more was written to the old generation, got %v", lines)
	}
	rolled, _ := reader.Rolled(ctx)
	if len(rolled) != 1 || rolled[0].Identity != read.Identity {
		t.Fatalf("rolled = %+v", rolled)
	}
	lines = nil
	_, _, _, _ = reader.Read(ctx, "", 0, 1<<20, func(l string) { lines = append(lines, l) })
	if strings.Join(lines, ",") != "tail-of-old" {
		t.Fatalf("the new live file: %v", lines)
	}

	// A compressed generation is not something to read from an offset.
	if err := os.WriteFile(path+".2.gz", []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	rolled, _ = reader.Rolled(ctx)
	if len(rolled) != 1 {
		t.Fatalf("compressed generations must be skipped: %+v", rolled)
	}
}

func TestFileAccessLogReportsTruncation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "site.access.log")
	if err := os.WriteFile(path, []byte("one\ntwo\nthree\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	reader := &fileAccessLog{path: path}
	read, _, next, _ := reader.Read(context.Background(), "", 0, 1<<20, nil)
	if next != 14 {
		t.Fatalf("next = %d", next)
	}
	if err := os.Truncate(path, 0); err != nil {
		t.Fatal(err)
	}
	after, _, next2, _ := reader.Read(context.Background(), read.Identity, next, 1<<20, nil)
	if !after.Exists || after.Identity != read.Identity || after.Size != 0 || next2 != next {
		t.Fatalf("after copytruncate: %+v next %d — same identity, shorter than the cursor, nothing read", after, next2)
	}
}

// The container-side script, against the real image. Gated like the other
// live checks: it needs Docker and pulls nothing, but a unit run should not
// depend on either.
func TestLiveCaddyAccessLogReader(t *testing.T) {
	if os.Getenv("JD_DEPLOY_LIVE") != "1" {
		t.Skip("set JD_DEPLOY_LIVE=1 to exercise the container-side reader")
	}
	ctx := context.Background()
	raw, err := exec.CommandContext(ctx, "docker", "run", "-d", "--rm", "caddy:2-alpine", "sleep", "300").Output()
	if err != nil {
		t.Skipf("docker run: %v", err)
	}
	id := strings.TrimSpace(string(raw))
	t.Cleanup(func() { _ = exec.Command("docker", "rm", "-f", id).Run() })
	in := func(script string) {
		t.Helper()
		out, err := exec.CommandContext(ctx, "docker", "exec", id, "sh", "-c", script).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %v\n%s", script, err, out)
		}
	}
	dir := "/config/just-dashboard/access"
	in("mkdir -p " + dir + " && printf 'one\\ntwo\\nthr' > " + dir + "/just-dashboard-env-1.log")

	reader := &caddyAccessLog{edge: dockerCaddy{ID: id}, path: dir + "/just-dashboard-env-1.log"}
	var lines []string
	read, live, next, err := reader.Read(ctx, "", 0, 1<<20, func(l string) { lines = append(lines, l) })
	if err != nil {
		t.Fatal(err)
	}
	if !read.Exists || read.Identity == "" || read.Identity != live.Identity || read.Size != 11 {
		t.Fatalf("read %+v live %+v", read, live)
	}
	if strings.Join(lines, ",") != "one,two" || next != 8 {
		t.Fatalf("lines %v next %d", lines, next)
	}

	// Roll: the old generation is renamed aside with the roller's naming, and
	// a new live file appears. The old one is found by inode, and reading it
	// from the cursor recovers what was written to it before the roll.
	in("printf 'ee\\n' >> " + dir + "/just-dashboard-env-1.log && mv " + dir + "/just-dashboard-env-1.log " + dir + "/just-dashboard-env-1-2026-09-19T10-00-00.000.log && printf 'new1\\n' > " + dir + "/just-dashboard-env-1.log")
	lines = nil
	old, live2, next2, err := reader.Read(ctx, read.Identity, next, 1<<20, func(l string) { lines = append(lines, l) })
	if err != nil {
		t.Fatal(err)
	}
	if !old.Exists || old.Identity != read.Identity || strings.Join(lines, ",") != "three" || next2 != 14 {
		t.Fatalf("old generation: %+v lines %v next %d", old, lines, next2)
	}
	if !live2.Exists || live2.Identity == read.Identity {
		t.Fatalf("live after roll: %+v", live2)
	}
	rolled, err := reader.Rolled(ctx)
	if err != nil || len(rolled) != 1 || rolled[0].Identity != read.Identity {
		t.Fatalf("rolled = %+v %v", rolled, err)
	}
	lines = nil
	fresh, _, _, _ := reader.Read(ctx, "", 0, 1<<20, func(l string) { lines = append(lines, l) })
	if fresh.Identity != live2.Identity || strings.Join(lines, ",") != "new1" {
		t.Fatalf("new live: %+v %v", fresh, lines)
	}
	// A generation that no longer exists reads as absent, not as an error.
	gone, _, _, err := reader.Read(ctx, "999999999", 0, 1<<20, nil)
	if err != nil || gone.Exists {
		t.Fatalf("gone: %+v %v", gone, err)
	}
	// A limit of zero is a stat.
	stat, _, n, _ := reader.Read(ctx, "", 0, 0, func(string) { t.Fatal("limit zero must read nothing") })
	if !stat.Exists || n != 0 {
		t.Fatalf("stat-only read: %+v %d", stat, n)
	}
}

// One request's whole entry, found again in a real Caddy's log through the
// real container-side script: halving a file of several windows, the headers
// Caddy wrote, and no credential among them.
func TestLiveCaddyRequestLookup(t *testing.T) {
	if os.Getenv("JD_DEPLOY_LIVE") != "1" {
		t.Skip("set JD_DEPLOY_LIVE=1 to exercise the container-side reader")
	}
	ctx := context.Background()
	const file = "/config/just-dashboard/access/just-dashboard-env-1.log"
	config := ":80 {\n log {\n  output file " + file + "\n  format json\n }\n respond ok\n}\n"
	raw, err := exec.CommandContext(ctx, "docker", "run", "-d", "--rm", "caddy:2-alpine", "sh", "-c",
		"printf '"+config+"' > /tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile --adapter caddyfile").Output()
	if err != nil {
		t.Skipf("docker run: %v", err)
	}
	id := strings.TrimSpace(string(raw))
	t.Cleanup(func() { _ = exec.Command("docker", "rm", "-f", id).Run() })
	send := `for i in $(seq 1 900); do wget -q -O /dev/null --header 'Authorization: Bearer s3cret' ` +
		`--header 'X-Api-Key: s3cret' --header 'Accept-Language: ro' "http://127.0.0.1/p/$i?n=$i" || exit 1; done`
	var sent []byte
	for range 50 {
		if sent, err = exec.CommandContext(ctx, "docker", "exec", id, "sh", "-c",
			"wget -q -O /dev/null http://127.0.0.1/up").CombinedOutput(); err == nil {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	if err != nil {
		t.Fatalf("caddy never answered: %v\n%s", err, sent)
	}
	if out, err := exec.CommandContext(ctx, "docker", "exec", id, "sh", "-c", send).CombinedOutput(); err != nil {
		t.Fatalf("send: %v\n%s", err, out)
	}

	reader := &caddyAccessLog{edge: dockerCaddy{ID: id}, path: file}
	var entries []accesslog.Entry
	if _, _, _, err := reader.Read(ctx, "", 0, 8<<20, func(line string) {
		if e, ok := accesslog.Parse(line); ok && strings.HasPrefix(e.Path, "/p/") {
			entries = append(entries, e)
		}
	}); err != nil || len(entries) != 900 {
		t.Fatalf("read %d entries: %v", len(entries), err)
	}
	store := accesslog.NewStore(func(context.Context, string) (accesslog.Reader, accesslog.Facts, error) {
		return reader, accesslog.Facts{}, nil
	})
	for _, i := range []int{0, 1, 431, 898, 899} {
		e := entries[i]
		start := time.Now()
		detail, found, err := store.Lookup(ctx, "r", accesslog.Sought{
			At: e.At(), Method: e.Method, Path: e.Path, Query: e.Query, RemoteIP: e.RemoteIP, Status: e.Status,
		})
		if err != nil || !found {
			t.Fatalf("request %d: found %v, err %v", i, found, err)
		}
		t.Logf("request %d found in %s", i, time.Since(start).Round(time.Millisecond))
		shown := map[string]string{}
		for _, h := range detail.RequestHeaders {
			shown[h.Name] = h.Value
		}
		if shown["Authorization"] != "hidden" || shown["X-Api-Key"] != "hidden" || shown["Accept-Language"] != "ro" {
			t.Fatalf("headers = %v", shown)
		}
		if strings.Contains(detail.Raw, "s3cret") || detail.PeerPort == "" || len(detail.ResponseHeaders) == 0 ||
			!strings.Contains(detail.Raw, e.Path) {
			t.Fatalf("detail = %+v", detail)
		}
	}
}

// A route written before request recording existed gets the block from the
// lifecycle worker, and comes out exactly as activation would have written it.
func TestWithAccessLogUpgradesARouteWrittenBeforeRecording(t *testing.T) {
	route := DeploymentRoute{Name: "just-dashboard-env-6.conf", Domains: []string{"lampino.example.test"}, TLS: true}
	before, err := renderDockerCaddyRoute(route, "http://10.0.5.2:3000")
	if err != nil {
		t.Fatal(err)
	}
	before += dockerCaddyTarget{ContainerID: strings.Repeat("b", 64), Network: "jd-net", Port: "3000", Address: "10.0.5.2"}.metadata()
	if hasAccessLog(before) {
		t.Fatal("the fixture must be a route without recording")
	}

	upgraded, changed, err := withAccessLog(route.Name, before)
	if err != nil || !changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	route.AccessLog = true
	want, _ := renderDockerCaddyRoute(route, "http://10.0.5.2:3000")
	want += dockerCaddyTarget{ContainerID: strings.Repeat("b", 64), Network: "jd-net", Port: "3000", Address: "10.0.5.2"}.metadata()
	if upgraded != want {
		t.Fatalf("an upgraded route must be byte-identical to a freshly activated one:\n--- upgraded\n%s\n--- want\n%s", upgraded, want)
	}
	// The next pass still reads the target out of it, and sees it recorded.
	if _, ok := parseDockerCaddyTarget(upgraded); !ok {
		t.Fatal("the target metadata must survive the upgrade")
	}
	if !hasAccessLog(upgraded) {
		t.Fatal("the upgraded route must read as recording")
	}
	again, changed, _ := withAccessLog(route.Name, upgraded)
	if changed || again != upgraded {
		t.Fatal("upgrading twice must change nothing")
	}
}

func TestWithAccessLogKeepsCredentialsAndCertificates(t *testing.T) {
	route := DeploymentRoute{
		Name: "just-dashboard-env-9.conf", Domains: []string{"a.example.test"}, TLS: true,
		BasicAuth: []BasicAuthUser{{Username: "ops", Hash: "$2a$10$" + strings.Repeat("a", 53)}},
	}
	before, err := renderDockerCaddyRoute(route, "http://10.0.0.4:8080")
	if err != nil {
		t.Fatal(err)
	}
	upgraded, changed, err := withAccessLog(route.Name, before)
	if err != nil || !changed {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	for _, keep := range []string{"  basic_auth {", "    ops $2a$10$", `reverse_proxy "http://10.0.0.4:8080"`} {
		if !strings.Contains(upgraded, keep) {
			t.Fatalf("%q was lost in the upgrade:\n%s", keep, upgraded)
		}
	}
	route.AccessLog = true
	want, _ := renderDockerCaddyRoute(route, "http://10.0.0.4:8080")
	if upgraded != want {
		t.Fatalf("upgrade differs from activation:\n%s\n---\n%s", upgraded, want)
	}
}

func TestWithAccessLogRefusesWhatItDidNotWrite(t *testing.T) {
	for _, content := range []string{
		"example.test {\n  reverse_proxy localhost:3000\n}\n",
		"",
		"# Managed by Just Dashboard\nno site block here\n",
	} {
		if _, changed, err := withAccessLog("just-dashboard-env-1.conf", content); err == nil || changed {
			t.Fatalf("%q was upgraded: changed=%v err=%v", content, changed, err)
		}
	}
	// An unsafe name never becomes a path Caddy is pointed at, even here.
	if _, _, err := withAccessLog("../../x.conf", "# Managed by Just Dashboard\nh {\n}\n"); err == nil {
		t.Fatal("an unsafe route name must be refused")
	}
}
