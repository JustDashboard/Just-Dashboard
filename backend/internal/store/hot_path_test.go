package store

import (
	"context"
	"sync"
	"testing"
	"time"
)

func hotPathStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func TestAPreparedRowReadsWhatIsThereNow(t *testing.T) {
	s := hotPathStore(t)
	const query = `SELECT value FROM settings WHERE key = ?`
	for _, value := range []string{"one", "two"} {
		if err := s.SetSetting(t.Context(), "probe", value); err != nil {
			t.Fatal(err)
		}
		var wg sync.WaitGroup
		for range 8 {
			wg.Go(func() {
				var got string
				if err := s.PreparedRow(t.Context(), query, "probe").Scan(&got); err != nil || got != value {
					t.Errorf("read %q, %v; want %q", got, err, value)
				}
			})
		}
		wg.Wait()
	}
	var none string
	if err := s.PreparedRow(t.Context(), `SELECT nothing FROM nowhere`).Scan(&none); err == nil {
		t.Fatal("a query that cannot be prepared reported nothing")
	}
}

// One page's requests arrive together, and note the same session.
func TestSoonWritesOnceForOneKeyAndCloseWaitsForIt(t *testing.T) {
	s := hotPathStore(t)
	if _, err := s.DB.Exec(`CREATE TABLE noted (n INTEGER)`); err != nil {
		t.Fatal(err)
	}
	// The write lock held elsewhere keeps the first write under way.
	tx, err := s.DB.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(`INSERT INTO noted VALUES(0)`); err != nil {
		t.Fatal(err)
	}
	started := time.Now()
	for range 8 {
		s.Soon("a", `INSERT INTO noted VALUES(1)`)
	}
	s.Soon("b", `INSERT INTO noted VALUES(2)`)
	if waited := time.Since(started); waited > time.Second {
		t.Fatalf("the caller waited %s for writes nobody waits for", waited)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	s.Settle()
	var ones, twos int
	if err := s.DB.QueryRow(`SELECT count(*) FILTER (WHERE n=1), count(*) FILTER (WHERE n=2) FROM noted`).Scan(&ones, &twos); err != nil {
		t.Fatal(err)
	}
	if ones != 1 || twos != 1 {
		t.Fatalf("%d writes for one key and %d for the other, want one each", ones, twos)
	}
	s.Soon("a", `INSERT INTO noted VALUES(1)`)
	s.Settle()
	if err := s.DB.QueryRow(`SELECT count(*) FROM noted WHERE n=1`).Scan(&ones); err != nil || ones != 2 {
		t.Fatalf("a later write for the same key: %d rows, %v", ones, err)
	}
	s.Close()
	s.Soon("a", `INSERT INTO noted VALUES(1)`)
}

// database/sql keeps two idle connections unless told otherwise, and opened
// and configured a new one for nearly every request that came with others.
func TestTheStoreKeepsTheConnectionsItOpened(t *testing.T) {
	s := hotPathStore(t)
	for range 3 {
		var wg sync.WaitGroup
		for range 4 {
			wg.Go(func() {
				tx, err := s.DB.BeginTx(context.Background(), nil)
				if err != nil {
					t.Error(err)
					return
				}
				time.Sleep(20 * time.Millisecond)
				_ = tx.Rollback()
			})
		}
		wg.Wait()
	}
	if stats := s.DB.Stats(); stats.MaxIdleClosed != 0 {
		t.Fatalf("%d connections were closed for being idle", stats.MaxIdleClosed)
	}
}
