package store

import (
	"context"
	"database/sql"
	"sync"
	"time"
)

// PreparedRow is DB.QueryRowContext for a query asked all day long: the
// session behind every request, a setting read by every pass of a loop. SQLite
// is Go here, and parsing and planning a statement costs several times what
// running it does, so these keep theirs parsed on each of DB's connections.
// query must be a constant: every text it is given is kept until Close.
func (s *Store) PreparedRow(ctx context.Context, query string, args ...any) *sql.Row {
	if kept, ok := s.statements.Load(query); ok {
		return kept.(*sql.Stmt).QueryRowContext(ctx, args...)
	}
	stmt, err := s.DB.PrepareContext(ctx, query)
	if err != nil {
		// The query itself reports why, to a caller already asking for it.
		return s.DB.QueryRowContext(ctx, query, args...)
	}
	if first, raced := s.statements.LoadOrStore(query, stmt); raced {
		stmt.Close()
		stmt = first.(*sql.Stmt)
	}
	return stmt.QueryRowContext(ctx, args...)
}

// soonWrites are the writes Soon has under way.
type soonWrites struct {
	mu      sync.Mutex
	closed  bool
	pending map[string]bool
	wg      sync.WaitGroup
}

// soonTimeout is how long one of Soon's writes may wait for the write lock.
const soonTimeout = 10 * time.Second

// Soon runs a write its caller does not wait for and nobody would miss: when a
// session or a key was last used. Waiting for it would hold up the answer
// behind whatever is writing, for a fact about the request rather than a part
// of it. key names what is written about; while a write for it is under way
// another is dropped, so the eight requests of one page write once. It goes
// through Bulk, whose rule about what may be written there applies, and Close
// waits for it.
func (s *Store) Soon(key, query string, args ...any) {
	s.soon.mu.Lock()
	defer s.soon.mu.Unlock()
	if s.soon.closed || s.soon.pending[key] {
		return
	}
	if s.soon.pending == nil {
		s.soon.pending = map[string]bool{}
	}
	s.soon.pending[key] = true
	s.soon.wg.Add(1)
	go func() {
		defer s.soon.wg.Done()
		ctx, cancel := context.WithTimeout(context.Background(), soonTimeout)
		defer cancel()
		_, _ = s.Bulk().ExecContext(ctx, query, args...)
		s.soon.mu.Lock()
		delete(s.soon.pending, key)
		s.soon.mu.Unlock()
	}()
}

// Settle waits for the writes Soon has under way.
func (s *Store) Settle() { s.soon.wg.Wait() }

func (w *soonWrites) close() {
	w.mu.Lock()
	w.closed = true
	w.mu.Unlock()
	w.wg.Wait()
}
