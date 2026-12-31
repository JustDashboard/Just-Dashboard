package api

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
)

// silentServer takes connections and says nothing, as an address behind a
// firewall that drops does; hangUp ends them all.
func silentServer(t *testing.T) (port int, hangUp func()) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var held []net.Conn
	go func() {
		for {
			c, err := listener.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			held = append(held, c)
			mu.Unlock()
		}
	}()
	hangUp = func() {
		_ = listener.Close()
		mu.Lock()
		defer mu.Unlock()
		for _, c := range held {
			_ = c.Close()
		}
		held = nil
	}
	t.Cleanup(hangUp)
	return listener.Addr().(*net.TCPAddr).Port, hangUp
}

// A server that did not answer the last time is not waited for in full: every
// other server's row was held behind it at each poll. One that did answer
// is, because whether it still does is the question, and so is one whose
// failure is from a while ago.
func TestASilentServerHoldsTheFleetOnce(t *testing.T) {
	h := newConnHarness(t)
	port, hangUp := silentServer(t)
	dsn := fmt.Sprintf("postgres://app:secret@127.0.0.1:%d/app?sslmode=disable", port)
	keep := func(id int64, age time.Duration, reading fleetReading) time.Time {
		at := time.Now().Add(-age)
		h.s.dbConns.readings.Store(id, fleetReadingKept{dsn: sha256.Sum256([]byte(dsn)), mark: "m", at: at, reading: reading})
		return at
	}
	kept := func(id int64) fleetReadingKept {
		v, _ := h.s.dbConns.readings.Load(id)
		return v.(fleetReadingKept)
	}
	read := func(id int64, within time.Duration) (fleetReading, time.Duration) {
		t.Helper()
		conn, _, err := h.s.dbConnRow(t.Context(), id)
		if err != nil {
			t.Fatal(err)
		}
		ctx, cancel := context.WithTimeout(t.Context(), within)
		defer cancel()
		began := time.Now()
		return h.s.fleetReadingFor(ctx, conn, dsn, "m"), time.Since(began)
	}

	silent := h.add("silent", dbx.DriverPostgres, dsn)
	at := keep(silent, fleetFailureRepeats/2, fleetReading{Error: "it said nothing"})
	reading, took := read(silent, fleetDialTimeout)
	if reading.OK || reading.Error != "it said nothing" || took > fleetDialTimeout/2 {
		t.Fatalf("a silent server: %+v after %s", reading, took)
	}

	was := h.add("was running", dbx.DriverPostgres, dsn)
	at2 := keep(was, time.Minute, fleetReading{OK: true})
	if reading, took := read(was, 3*time.Second); reading.OK || took < 2*time.Second {
		t.Fatalf("a server that has gone silent was answered as running: %+v after %s", reading, took)
	}
	if got := kept(was); !got.at.Equal(at2) || !got.reading.OK {
		t.Fatalf("a dial the request cut short was kept as an answer: %+v", got)
	}

	// Back after a while and slow to answer: longer than a failing row waits.
	slow := h.add("slow", dbx.DriverPostgres, dsn)
	keep(slow, fleetFailureRepeats, fleetReading{Error: "it said nothing an hour ago"})
	if reading, took := read(slow, fleetRetryWait+time.Second); reading.Error == "it said nothing an hour ago" {
		t.Fatalf("an old failure was repeated after %s", took)
	}

	// The dial left going learns what the next poll is told.
	hangUp()
	for deadline := time.Now().Add(20 * time.Second); kept(silent).at.Equal(at); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the dial left going kept nothing")
		}
	}
	if got := kept(silent).reading; got.OK || got.Error == "it said nothing" {
		t.Fatalf("the next poll is told %+v", got)
	}
}
