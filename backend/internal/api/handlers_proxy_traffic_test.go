package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
)

// scope=all reads every error log, so it takes no site, and a scope this
// does not know is refused rather than read as the main log.
func TestSiteErrorsRefusesAScopeItCannotRead(t *testing.T) {
	s := &Server{}
	for _, query := range []string{"scope=all&site=shop", "scope=main", "scope=everything&window=1h"} {
		req := httptest.NewRequest(http.MethodGet, "/proxy/errors?"+query, nil)
		err := s.handleSiteErrors(httptest.NewRecorder(), req)
		var api *httpx.APIError
		if !errors.As(err, &api) || api.Status != http.StatusBadRequest {
			t.Fatalf("%s: err = %v", query, err)
		}
	}
}

// scope=all over the route answers one report of nginx's main log and every
// site's own: its scope, each group stamped with the site whose log it came
// from, and every file it read listed, nginx's main one first.
func TestSiteErrorsReadsEveryLogOverTheRoute(t *testing.T) {
	s := testServer(t)
	nginx := t.TempDir()
	s.Cfg.NginxDir = nginx
	s.initModules()
	logs := t.TempDir()
	t.Cleanup(proxysvc.UseNginxLogRootForTest(logs))
	s.modules.proxy.UseEffectiveConfigForTest([]proxysvc.ConfigFile{{
		Path:    filepath.Join(nginx, "nginx.conf"),
		Content: fmt.Sprintf("http {\n    error_log %s/error.log;\n}\n", logs),
	}})
	if err := os.MkdirAll(filepath.Join(nginx, "sites-available"), 0o755); err != nil {
		t.Fatal(err)
	}
	refused := func(server string) string {
		return fmt.Sprintf(`%s [error] 1234#1234: *7 connect() failed (111: Connection refused) while connecting to upstream, client: 203.0.113.9, server: %s, request: "GET / HTTP/1.1", upstream: "http://127.0.0.1:3000/", host: "%s"`,
			time.Now().Add(-time.Minute).Format("2006/01/02 15:04:05"), server, server)
	}
	shopLog := filepath.Join(logs, "shop.error.log")
	writeLog(t, filepath.Join(logs, "error.log"), refused("plain.example.com"))
	writeLog(t, shopLog, refused("shop.example.com"), refused("shop.example.com"))
	if err := os.WriteFile(filepath.Join(nginx, "sites-available", "shop"),
		[]byte("server {\n    listen 80;\n    server_name shop.example.com;\n    error_log "+shopLog+";\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "errors-reader", auth.RoleReadOnly)}
	got := decode[proxysvc.ErrorReport](t, reader.do("GET", "/api/v1/proxy/errors?scope=all&window=1h", "", nil))
	if got.Scope != "all" || got.Lines != 3 || !got.Complete || !got.Exists {
		t.Fatalf("report = %+v", got)
	}
	if len(got.Groups) != 2 || got.Groups[0].Site != "shop" || got.Groups[0].Count != 2 || got.Groups[1].Site != "" {
		t.Fatalf("groups = %+v", got.Groups)
	}
	if len(got.Sources) != 2 || got.Sources[0].Site != "" || got.Sources[0].Path != filepath.Join(logs, "error.log") ||
		got.Sources[1].Site != "shop" || got.Sources[1].Path != shopLog || got.Sources[1].Lines != 2 {
		t.Fatalf("sources = %+v", got.Sources)
	}
}
