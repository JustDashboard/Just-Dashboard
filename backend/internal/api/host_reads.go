package api

import (
	"net/http"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// shareHostReads lets the reads a page opens with answer from one run of a
// command they all need (hostexec.WithSharedReads), and makes every other
// request drop what was kept: before its handler, which may read what it is
// about to change, before it is answered, since the page asks again the moment
// it has the answer, and once it is over, for work that went on after it.
//
// Each request still passes its own capability check first and is answered by
// its own handler: what is shared is what the server's tools print, never an
// answer. A stream takes no part, because its every reading is of its own
// moment. Neither that nor a change is trusted to come unmarked: a handler
// called by another one is given that one's context.
func shareHostReads(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method != http.MethodGet && r.Method != http.MethodHead:
			hostexec.ForgetReads()
			defer hostexec.ForgetReads()
			httpx.BeforeAnswer(w, hostexec.ForgetReads)
			r = r.WithContext(hostexec.WithoutSharedReads(r.Context()))
		case r.Header.Get("Upgrade") != "":
			r = r.WithContext(hostexec.WithoutSharedReads(r.Context()))
		default:
			r = r.WithContext(hostexec.WithSharedReads(r.Context()))
		}
		next.ServeHTTP(w, r)
	})
}
