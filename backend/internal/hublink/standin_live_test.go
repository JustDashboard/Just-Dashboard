package hublink

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestStandInHub serves the tests' signing hub (fakeHub) to a real dashboard
// process, for end-to-end runs of protocol 2's kinds in a throwaway container:
// the dashboard links to it at JD_HUB_LINK_TEST_ORIGIN with a token, and a
// script drives it through a control API. It never runs unless both addresses
// are set, and it reaches nothing but the dashboard that dials it.
//
//	JD_HUB_STANDIN_ADDR     where the hub listens, a loopback host:port
//	JD_HUB_STANDIN_CONTROL  where the control API listens
//
// The control API:
//
//	POST /token                         a one-time link token, as text
//	POST /command?id=ULID&kind=KIND     queue a command signed with the hub's key; the body is its args
//	GET  /result?id=ULID                the result the hub took, with "at" (unix ms), or 404
//	GET  /beats?from=N                  heartbeats from the Nth on: index, "at" (unix ms) and the body
//	POST /stop                          end the test
func TestStandInHub(t *testing.T) {
	addr, control := os.Getenv("JD_HUB_STANDIN_ADDR"), os.Getenv("JD_HUB_STANDIN_CONTROL")
	if addr == "" || control == "" {
		t.Skip("a stand-in hub for end-to-end runs; set JD_HUB_STANDIN_ADDR and JD_HUB_STANDIN_CONTROL")
	}
	h := newFakeHub(t, time.Now().UTC())
	h.srv.Close()
	var mu sync.Mutex
	var beatAt []int64
	resultAt := map[string]int64{}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	h.srv = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h.serve(w, r)
		now := time.Now().UnixMilli()
		mu.Lock()
		defer mu.Unlock()
		switch {
		case strings.HasSuffix(r.URL.Path, "/heartbeat"):
			for len(beatAt) < len(h.heartbeatBodies()) {
				beatAt = append(beatAt, now)
			}
		case strings.HasSuffix(r.URL.Path, "/result"):
			id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/hub/v1/commands/"), "/result")
			if _, ok := h.result(id); ok && resultAt[id] == 0 {
				resultAt[id] = now
			}
		}
	}))
	h.srv.Listener.Close()
	h.srv.Listener = ln
	h.srv.Start()
	defer h.srv.Close()
	// The hub's clock is the wall's, so signed requests and commands are
	// checked as a real hub checks them.
	go func() {
		for {
			h.setNow(time.Now().UTC())
			time.Sleep(200 * time.Millisecond)
		}
	}()

	stop := make(chan struct{})
	var once sync.Once
	mux := http.NewServeMux()
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, _ *http.Request) {
		b := make([]byte, 32)
		_, _ = rand.Read(b)
		tok := "jht_" + base64.RawURLEncoding.EncodeToString(b)[:43]
		h.addToken(tok)
		_, _ = io.WriteString(w, tok)
	})
	mux.HandleFunc("POST /command", func(w http.ResponseWriter, r *http.Request) {
		args, _ := io.ReadAll(r.Body)
		q := r.URL.Query()
		h.command(q.Get("id"), q.Get("kind"), string(args), time.Now().Add(10*time.Minute))
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /result", func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("id")
		res, ok := h.result(id)
		if !ok {
			http.NotFound(w, r)
			return
		}
		mu.Lock()
		at := resultAt[id]
		mu.Unlock()
		_ = json.NewEncoder(w).Encode(map[string]any{"at": at, "result": res})
	})
	mux.HandleFunc("GET /beats", func(w http.ResponseWriter, r *http.Request) {
		bodies := h.heartbeatBodies()
		from := 0
		_ = json.Unmarshal([]byte(r.URL.Query().Get("from")), &from)
		type beat struct {
			Index int             `json:"index"`
			At    int64           `json:"at"`
			Body  json.RawMessage `json:"body"`
		}
		out := []beat{}
		mu.Lock()
		for i := max(from, 0); i < len(bodies) && i < len(beatAt); i++ {
			out = append(out, beat{Index: i, At: beatAt[i], Body: bodies[i]})
		}
		mu.Unlock()
		_ = json.NewEncoder(w).Encode(out)
	})
	mux.HandleFunc("POST /stop", func(w http.ResponseWriter, _ *http.Request) {
		once.Do(func() { close(stop) })
		w.WriteHeader(http.StatusNoContent)
	})
	ctl := &http.Server{Addr: control, Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = ctl.ListenAndServe() }()
	defer ctl.Close()
	t.Logf("stand-in hub at http://%s, control at http://%s", addr, control)
	<-stop
}
