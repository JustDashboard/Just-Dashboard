package api

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink/hubstub"
	"golang.org/x/sys/unix"
)

func TestHubScriptSourceBoundary(t *testing.T) {
	for _, tc := range []string{"regular", "over limit", "wrong owner", "symlink", "hard link", "writable", "directory", "symlink parent", "writable parent", "fifo", "bidi", "invalid utf8", "NUL", "bad id", "empty"} {
		t.Run(tc, func(t *testing.T) {
			etc := t.TempDir()
			if err := os.Chmod(etc, 0700); err != nil {
				t.Fatal(err)
			}
			uid := uint32(os.Getuid())
			dir := filepath.Join(etc, "just-dashboard", "hub-scripts")
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			file := filepath.Join(dir, "weekly-check.sh")
			src := "printf 'local-only\\n'\n"
			var err error
			switch tc {
			case "over limit":
				src = strings.Repeat("a", 65537)
			case "wrong owner":
				uid++
			case "bidi":
				src += "\u202e"
			case "invalid utf8":
				src += "\xff"
			case "NUL":
				src += "\x00"
			case "bad id":
				file = filepath.Join(dir, "-invalid.sh")
			case "empty":
				src = ""
			}
			if err = os.WriteFile(file, []byte(src), 0600); err != nil {
				t.Fatal(err)
			}
			switch tc {
			case "symlink":
				err = os.Symlink(file, filepath.Join(dir, "other.sh"))
			case "hard link":
				err = os.Link(file, filepath.Join(dir, "other"))
			case "writable":
				err = os.Chmod(file, 0660)
			case "directory":
				err = os.Mkdir(filepath.Join(dir, "other.sh"), 0700)
			case "symlink parent":
				if err = os.Rename(dir, dir+".old"); err == nil {
					err = os.Symlink(dir+".old", dir)
				}
			case "writable parent":
				err = os.Chmod(filepath.Dir(dir), 0770)
			case "fifo":
				err = unix.Mkfifo(filepath.Join(dir, "pipe.sh"), 0600)
			}
			if err != nil {
				t.Fatal(err)
			}
			got, err := readHubScripts(etc, uid)
			if tc == "regular" {
				if err != nil || len(got) != 1 || got[0].ID != "weekly-check" || got[0].Source != src || got[0].Stamp == "" {
					t.Fatalf("read %v: %v", got, err)
				}
			} else if err == nil || len(got) > 0 {
				t.Fatalf("accepted %s: %+v", tc, got)
			}
		})
	}
}

