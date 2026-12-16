package proxysvc

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func sleepingRoute() DeploymentRoute {
	route := pagesRoute()
	route.Sleep = &DeploymentSleep{HoldSeconds: 30}
	return route
}

// On nginx the application's address is chosen at server level, after the
// maintenance switch and before every check, and the location forwards
// through it: while the sleeping switch is there nothing is sent to an
// address the stopped container may since have lost. A refusal at once, or
// the application not answering, is handed to @jd_wake, which asks the
// dashboard and then sends the request on as it came.
func TestSleepingRouteOnNginx(t *testing.T) {
	route := sleepingRoute()
	content := mustRender(t, deploymentSiteSpec(route, ""))
	ident := NginxIdent(route.Name)
	if hasOverlongVar(content) {
		ident = NginxVarIdent(route.Name)
	}
	pages := "/etc/nginx/jd-pages/just-dashboard-env-9.conf"
	for _, want := range []string{
		"    set $" + ident + "_up 127.0.0.1:32123;\n" +
			"    if (-f " + pages + "/sleeping.on) {\n" +
			"        set $" + ident + "_up unix:" + pages + "/asleep.sock;\n    }\n",
		"    location / {\n        proxy_pass http://$" + ident + "_up;\n",
		"        recursive_error_pages on;\n        error_page 502 504 = @jd_wake;\n        error_page 404 /__jd/404.html;\n    }\n",
		"    location @jd_wake {\n",
		"        auth_request /__jd/wake;\n",
		"        proxy_pass http://127.0.0.1:32123;\n",
		"        error_page 401 502 504 =503 /__jd/waking.html;\n",
		"        error_page 403 500 = @jd_down;\n",
		"    location @jd_down {\n        return 502;\n    }\n",
		"        proxy_pass http://unix:/run/just-dashboard/wake.sock:/wake/just-dashboard-env-9.conf;\n",
		"        proxy_pass_request_headers off;\n",
		"        proxy_read_timeout 40s;\n",
		"        alias " + pages + "/waking.html;\n        add_header Retry-After 5 always;\n",
	} {
		if !strings.Contains(content, want) {
			t.Fatalf("sleeping nginx route is missing %q:\n%s", want, content)
		}
	}
	if strings.Index(content, "maintenance.on") > strings.Index(content, "sleeping.on") {
		t.Fatalf("the sleeping switch is read before maintenance:\n%s", content)
	}
	// The Proxy page reads the route back as the site it serves: its own
	// address, its pages, and none of the wake's locations as the
	// operator's.
	parsed, _ := ParseSiteSpec(route.Name, content)
	if parsed == nil || parsed.Upstream != "http://127.0.0.1:32123" || len(parsed.Locations) != 0 ||
		parsed.Maintenance == nil || parsed.Maintenance.RetryAfter != 120 || len(parsed.ErrorPages) != 2 {
		t.Fatalf("parsed = %+v", parsed)
	}
	// A route without sleep has none of it.
	plain := mustRender(t, deploymentSiteSpec(pagesRoute(), ""))
	for _, absent := range []string{"sleeping.on", "@jd_wake", "/__jd/wake", "waking.html", "_up "} {
		if strings.Contains(plain, absent) {
			t.Fatalf("a route that never sleeps carries %q:\n%s", absent, plain)
		}
	}
}

// A route that signs in keeps the sign-in's redirect where the location
// names error pages of its own, and the wake keeps the visitor's identity:
// it sets a variable of its own, so the sign-in's are not read again from
// the wake's answer.
func TestSleepingRouteKeepsTheSignIn(t *testing.T) {
	route := sleepingRoute()
	route.InterceptErrors = false
	route.ForwardAuth = &SiteForwardAuth{Provider: "authelia", Verify: "http://127.0.0.1:9091/api/verify", SignIn: "https://auth.example.test/"}
	content := mustRender(t, deploymentSiteSpec(route, ""))
	main := content[strings.Index(content, "    location / {"):]
	main = main[:strings.Index(main, "\n    }\n")]
	if !strings.Contains(main, "error_page 401 =302 https://auth.example.test/?rd=") {
		t.Fatalf("the application's location lost the sign-in's redirect:\n%s", main)
	}
	wake := content[strings.Index(content, "    location @jd_wake {"):]
	wake = wake[:strings.Index(wake, "\n    }\n")]
	if !strings.Contains(wake, "auth_request_set $") || strings.Contains(wake, "=302") {
		t.Fatalf("the wake location = \n%s", wake)
	}
	if !strings.Contains(content, "proxy_set_header Remote-User") {
		t.Fatalf("the visitor's identity is not sent on:\n%s", content)
	}
}

