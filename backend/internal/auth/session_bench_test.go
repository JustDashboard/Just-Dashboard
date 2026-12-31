package auth

import (
	"context"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

// What every request pays before its own work: the session behind its cookie
// and the account behind the session. "burst" is a page opening, eight
// requests at once, and reports the connections the store closed meanwhile,
// each of which had read the whole schema when it opened.
func BenchmarkResolveSession(b *testing.B) {
	st, err := storetest.Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer st.Close()
	sealer, err := NewSealer("abababababababababababababababababababababababababababababababab")
	if err != nil {
		b.Fatal(err)
	}
	ctx := context.Background()
	s := NewService(st, sealer, time.Hour, time.Hour, false)
	u, err := s.CreateUser(ctx, "admin", "Correct-horse-9", RoleAdmin, false)
	if err != nil {
		b.Fatal(err)
	}
	_, token, err := s.newSession(ctx, u.ID, "127.0.0.1", "benchmark", true, "password")
	if err != nil {
		b.Fatal(err)
	}
	resolve := func(b *testing.B) {
		if _, _, err := s.ResolveSession(ctx, token); err != nil {
			b.Error(err)
		}
	}
	run := func(b *testing.B) {
		b.Run("one", func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				resolve(b)
			}
		})
		b.Run("burst", func(b *testing.B) {
			b.ReportAllocs()
			before := st.DB.Stats()
			for b.Loop() {
				done := make(chan struct{})
				for range 8 {
					go func() { resolve(b); done <- struct{}{} }()
				}
				for range 8 {
					<-done
				}
			}
			after := st.DB.Stats()
			b.ReportMetric(float64(after.MaxIdleClosed-before.MaxIdleClosed)/float64(b.N), "conns-closed/op")
			b.ReportMetric(float64(after.WaitCount-before.WaitCount)/float64(b.N), "waits/op")
		})
	}
	b.Run("no picture", run)
	if _, err := st.DB.ExecContext(ctx, `UPDATE users SET avatar = randomblob(300000), avatar_at = 1 WHERE id = ?`, u.ID); err != nil {
		b.Fatal(err)
	}
	b.Run("300 KB picture", run)
}
