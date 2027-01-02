package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
)

// silentServer takes connections and says nothing, as an address behind a
// firewall that drops does; hangUp ends them all.
func silentServer(t *testing.T) (port int, hangUp func(), counts func() (total, peak, active int)) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var readers sync.WaitGroup
	var total, peak int
	held := map[net.Conn]bool{}
	stopped := make(chan struct{})
	go func() {
		defer close(stopped)
		for {
			c, err := listener.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			held[c] = true
			total++
			peak = max(peak, len(held))
			mu.Unlock()
			readers.Go(func() {
				_, _ = io.Copy(io.Discard, c)
				_ = c.Close()
				mu.Lock()
				delete(held, c)
				mu.Unlock()
			})
		}
	}()
	hangUp = sync.OnceFunc(func() {
		_ = listener.Close()
		<-stopped
		mu.Lock()
		for c := range held {
			_ = c.Close()
		}
		mu.Unlock()
		readers.Wait()
	})
	t.Cleanup(hangUp)
	return listener.Addr().(*net.TCPAddr).Port, hangUp, func() (int, int, int) {
		mu.Lock()
		defer mu.Unlock()
		return total, peak, len(held)
	}
}

// A server that did not answer the last time is not waited for in full: every
// other server's row was held behind it at each poll. One that did answer
// is, because whether it still does is the question, and so is one whose
// failure is from a while ago.
func TestASilentServerHoldsTheFleetOnce(t *testing.T) {
	h := newConnHarness(t)
	port, hangUp, _ := silentServer(t)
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

// PING succeeds, but INFO takes longer than the row has left. The driver
// must not start a fresh socket timeout for each reply while holding a slot.
func TestFleetRedisUsesTheRemainingDeadlineAfterPing(t *testing.T) {
	h := newConnHarness(t)
	dsn := metricRedis(t, map[string]time.Duration{"ping": 50 * time.Millisecond, "info": 3 * time.Second})
	id := h.add("slow info", dbx.DriverRedis, dsn)
	conn, _, err := h.s.dbConnRow(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 500*time.Millisecond)
	defer cancel()
	began := time.Now()
	got := h.s.fleetReadingFor(ctx, conn, dsn, "")
	if took := time.Since(began); !got.OK || got.Version != "" || took < 400*time.Millisecond || took > 2*time.Second {
		t.Fatalf("the fleet should keep the ping and stop waiting for INFO at the deadline: %+v after %s", got, took)
	}
	if n := len(h.s.dbConns.fleet.slots); n != 0 {
		t.Fatalf("a timed-out reply still holds %d dial slots", n)
	}
}

// Pause a detached retry between reopening the saved credentials and asking
// for a pool. Even if the shutdown budget runs out first, the resumed dial
// must not reopen that pool after the server has closed it.
func TestShutdownCancelsAndDrainsFleetRetriesBeforeClosingPools(t *testing.T) {
	for _, mode := range []string{"drain", "budget spent"} {
		t.Run(mode, func(t *testing.T) {
			h := newConnHarness(t)
			file := filepath.Join(h.s.Cfg.FileRoots[0], "retry.db")
			id := h.add("retry", dbx.DriverSQLite, file)
			pool, _, err := h.s.dbPool(t.Context(), id)
			if err != nil {
				t.Fatal(err)
			}
			st := &h.s.dbConns
			target := fleetReadingKept{dsn: sha256.Sum256([]byte(file))}
			st.fleet.mu.Lock()
			probe, ctx := st.fleet.claim(t.Context(), id, target, true)
			st.fleet.mu.Unlock()
			finish := sync.OnceFunc(func() { st.finishFleetProbe(id, probe) })
			defer finish()
			conn, dsn, err := h.s.dbConnRow(ctx, id)
			if err != nil {
				t.Fatal(err)
			}

			budget, cancel := context.WithCancel(t.Context())
			defer cancel()
			stopped := make(chan struct{})
			go func() {
				h.s.ShutdownContext(budget)
				close(stopped)
			}()
			select {
			case <-ctx.Done():
			case <-stopped:
				t.Fatal("shutdown returned without cancelling the retry")
			case <-time.After(3 * time.Second):
				t.Fatal("shutdown did not cancel the retry")
			}
			select {
			case <-stopped:
				t.Fatal("shutdown did not wait for the retry")
			case <-time.After(100 * time.Millisecond):
			}
			if err := pool.PingContext(t.Context()); err != nil {
				t.Fatalf("the pool closed before the retry drained: %v", err)
			}
			if mode == "budget spent" {
				cancel()
				select {
				case <-stopped:
				case <-time.After(3 * time.Second):
					t.Fatal("shutdown waited past its budget")
				}
			}
			if got := h.s.dialFleetReading(ctx, conn, dsn); got.OK {
				t.Fatal("the cancelled retry acquired a pool")
			}
			finish()
			select {
			case <-stopped:
			case <-time.After(3 * time.Second):
				t.Fatal("shutdown did not finish after the retry drained")
			}

			// A poll can have read its row before shutdown closed admission.
			// Neither a full read nor a retry may now start a new dial.
			if got := h.s.fleetReadingFor(t.Context(), conn, dsn, ""); got.OK || got.Error == "" {
				t.Fatalf("a new dial after shutdown returned %+v", got)
			}
			target.at = time.Now().Add(-20 * time.Second)
			target.reading.Error = "earlier refusal"
			st.readings.Store(id, target)
			if got := h.s.fleetReadingFor(t.Context(), conn, dsn, ""); got != target.reading {
				t.Fatalf("a new retry after shutdown returned %+v", got)
			}
			if h.s.modules.dbs.Stats(id) != nil || len(st.fleet.slots) != 0 || st.fleet.pending() != 0 {
				t.Fatal("shutdown left a pool or a dial slot in use")
			}
		})
	}
}

// An edit makes the ID available again immediately. The cancelled dial
// still owns a slot and still has to finish before shutdown can close pools.
func TestFleetShutdownWaitsForAnInvalidatedProbe(t *testing.T) {
	var st dbConnState
	st.fleet.mu.Lock()
	probe, _ := st.fleet.claim(t.Context(), 1, fleetReadingKept{}, true)
	st.fleet.mu.Unlock()
	st.stale(1)
	done := st.fleet.stop()
	st.fleet.mu.Lock()
	full, _ := st.fleet.claim(t.Context(), 2, fleetReadingKept{}, false)
	retry, _ := st.fleet.claim(t.Context(), 3, fleetReadingKept{}, true)
	st.fleet.mu.Unlock()
	if full != nil || retry != nil {
		t.Fatal("the fleet admitted a dial while draining")
	}
	select {
	case <-done:
		t.Fatal("shutdown lost track of the invalidated probe")
	default:
	}
	st.finishFleetProbe(1, probe)
	select {
	case <-done:
	default:
		t.Fatal("the last probe did not release shutdown")
	}
}

// Hold the single SQLite connection through the fleet response. The retry
// is still waiting for its ping when the operator replaces or forgets the
// connection. No answer from it may outlive that change.
func TestFleetRetryCannotRestoreAnEditedOrDeletedConnection(t *testing.T) {
	for _, action := range []string{"edit", "delete"} {
		t.Run(action, func(t *testing.T) {
			h := newConnHarness(t)
			admin := h.as(auth.RoleAdmin)
			file := func(name string) (string, *sql.DB) {
				t.Helper()
				path := filepath.Join(h.s.Cfg.FileRoots[0], name+".db")
				db, err := sql.Open("sqlite", path)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = db.Close() })
				if _, err := db.Exec(`CREATE TABLE target (name TEXT); INSERT INTO target VALUES (?)`, name); err != nil {
					t.Fatal(err)
				}
				return path, db
			}
			a, first := file("first")
			b, second := file("second")
			id := h.add("edited", dbx.DriverSQLite, a)
			path := pathf("/databases/%d", id)
			pool, old, err := h.s.dbPool(t.Context(), id)
			if err != nil {
				t.Fatal(err)
			}
			held, err := pool.Conn(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			defer held.Close()
			h.s.dbConns.readings.Store(id, fleetReadingKept{
				dsn: sha256.Sum256([]byte(a)), at: time.Now().Add(-20 * time.Second),
				reading: fleetReading{Error: "earlier refusal"},
			})
			view := readJSON[dbFleetView](t, do(t, h.as(auth.RoleReadOnly), http.MethodGet, "/databases/fleet", ""))
			if len(view.Connections) != 1 || view.Connections[0].Error != "earlier refusal" || pool.Stats().WaitCount == 0 {
				t.Fatalf("the response did not leave a retry waiting: %+v, %+v", view, pool.Stats())
			}
			f := &h.s.dbConns.fleet
			f.mu.Lock()
			retry := f.running[id]
			f.mu.Unlock()
			if retry == nil {
				t.Fatal("no retry left in flight")
			}
			if action == "edit" {
				rec := do(t, admin, http.MethodPut, path, fmt.Sprintf(`{"dsn":%q}`, b))
				if rec.Code != http.StatusOK {
					t.Fatalf("edit: %d %s", rec.Code, rec.Body.String())
				}
			} else if rec := do(t, admin, http.MethodDelete, path, ""); rec.Code != http.StatusNoContent {
				t.Fatalf("forget: %d %s", rec.Code, rec.Body.String())
			}
			_ = held.Close()
			select {
			case <-retry.done:
			case <-time.After(3 * time.Second):
				t.Fatal("the old retry did not stop")
			}
			// A poll that had read the row and was still finding its placement
			// when the edit landed has not even registered a probe yet.
			if got := h.s.fleetReadingFor(t.Context(), old, a, ""); got.OK {
				t.Fatal("a late poll dialled the previous target")
			}
			if h.s.modules.dbs.Stats(id) != nil {
				t.Error("the previous pool was reopened")
			}
			if _, ok := h.s.dbConns.readings.Load(id); ok {
				t.Error("the previous reading was restored")
			}
			if _, ok := h.s.dbConns.identities.Load(id); ok {
				t.Error("the previous identity was restored")
			}
			if action == "delete" {
				if rec := do(t, admin, http.MethodPost, path+"/query", `{"query":"SELECT name FROM target"}`); rec.Code != http.StatusNotFound {
					t.Fatalf("a forgotten connection answered: %d %s", rec.Code, rec.Body.String())
				}
				return
			}

			query := readJSON[struct{ Result dbx.QueryResult }](t, do(t, admin, http.MethodPost, path+"/query",
				`{"query":"SELECT name FROM target"}`))
			if rows := query.Result.Rows; len(rows) != 1 || len(rows[0]) != 1 || rows[0][0] != "second" {
				t.Fatalf("query after edit returned %v", rows)
			}
			rec := do(t, admin, http.MethodPost, path+"/import",
				`{"table":"target","format":"json","truncate":true,"data":"[{\"name\":\"replacement\"}]"}`)
			if rec.Code != http.StatusOK {
				t.Fatalf("import: %d %s", rec.Code, rec.Body.String())
			}
			for db, want := range map[*sql.DB]string{first: "first", second: "replacement"} {
				var got string
				if err := db.QueryRow("SELECT group_concat(name) FROM target").Scan(&got); err != nil || got != want {
					t.Errorf("after import got %q, %v, want %q", got, err, want)
				}
			}
		})
	}
}

