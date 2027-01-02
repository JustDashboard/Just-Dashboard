package store

import (
	"context"
	"testing"
)

// What a connection costs the request that has to open one: SQLite reads the
// whole schema on a connection's first statement.
func BenchmarkFirstQuery(b *testing.B) {
	st, err := Open(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	defer st.Close()
	ctx := context.Background()
	query := func(b *testing.B) {
		if _, _, err := st.Setting(ctx, "missing"); err != nil {
			b.Fatal(err)
		}
	}
	b.Run("open connection", func(b *testing.B) {
		b.ReportAllocs()
		st.DB.SetMaxIdleConns(4)
		for b.Loop() {
			query(b)
		}
	})
	b.Run("new connection", func(b *testing.B) {
		b.ReportAllocs()
		st.DB.SetMaxIdleConns(-1)
		for b.Loop() {
			query(b)
		}
	})
}