// On Caddy the switch sits in the route block after the fence, maintenance
// and the sign-in, and the application's errors are woken ahead of its
// pages — but only an error from the application itself, which is what the
// jd_app mark says: an auth server that does not answer is a 502 too.
func TestSleepingRouteOnCaddy(t *testing.T) {
	route := sleepingRoute()
	route.InterceptErrors = false
	route.AllowFrom = []string{"203.0.113.0/24"}
	route.ForwardAuth = &SiteForwardAuth{Provider: "authelia", Verify: "http://172.18.0.9:9091/api/verify", SignIn: "https://auth.example.test/"}
	content, err := renderDockerCaddyRoute(route, "http://172.18.0.5:8080")
	if err != nil {
		t.Fatal(err)
	}
	pages := "/config/just-dashboard/pages/just-dashboard-env-9"
	order := []string{
		"@outside not remote_ip 203.0.113.0/24",
		"@jd_maintenance {",
		"forward_auth \"http://172.18.0.9:9091\" {",
		"@jd_asleep file {\n      root " + pages + "\n      try_files /sleeping.on\n    }\n",
		"      reverse_proxy unix//config/just-dashboard/wake/wake.sock {\n",
		"        rewrite \"/wake/just-dashboard-env-9.conf\"\n",
		"          vars jd_wake_upstream {rp.header.X-Jd-Upstream}\n",
		"      reverse_proxy {vars.jd_wake_upstream} {\n        lb_try_duration 5s\n",
		"    vars jd_app 1\n    reverse_proxy \"http://172.18.0.5:8080\" {\n      transport http {\n        dial_timeout 1s\n      }\n    }\n",
		"  handle_errors {\n    @jd_wake {\n      expression `{err.status_code} in [502, 504]`\n      vars jd_app 1\n    }\n",
		"    @jd_page expression `{err.status_code} in [404, 502]`\n",
	}
	at := 0
	for _, want := range order {
		index := strings.Index(content[at:], want)
		if index < 0 {
			t.Fatalf("Caddy route is missing %q after byte %d:\n%s", want, at, content)
		}
		at += index + len(want)
	}
	for _, want := range []string{
		"          rewrite * /waking.html\n",
		"          rewrite * /502.html\n          file_server {\n            status 502\n",
		"        header_up -Cookie\n        header_up -Authorization\n",
	} {
		if !strings.Contains(content, want) {
			t.Fatalf("Caddy route is missing %q:\n%s", want, content)
		}
	}
	// No 502 page of its own: Caddy's 502, as the route would have given.
	route.ErrorPages = nil
	content, err = renderDockerCaddyRoute(route, "http://172.18.0.5:8080")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(content, "respond \"Bad Gateway\" 502") || strings.Contains(content, "@jd_page") ||
		!strings.Contains(content, "  handle_errors {\n    @jd_wake {") {
		t.Fatalf("Caddy route without pages:\n%s", content)
	}
	// And a route that never sleeps is what it was.
	plain, err := renderDockerCaddyRoute(pagesRoute(), "http://172.18.0.5:8080")
	if err != nil {
		t.Fatal(err)
	}
	for _, absent := range []string{"sleeping.on", "jd_app", "wake.sock", "waking"} {
		if strings.Contains(plain, absent) {
			t.Fatalf("a route that never sleeps carries %q:\n%s", absent, plain)
		}
	}
}

func TestSleepingRouteValidation(t *testing.T) {
	route := sleepingRoute()
	for _, hold := range []int{0, -1, MaxWakeHold + 1} {
		route.Sleep.HoldSeconds = hold
		if err := validateDeploymentRules(route); err == nil {
			t.Errorf("hold %d was accepted", hold)
		}
	}
	route.Sleep.HoldSeconds = 30
	route.Upstream = "http://app.internal:8080"
	if err := validateDeploymentRules(route); err == nil {
		t.Error("a sleeping route forwarding to a name was accepted")
	}
	route = sleepingRoute()
	route.Name = "elsewhere.conf"
	if err := validateDeploymentRules(route); err == nil {
		t.Error("a sleeping route under another name was accepted")
	}
}

