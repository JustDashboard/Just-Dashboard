package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

func TestComposeLegacyClientsKeepPortRecoveryFailures(t *testing.T) {
	for _, conflict := range []bool{true, false} {
		diagnostic := "read Compose ports after bind conflict"
		message := "ordinary command failure"
		if conflict {
			message = "port is already allocated"
		}
		t.Run(message, func(t *testing.T) {
			root := t.TempDir()
			fakeDockerOnPath(t)
			path := filepath.Join(filepath.SplitList(os.Getenv("PATH"))[0], "docker")
			script := "#!/bin/sh\ncase \" $* \" in *' config --format json '*) exit 2;; esac\necho '" + message + "' >&2\nexit 7\n"
			if err := os.WriteFile(path, []byte(script), 0755); err != nil {
				t.Fatal(err)
			}
			_, r := ownStackRouter(t, root, func(s *Server) []ownStackContainer { return dashboardAndShop(t, s, root, "just-dashboard") })
			rec := gwDo(r, http.MethodPost, "/docker/stacks/shop/restart", "")
			var result dockerx.ComposeResult
			if rec.Code != http.StatusBadGateway || json.Unmarshal(rec.Body.Bytes(), &result) != nil || result.ExitCode != 7 ||
				!strings.Contains(result.Output, message) || strings.Contains(result.Output, diagnostic) != conflict || strings.Contains(result.Output, "exited with status") {
				t.Fatalf("synchronous result: %d %s", rec.Code, rec.Body)
			}
			srv := httptest.NewServer(r)
			defer srv.Close()
			conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/docker/stacks/shop/run?action=restart", nil)
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			conn.SetReadDeadline(time.Now().Add(5 * time.Second))
			for {
				var frame struct {
					Type, Error string
					Data        json.RawMessage
				}
				if err := conn.ReadJSON(&frame); err != nil {
					t.Fatal(err)
				}
				if frame.Type == "job" || frame.Type == "output" {
					continue
				}
				if conflict {
					if frame.Type != "error" || !strings.Contains(frame.Error, diagnostic) {
						t.Fatalf("expected a recovery error, got %+v", frame)
					}
				} else {
					var done struct{ ExitCode int }
					if frame.Type != "done" || json.Unmarshal(frame.Data, &done) != nil || done.ExitCode != 7 {
						t.Fatalf("expected the original exit code, got %+v", frame)
					}
				}
				break
			}
		})
	}
}
