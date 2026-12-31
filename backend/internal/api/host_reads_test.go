package api

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Only a plain GET is answered from a run another request began: a change asks
// the server itself, and so does a stream, whose every reading is its own.
func TestOnlyAPlainReadSharesHostCommands(t *testing.T) {
	for _, c := range []struct {
		method, upgrade string
		shares          bool
	}{
		{http.MethodGet, "", true},
		{http.MethodGet, "websocket", false},
		{http.MethodPost, "", false},
		{http.MethodPut, "", false},
		{http.MethodDelete, "", false},
	} {
		// With the mark on it already, as one handler calling another gives it.
		for _, marked := range []bool{false, true} {
			r := httptest.NewRequest(c.method, "/api/v1/firewall/", nil)
			if c.upgrade != "" {
				r.Header.Set("Upgrade", c.upgrade)
			}
			if marked {
				r = r.WithContext(hostexec.WithSharedReads(r.Context()))
			}
			called := false
			shareHostReads(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				called = true
				if got := hostexec.SharesReads(r.Context()); got != c.shares {
					t.Errorf("%s %s, marked %t: shares %t", c.method, c.upgrade, marked, got)
				}
			})).ServeHTTP(httptest.NewRecorder(), r)
			if !called {
				t.Errorf("%s %s: not handled", c.method, c.upgrade)
			}
		}
	}
}