// The switch on nginx: refused for a route that would not wake the
// application, written with the waking page beside it, read back with when
// it was turned on, and cleared whatever the route is.
func TestSleepingSwitchOnNginx(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"sites-available", "sites-enabled"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	service := New(root, filepath.Join(root, "Caddyfile")).WithWakeSocketDir(filepath.Join(root, "run"))
	ctx := context.Background()
	route := sleepingRoute()
	if _, err := service.SetDeploymentSleeping(ctx, route.Name, true); err != ErrSleepUnready {
		t.Fatalf("switching on a route that is not there = %v", err)
	}
	plain := mustRender(t, service.deploymentSpec(pagesRoute()))
	if err := os.WriteFile(filepath.Join(root, "sites-available", route.Name), []byte(plain), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := service.SetDeploymentSleeping(ctx, route.Name, true); err != ErrSleepUnready {
		t.Fatalf("switching on a route without the wake = %v", err)
	}
	content := mustRender(t, service.deploymentSpec(route))
	if !strings.Contains(content, "proxy_pass http://unix:"+filepath.Join(root, "run", "wake.sock")+":/wake/") {
		t.Fatalf("the route does not ask this host's socket:\n%s", content)
	}
	if err := os.WriteFile(filepath.Join(root, "sites-available", route.Name), []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
	state, err := service.SetDeploymentSleeping(ctx, route.Name, true)
	if err != nil || !state.Ready || !state.On || state.Since == nil || state.Driver != "nginx" {
		t.Fatalf("switched on = %+v, %v", state, err)
	}
	waking, _ := ShippedSitePage("waking")
	if got, err := os.ReadFile(filepath.Join(service.SitePagesDir(route.Name), "waking.html")); err != nil || string(got) != waking {
		t.Fatalf("waking page = %q, %v", got, err)
	}
	if !strings.Contains(waking, `http-equiv="refresh"`) {
		t.Fatal("the shipped waking page does not try again by itself")
	}
	state, err = service.SetDeploymentSleeping(ctx, route.Name, false)
	if err != nil || state.On {
		t.Fatalf("switched off = %+v, %v", state, err)
	}
	if _, err := os.Stat(filepath.Join(service.SitePagesDir(route.Name), "sleeping.on")); !os.IsNotExist(err) {
		t.Fatalf("the switch file is still there: %v", err)
	}
	sockets, err := service.WakeSockets(ctx)
	if err != nil || len(sockets) != 1 || sockets[0].Proxy != "nginx" || sockets[0].Path != filepath.Join(root, "run", "wake.sock") {
		t.Fatalf("wake sockets = %+v, %v", sockets, err)
	}
}

// A route on the name the dashboard is reached by drops the dashboard's
// session cookie from what the application is sent; a request held for a
// wake is sent on without it too, on either proxy.
func TestSleepingRouteKeepsDroppingTheDashboardsCookies(t *testing.T) {
	route := sleepingRoute()
	route.DropCookies = DashboardCookies()
	content, err := renderDockerCaddyRoute(route, "http://172.18.0.5:8080")
	if err != nil {
		t.Fatal(err)
	}
	drop := strings.TrimSpace(strings.SplitN(caddyDropCookies("", route.DropCookies), "\n", 2)[0])
	retries := strings.Split(content, "reverse_proxy {vars.jd_wake_upstream} {\n")
	if len(retries) != 3 {
		t.Fatalf("want the woken request sent on in the asleep route and in handle_errors, got %d:\n%s", len(retries)-1, content)
	}
	for _, block := range retries[1:] {
		if !strings.HasPrefix(strings.TrimLeft(block, " "), drop) {
			t.Fatalf("a woken request keeps the dashboard's cookie:\n%s", content)
		}
	}
	nginx := mustRender(t, deploymentSiteSpec(route, ""))
	retry := nginx[strings.Index(nginx, "location @jd_wake {"):]
	retry = retry[:strings.Index(retry, "\n    }\n")]
	if !strings.Contains(retry, "proxy_set_header Cookie     $") {
		t.Fatalf("nginx's retry keeps the dashboard's cookie:\n%s", nginx)
	}
}

// A traced route keeps the trace on a request held for a wake: Caddy sets
// the header on the request before the asleep matcher, and nginx's @jd_wake
// is a location of the route, which sends it like every other.
func TestSleepingRouteKeepsItsTrace(t *testing.T) {
	route := sleepingRoute()
	route.Trace = true
	content, err := renderDockerCaddyRoute(route, "http://172.18.0.5:8080")
	if err != nil {
		t.Fatal(err)
	}
	header, asleep := strings.Index(content, "request_header Traceparent"), strings.Index(content, "@jd_asleep file")
	if header < 0 || asleep < 0 || header > asleep {
		t.Fatalf("the trace is set after the wake, or not at all:\n%s", content)
	}
	nginx := mustRender(t, deploymentSiteSpec(route, ""))
	wake := nginx[strings.Index(nginx, "location @jd_wake {"):]
	wake = wake[:strings.Index(wake, "\n    }\n")]
	if !strings.Contains(wake, "proxy_set_header traceparent") {
		t.Fatalf("nginx's retry drops the trace:\n%s", nginx)
	}
}

func TestMigrateNginxWakeKeepsTheLiveRoute(t *testing.T) {
	service, root := provenSites(t)
	route := sleepingRoute()
	service.WithWakeSocketDir(filepath.Join(root, "jd-wake"))
	before := mustRender(t, service.deploymentSpec(route)) + "# Keep this operator edit.\n"
	path := filepath.Join(root, "sites-available", route.Name)
	if err := os.WriteFile(path, []byte(before), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, filepath.Join(root, "sites-enabled", route.Name)); err != nil {
		t.Fatal(err)
	}
	if _, err := service.SetDeploymentSleeping(t.Context(), route.Name, true); err != nil {
		t.Fatal(err)
	}
	service.WithWakeSocketDir("")
	if got, err := service.NginxRouteWake(route.Name); err != nil || got != service.LegacyWakeSocket() {
		t.Fatalf("prior socket = %q, %v", got, err)
	}
	onReload(t, root, "touch '"+root+"/reloaded'")
	loadingNginx(t, root, []int32{12, 13}, listens(80), 5, 6)
	if err := service.MigrateNginxWake(t.Context(), route.Name); err != nil {
		t.Fatal(err)
	}
	want := strings.ReplaceAll(before, service.LegacyWakeSocket(), "/run/just-dashboard/wake.sock")
	if got := mustRead(t, path); got != want {
		t.Fatalf("the migration changed more than the socket:\n%s", got)
	}
	if state, err := service.DeploymentSleeping(t.Context(), route.Name); err != nil || !state.Ready || !state.On {
		t.Fatalf("lost the switch: %+v, %v", state, err)
	}
}

func TestNginxWakeMigrationRequiresReload(t *testing.T) {
	service, root := provenSites(t)
	route := sleepingRoute()
	service.WithWakeSocketDir(filepath.Join(root, "jd-wake"))
	before := mustRender(t, service.deploymentSpec(route))
	path := filepath.Join(root, "sites-available", route.Name)
	if err := os.WriteFile(path, []byte(before), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, filepath.Join(root, "sites-enabled", route.Name)); err != nil {
		t.Fatal(err)
	}
	service.WithWakeSocketDir("")
	shortLoadWait(t)
	loadingNginx(t, root, []int32{10, 11}, listens(80), 5, 6)
	if err := service.MigrateNginxWake(t.Context(), route.Name); err == nil {
		t.Fatal("retired the old listener before nginx replaced its workers")
	}
}

func TestNginxWakeRequiresASafeSocketAndAnOwnedRoute(t *testing.T) {
	for _, path := range []string{"relative/wake.sock", "/run/../wake.sock", "/tmp/socket", "/run/$name/wake.sock", "/run/x;include/wake.sock", "/run/a b/wake.sock", "/run/" + strings.Repeat("x", 100) + "/wake.sock"} {
		if err := ValidateNginxWakeSocket(path); err == nil {
			t.Errorf("accepted unsafe nginx socket %q", path)
		}
	}
	service, root := provenSites(t)
	route := sleepingRoute()
	path := filepath.Join(root, "sites-available", route.Name)
	foreign := filepath.Join(root, "other")
	if err := os.WriteFile(foreign, []byte(mustRender(t, service.deploymentSpec(route))), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(foreign, path); err != nil {
		t.Fatal(err)
	}
	if _, err := service.NginxRouteWake(route.Name); err == nil {
		t.Fatal("accepted a substituted route")
	}
	if socket, err := nginxRouteWake(route.Name, "auth_request /__jd/wake;\n"+wakeLocation+"/tmp/x/wake.sock:/wake/"+route.Name+";\n"); err != nil || socket != "" {
		t.Fatalf("claimed a foreign route: %q, %v", socket, err)
	}
}

func TestMigrateNginxWakeFindsTheExactSiteUnderDifferentLinks(t *testing.T) {
	for _, alternate := range []bool{false, true} {
		service, root := provenSites(t)
		route := sleepingRoute()
		service.WithWakeSocketDir(filepath.Join(root, "jd-wake"))
		before := "# Operator note\n" + mustRender(t, service.deploymentSpec(route))
		path := filepath.Join(root, "sites-available", route.Name)
		if err := os.WriteFile(path, []byte(before), 0o644); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(root, "sites-enabled", route.Name)
		if alternate {
			link = filepath.Join(root, "sites-enabled", "010-app")
		}
		target := filepath.Join("..", "sites-available", route.Name)
		if err := os.Symlink(target, link); err != nil {
			t.Fatal(err)
		}
		// Keep a reference to the original symlink so the filesystem cannot
		// reuse its inode if a save or rollback removes it.
		original := filepath.Join(root, "original-link")
		if err := os.Link(link, original); err != nil {
			t.Fatal(err)
		}
		snapshot, err := service.SnapshotDeploymentRoute(t.Context(), route.Name)
		if err != nil {
			t.Fatal(err)
		}
		service.WithWakeSocketDir("")
		if got, err := service.NginxRouteWake(route.Name); err != nil || got != service.LegacyWakeSocket() {
			t.Fatalf("socket through %s = %s, %v", link, got, err)
		}
		onReload(t, root, "touch '"+root+"/reloaded'")
		loadingNginx(t, root, []int32{12, 13}, listens(80), 5, 6)
		if err := service.MigrateNginxWake(t.Context(), route.Name); err != nil {
			t.Fatal(err)
		}
		if got := mustRead(t, path); got != strings.ReplaceAll(before, service.LegacyWakeSocket(), service.nginxWakeSocket()) {
			t.Fatalf("did not preserve site at %s", link)
		}
		links := linksTo(filepath.Dir(link), path)
		if len(links) != 1 || links[0] != filepath.Base(link) {
			t.Fatalf("changed how the site is enabled: %v", links)
		}
		checkLink := func() {
			t.Helper()
			if got, err := os.Readlink(link); err != nil || got != target {
				t.Fatalf("changed relative link to %q: %v", got, err)
			}
			old, err := os.Lstat(original)
			if err != nil {
				t.Fatal(err)
			}
			if current, err := os.Lstat(link); err != nil || !os.SameFile(old, current) {
				t.Fatal("replaced the original enable link")
			}
		}
		checkLink()
		if err := service.RestoreDeploymentRoute(t.Context(), snapshot); err != nil {
			t.Fatal(err)
		}
		checkLink()
	}
}

func TestNginxWakeDoesNotGuessAtAnEditedRoute(t *testing.T) {
	s, root := provenSites(t)
	route := sleepingRoute()
	original := mustRender(t, s.deploymentSpec(route))
	path := filepath.Join(root, "sites-available", route.Name)
	link := filepath.Join(root, "sites-enabled", route.Name)
	if err := os.Symlink(path, link); err != nil {
		t.Fatal(err)
	}
	for _, edited := range []string{
		strings.Replace(original, wakeLocation, "  "+strings.TrimLeft(wakeLocation, " "), 1),
		strings.Replace(original, "auth_request "+wakeURI, "auth_request  "+wakeURI, 1),
		strings.Replace(original, managedMarker, "# custom", 1),
	} {
		if err := os.WriteFile(path, []byte(edited), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := s.NginxRouteWake(route.Name); err == nil {
			t.Fatal("ambiguous wake treated as absent")
		}
		if err := s.MigrateNginxWake(t.Context(), route.Name); err == nil || mustRead(t, path) != edited {
			t.Fatal("rewrote an unrecognised site")
		}
	}
	if err := os.Remove(link); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, "other.conf"), link); err != nil {
		t.Fatal(err)
	}
	if _, err := s.NginxRouteWake(route.Name); err == nil {
		t.Fatal("accepted another site's enable link")
	}
}

func TestNginxWakeChecksAllParentDirectories(t *testing.T) {
	s, root := provenSites(t)
	// A new temporary directory is private. Make the last directory
	// accessible and leave the parent private to exercise the full walk.
	if err := os.Chmod(root, 0o700); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "run")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	if s.nginxCanReachWake(filepath.Join(dir, "wake.sock")) {
		t.Fatal("worker cannot traverse a private ancestor")
	}
	if !s.nginxCanReachWake("/tmp/wake.sock") {
		t.Fatal("worker can traverse a public directory")
	}
}