func TestHubScriptsRequireTheOriginalAdministratorsLocalSession(t *testing.T) {
	s, hub, owner := hubServer(t, true)
	origin, err := hublink.ParseTestOrigin(hub.URL)
	if err != nil {
		t.Fatal(err)
	}
	host := s.hubScripts()
	host.Files = func() ([]hublink.ScriptFile, error) {
		return []hublink.ScriptFile{{ID: "check", Source: "echo local-only", Stamp: "fixed"}}, nil
	}
	s.modules.hubLink = hublink.New(hublink.Options{Store: s.Store, Sealer: s.Sealer, Audit: s.Audit, Enabled: true, TestOrigin: origin, Host: newAccountHost(s), Tailnet: stubTailnet{}, WhoIs: stubWhoIs{}, Scripts: host})
	owner.h = s.Routes()
	const base = "/api/v1/dashboard/hub"
	const toggle = base + "/capabilities/script.run"
	const list = base + "/scripts?serverId=" + hubstub.ServerID
	const item = base + "/scripts/check"
	const on = `{"on":true}`
	ctx := t.Context()
	if w := owner.do(http.MethodPost, base, `{"url":"`+hub.URL+`","scope":"maintain"}`, nil); w.Code != 200 {
		t.Fatal(w.Body)
	}
	hub.Approve()
	if _, err := s.modules.hubLink.Poll(ctx); err != nil {
		t.Fatal(err)
	}
	if w := owner.do(http.MethodGet, list, "", nil); w.Code != 409 {
		t.Fatalf("read before enabling: %s", w.Body)
	}
	w := owner.do(http.MethodPut, toggle, on, nil)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"canManageScripts":true`) || strings.Contains(w.Body.String(), "local-only") {
		t.Fatalf("toggle: %d %s", w.Code, w.Body)
	}
	var got hublink.ScriptList
	w = owner.do(http.MethodGet, list, "", nil)
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(w.Body.Bytes(), &got) != nil || len(got.Scripts) != 1 || got.Scripts[0].Source != "echo local-only" || got.Identity == "" || got.Limits == "" {
		t.Fatalf("review: %d %s", w.Code, w.Body)
	}
	ref := got.Scripts[0].ScriptRef
	body := func(approve bool) string {
		return fmt.Sprintf(`{"serverId":%q,"revision":%q,"approved":%t}`, got.ServerID, ref.Revision, approve)
	}
	remove := item + "?serverId=" + got.ServerID + "&revision=" + ref.Revision
	user, err := s.Auth.UserByID(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	_, key, err := s.Auth.CreateAPIToken(ctx, user, "test", auth.RoleAdmin, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	for _, who := range []struct {
		c       *client
		headers map[string]string
	}{
		{&client{t: t, h: s.Routes(), cookie: signInAs(t, s, "second", auth.RoleAdmin)}, nil},
		{&client{t: t, h: s.Routes(), cookie: signInAs(t, s, "limited", auth.RoleLimited)}, nil},
		{&client{t: t, h: s.Routes()}, map[string]string{"Authorization": "Bearer " + key}},
	} {
		if w := who.c.do(http.MethodGet, base, "", who.headers); strings.Contains(w.Body.String(), "canManageScripts") || strings.Contains(w.Body.String(), "local-only") {
			t.Fatalf("owner status leaked: %s", w.Body)
		}
		for _, req := range [][3]string{{"PUT", toggle, on}, {"GET", list, ""}, {"PUT", item, body(false)}, {"PUT", item, body(true)}, {"DELETE", remove, ""}} {
			if w := who.c.do(req[0], req[1], req[2], who.headers); w.Code != 403 {
				t.Fatalf("%s: %d %s", req[0], w.Code, w.Body)
			}
		}
	}
	for _, p := range []*httpx.Principal{{Kind: "session", User: user, Role: auth.RoleAdmin, HubSession: true}, {Kind: "session", User: user, Role: auth.RoleAdmin, Assistant: true}} {
		if localScriptOwner(p) {
			t.Fatal("delegated request treated as the owner")
		}
	}
	if w := owner.do(http.MethodPut, item, body(true), nil); w.Code != 409 {
		t.Fatalf("approved unsaved script: %d", w.Code)
	}
	if w := owner.do(http.MethodPut, item, strings.TrimSuffix(body(false), "}")+`,"source":"never"}`, nil); w.Code != 400 {
		t.Fatalf("accepted script text: %d", w.Code)
	}
	for _, approve := range []bool{false, true} {
		if w := owner.do(http.MethodPut, item, body(approve), nil); w.Code != 204 {
			t.Fatalf("save: %d %s", w.Code, w.Body)
		}
		w = owner.do(http.MethodGet, list, "", nil)
		if json.Unmarshal(w.Body.Bytes(), &got) != nil || !got.Scripts[0].Saved || got.Scripts[0].Approved != approve {
			t.Fatalf("saved: %s", w.Body)
		}
	}
	if w := owner.do(http.MethodDelete, remove, "", nil); w.Code != 204 {
		t.Fatalf("revoke: %d %s", w.Code, w.Body)
	}
	for _, action := range []string{"save", "approve", "revoke"} {
		row := lastAudit(t, s, "hub.script."+action)
		if !row.Success || row.Target != ref.ID || row.Username != user.Username || strings.Contains(fmt.Sprint(row.Detail), "local-only") {
			t.Fatalf("audit: %+v", row)
		}
	}
}

// Run explicitly on a systemd test host. The script only checks its own
// transient service. A manager that cannot enforce the policy must fail.
func TestLiveHubScriptIsolation(t *testing.T) {
	if os.Getenv("JD_LIVE_HUB_SCRIPT") != "1" {
		t.Skip("set JD_LIVE_HUB_SCRIPT=1 on a systemd host as root")
	}
	t.Setenv("JD_HUB_SCRIPT_TEST_SECRET", "must stay in the parent")
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	for _, tc := range []struct {
		src string
		ok  bool
	}{
		{`test "$(id -u)" -ne 0 && test ! -w /etc && test ! -r /run/docker.sock && test -z "$JD_HUB_SCRIPT_TEST_SECRET" && test "$PATH" = /usr/bin:/bin`, true},
		{"exit 19", false},
	} {
		var unit hublink.ScriptUnit
		rand.Read(unit[:])
		wait, err := launchHubScript(ctx, unit, tc.src+"\n")
		if err != nil {
			t.Fatal(err)
		}
		if err = wait(); (err == nil) != tc.ok {
			t.Fatalf("isolated run: %v", err)
		}
	}

	// Cancelling the systemd-run client alone would orphan the service.
	var unit hublink.ScriptUnit
	rand.Read(unit[:])
	run, stop := context.WithCancel(ctx)
	defer stop()
	wait, err := launchHubScript(run, unit, "sleep 60\n")
	if err != nil {
		t.Fatal(err)
	}
	active := func() bool {
		return hostexec.CommandOnHost(ctx, "/usr/bin/systemctl", "is-active", "--quiet", scriptUnitName(unit)).Run() == nil
	}
	for !active() {
		if ctx.Err() != nil {
			_ = wait()
			t.Fatal("service never became active")
		}
		time.Sleep(100 * time.Millisecond)
	}
	stop()
	if err := wait(); err != context.Canceled || active() {
		t.Fatalf("cancellation left a service or unexpected result: %v", err)
	}
}
