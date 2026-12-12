package api

import (
	"errors"
	"fmt"
	"net/http"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/linuxusers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// A name tried that is an account here is marked; of those, one whose shell
// refuses a login is marked as such, since a right guess opens nothing. The
// cached summary the marks are taken from is left as it was.
func TestLoginsMarkTriedAccounts(t *testing.T) {
	shells := map[string]string{"deploy": "/bin/bash", "www-data": "/usr/sbin/nologin", "sync": "/bin/false", "legacy": ""}
	lookup := func(name string) (*linuxusers.User, error) {
		shell, ok := shells[name]
		if !ok {
			return nil, errors.New("no such account")
		}
		return &linuxusers.User{Username: name, Shell: shell}, nil
	}
	cached := []netsec.TriedAccount{{User: "deploy"}, {User: "www-data"}, {User: "sync"}, {User: "legacy"}, {User: "admin"}}
	got := markTriedAccounts(cached, lookup)
	want := map[string][2]bool{ // exists, noLogin
		"deploy": {true, false}, "www-data": {true, true}, "sync": {true, true}, "legacy": {true, false}, "admin": {false, false},
	}
	for _, acc := range got {
		if w := want[acc.User]; acc.Exists != w[0] || acc.NoLogin != w[1] {
			t.Errorf("%s: exists %v noLogin %v, want %v", acc.User, acc.Exists, acc.NoLogin, w)
		}
	}
	for _, acc := range cached {
		if acc.Exists || acc.NoLogin {
			t.Errorf("the cached summary was marked: %+v", acc)
		}
	}
}

// A session not ended answers the same from the Logins page and an account's
// page: gone already is 404, the dashboard's own and one still open are 409,
// each with its own code; neither is reported as ended.
func TestLoginsDisconnectRefusal(t *testing.T) {
	cases := []struct {
		err    error
		status int
		code   string
	}{
		{fmt.Errorf("%w (4242)", netsec.ErrSessionNotFound), http.StatusNotFound, "session_not_found"},
		{netsec.ErrSessionHoldsDashboard, http.StatusConflict, "session_holds_dashboard"},
		{netsec.ErrSessionStillOpen, http.StatusConflict, "session_still_open"},
	}
	for _, c := range cases {
		var api *httpx.APIError
		if !errors.As(disconnectRefusal(c.err), &api) || api.Status != c.status || api.Code != c.code {
			t.Errorf("%v: %+v, want %d %s", c.err, api, c.status, c.code)
		}
	}
}
