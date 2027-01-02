package dbx

import (
	"context"
	"database/sql"
	"errors"
	"net"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func stalledPool(t *testing.T, m *Manager, id int64) <-chan error {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	accepted := make(chan struct{})
	go func() {
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		t.Cleanup(func() { _ = conn.Close() })
		close(accepted)
	}()
	result := make(chan error, 1)
	go func() {
		_, err := m.Pool(context.Background(), id, DriverMySQL, "root@tcp("+listener.Addr().String()+")/test")
		result <- err
	}()
	select {
	case <-accepted:
	case <-time.After(3 * time.Second):
		t.Fatal("pool never began its handshake")
	}
	return result
}

func TestPoolInitializationDoesNotBlockOtherConnections(t *testing.T) {
	m := NewManager()
	t.Cleanup(m.Shutdown)
	warm, err := m.Pool(context.Background(), 1, DriverSQLite, ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	stalled := stalledPool(t, m, 2)
	result := make(chan *sql.DB, 1)
	go func() {
		db, _ := m.Pool(context.Background(), 1, DriverSQLite, ":memory:")
		result <- db
	}()
	select {
	case db := <-result:
		if db != warm {
			t.Fatal("cached pool changed")
		}
	case <-time.After(time.Second):
		t.Fatal("healthy pool blocked behind another handshake")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := m.Pool(ctx, 2, DriverMySQL, ""); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled waiter: %v", err)
	}
	m.Close(2)
	if err := <-stalled; !errors.Is(err, context.Canceled) {
		t.Fatalf("closed initializer: %v", err)
	}
	if m.Stats(2) != nil {
		t.Fatal("closed initialization published a pool")
	}
	if _, err := m.Pool(context.Background(), 2, DriverSQLite, ":memory:"); err != nil {
		t.Fatalf("replacement credentials: %v", err)
	}
}

func TestConcurrentPoolRequestsShareOnePool(t *testing.T) {
	m := NewManager()
	defer m.Shutdown()
	var wg sync.WaitGroup
	results := make(chan *sql.DB, 20)
	for range 20 {
		wg.Go(func() {
			db, err := m.Pool(context.Background(), 1, DriverSQLite, ":memory:")
			if err != nil {
				t.Error(err)
			}
			results <- db
		})
	}
	wg.Wait()
	close(results)
	var first *sql.DB
	for db := range results {
		if first == nil {
			first = db
		}
		if db != first {
			t.Fatal("duplicate pools opened for the same connection")
		}
	}
}

func TestPoolReuseRequiresTheSameDriverAndDSN(t *testing.T) {
	m := NewManager()
	t.Cleanup(m.Shutdown)
	root := t.TempDir()
	first, second := filepath.Join(root, "first.db"), filepath.Join(root, "second.db")
	a, err := m.Pool(t.Context(), 1, DriverSQLite, first)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := a.Exec("CREATE TABLE only_in_first (value TEXT)"); err != nil {
		t.Fatal(err)
	}
	b, err := m.Pool(t.Context(), 1, DriverSQLite, second)
	if err != nil {
		t.Fatal(err)
	}
	if a == b {
		t.Fatal("the second file was handed the first file's pool")
	}
	if _, err := b.Exec("CREATE TABLE only_in_first (value TEXT)"); err != nil {
		t.Fatalf("the second pool opened the wrong file: %v", err)
	}
	if err := a.Ping(); err == nil {
		t.Error("the previous pool was left open")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if db, err := m.Pool(ctx, 1, DriverSQLite, first); db != nil || !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled caller reopened the previous file: %p, %v", db, err)
	}
	m.Discard(1, a)
	if got, err := m.Pool(t.Context(), 1, DriverSQLite, second); err != nil || got != b {
		t.Fatalf("the old caller displaced the replacement: %p, %v", got, err)
	}
	if db, err := m.Pool(t.Context(), 1, DriverRedis, second); db != nil || !errors.Is(err, ErrUnsupported) {
		t.Fatalf("different driver reused the SQLite pool: %p, %v", db, err)
	}
}

func TestPoolReplacementDoesNotJoinAnUnrelatedHandshake(t *testing.T) {
	m := NewManager()
	t.Cleanup(m.Shutdown)
	stalled := stalledPool(t, m, 1)
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	db, err := m.Pool(ctx, 1, DriverSQLite, ":memory:")
	if err != nil {
		t.Fatalf("replacement blocked by the old handshake: %v", err)
	}
	if err := <-stalled; !errors.Is(err, context.Canceled) {
		t.Fatalf("old handshake returned %v", err)
	}
	if got, err := m.Pool(t.Context(), 1, DriverSQLite, ":memory:"); err != nil || got != db {
		t.Fatalf("old handshake displaced the replacement: %p, %v", got, err)
	}
}