// A row worker is free after a second, while its retry can still be waiting
// for the server. Neither later batches nor overlapping polls get more dials.
func TestFleetRetriesStayBoundedAcrossPollsAndCancellation(t *testing.T) {
	h := newConnHarness(t)
	port, hangUp, counts := silentServer(t)
	dsn := fmt.Sprintf("postgres://app:secret@127.0.0.1:%d/app?sslmode=disable", port)
	kept := fleetReadingKept{
		dsn: sha256.Sum256([]byte(dsn)), at: time.Now().Add(-20 * time.Second),
		reading: fleetReading{Error: "earlier refusal"},
	}
	var conns []*dbConnection
	for i := range 3 * fleetWorkers {
		id := h.add(fmt.Sprintf("silent-%02d", i), dbx.DriverPostgres, dsn)
		conn, _, err := h.s.dbConnRow(t.Context(), id)
		if err != nil {
			t.Fatal(err)
		}
		h.s.dbConns.readings.Store(id, kept)
		conns = append(conns, conn)
	}

	poll := func(ctx context.Context) <-chan []fleetEntry {
		result := make(chan []fleetEntry, 1)
		go func() { result <- h.s.fleetEntries(ctx, conns, nil, nil) }()
		return result
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	first := poll(ctx)
	waitFor(t, "the first six handshakes", func() bool {
		_, _, active := counts()
		return active >= fleetWorkers
	})
	second, third := poll(t.Context()), poll(t.Context())
	cancel()
	select {
	case <-first:
	case <-time.After(3 * time.Second):
		t.Fatal("cancelling the first poll waited for background dials")
	}
	for _, result := range []<-chan []fleetEntry{second, third} {
		select {
		case rows := <-result:
			for _, row := range rows {
				if row.OK || row.Error != kept.reading.Error {
					t.Fatalf("a pending retry returned %+v", row)
				}
			}
		case <-time.After(fleetDialTimeout / 2):
			t.Fatal("an overlapping poll waited for the full dial timeout")
		}
	}
	if total, peak, active := counts(); total != fleetWorkers || peak != fleetWorkers || active != fleetWorkers {
		t.Fatalf("with three polls: %d attempts, %d peak, %d still active", total, peak, active)
	}
	f := &h.s.dbConns.fleet
	f.mu.Lock()
	n := len(f.running)
	f.mu.Unlock()
	if n != fleetWorkers {
		t.Fatalf("%d retries registered for %d available slots", n, fleetWorkers)
	}
	hangUp()
	waitFor(t, "all admitted retries to release their slots", func() bool {
		f.mu.Lock()
		defer f.mu.Unlock()
		return len(f.running) == 0 && len(f.slots) == 0
	})
	var retried int
	for _, conn := range conns {
		v, _ := h.s.dbConns.readings.Load(conn.ID)
		if !v.(fleetReadingKept).at.Equal(kept.at) {
			retried++
		} else {
			// A cancelled caller must not enqueue new work, even now
			// that there is room again.
			if got := h.s.fleetReadingFor(ctx, conn, dsn, ""); got != kept.reading {
				t.Fatalf("cancelled poll returned %+v", got)
			}
		}
	}
	if retried != fleetWorkers {
		t.Fatalf("%d dials replaced readings after %d were admitted", retried, fleetWorkers)
	}
	// The listener now refuses immediately. The next poll can use the
	// released slots for every previously skipped row.
	for _, row := range h.s.fleetEntries(t.Context(), conns, nil, nil) {
		if row.OK || row.Error == "" || row.Error == kept.reading.Error {
			t.Fatalf("a retry was never picked up: %+v", row)
		}
	}
}

// Pause between reserving a retry and scheduling it. Even an edit back to
// the same DSN must cancel this generation. The old completion must not
// remove a new probe or publish a stale answer in its place.
func TestQueuedFleetRetryLosesItsGenerationOnEdit(t *testing.T) {
	h := newConnHarness(t)
	file := filepath.Join(h.s.Cfg.FileRoots[0], "queued.db")
	id := h.add("queued", dbx.DriverSQLite, file)
	conn, dsn, err := h.s.dbConnRow(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	target := fleetReadingKept{dsn: sha256.Sum256([]byte(dsn))}
	kept := target
	kept.at = time.Now().Add(-20 * time.Second)
	kept.reading.Error = "earlier refusal"
	h.s.dbConns.readings.Store(id, kept)
	f := &h.s.dbConns.fleet
	claim := func() (*fleetProbe, context.Context) {
		t.Helper()
		f.mu.Lock()
		defer f.mu.Unlock()
		probe, ctx := f.claim(t.Context(), id, target, true)
		if probe == nil || ctx == nil {
			t.Fatal("the new generation did not get its own retry")
		}
		return probe, ctx
	}
	old, before := claim()
	view := readJSON[dbFleetView](t, do(t, h.as(auth.RoleReadOnly), http.MethodGet, "/databases/fleet", ""))
	if len(view.Connections) != 1 || view.Connections[0].Error != kept.reading.Error {
		t.Fatalf("the poll did not share the queued retry: %+v", view)
	}
	admin, path := h.as(auth.RoleAdmin), pathf("/databases/%d", id)
	for _, next := range []string{file + ".other", file} {
		rec := do(t, admin, http.MethodPut, path, fmt.Sprintf(`{"dsn":%q}`, next))
		if rec.Code != http.StatusOK {
			t.Fatalf("edit: %d %s", rec.Code, rec.Body.String())
		}
	}
	fresh, after := claim()
	if got := h.s.runFleetProbe(before, conn, old); got.OK || h.s.modules.dbs.Stats(id) != nil {
		t.Fatalf("the queued retry opened a pool after the edit: %+v", got)
	}
	if _, ok := h.s.dbConns.readings.Load(id); ok {
		t.Error("the obsolete retry published a reading")
	}
	if got := h.s.runFleetProbe(after, conn, fresh); !got.OK {
		t.Fatalf("the new retry was invalidated: %+v", got)
	}
	if v, ok := h.s.dbConns.readings.Load(id); !ok || !v.(fleetReadingKept).reading.OK {
		t.Error("the new retry lost ownership of the reading")
	}
}

// A full dial follows its caller's budget. A shorter-lived waiter can leave
// without interrupting it, and a surviving poll can take over if it ends.
func TestFleetWaitersCancelIndependentlyAndRetryAnInterruptedDial(t *testing.T) {
	h := newConnHarness(t)
	file := filepath.Join(h.s.Cfg.FileRoots[0], "waiting.db")
	id := h.add("waiting", dbx.DriverSQLite, file)
	pool, conn, err := h.s.dbPool(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	held, err := pool.Conn(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	read := func(ctx context.Context) <-chan fleetReading {
		result := make(chan fleetReading, 1)
		go func() { result <- h.s.fleetReadingFor(ctx, conn, file, "") }()
		return result
	}
	owner, cancel := context.WithCancel(t.Context())
	defer cancel()
	first := read(owner)
	waitFor(t, "the owner to reach the ping", func() bool { return pool.Stats().WaitCount == 1 })
	short, stop := context.WithTimeout(t.Context(), 100*time.Millisecond)
	defer stop()
	select {
	case got := <-read(short):
		if got.OK || got.Error == "" || pool.Stats().WaitCount != 1 {
			t.Fatalf("the waiter borrowed the owner's dial: %+v, %+v", got, pool.Stats())
		}
	case <-time.After(3 * time.Second):
		t.Fatal("the waiter was blocked behind the owner's ping")
	}
	last := read(t.Context())
	cancel()
	if got := <-first; got.OK || got.Error == "" {
		t.Fatalf("the interrupted dial returned %+v", got)
	}
	waitFor(t, "the surviving poll to take over", func() bool { return pool.Stats().WaitCount == 2 })
	if _, ok := h.s.dbConns.readings.Load(id); ok {
		t.Error("a short cancellation was kept as a failed reading")
	}
	_ = held.Close()
	if got := <-last; !got.OK {
		t.Fatalf("the surviving poll did not recover: %+v", got)
	}
}
