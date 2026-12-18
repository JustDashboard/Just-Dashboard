package backups

import (
	"fmt"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

// Both the job list and the coverage report need the last run and retained
// totals. Keep the cost of reading that history visible as the job count grows.
func BenchmarkListWithHistory(b *testing.B) {
	for _, count := range []int{1, 100} {
		b.Run(fmt.Sprintf("%d_jobs", count), func(b *testing.B) {
			db, err := storetest.Open(b.TempDir())
			if err != nil {
				b.Fatal(err)
			}
			b.Cleanup(func() { _ = db.Close() })
			sealer, err := auth.NewSealer(strings.Repeat("ae", 32))
			if err != nil {
				b.Fatal(err)
			}
			jobs := NewStore(db, sealer)
			ctx := b.Context()
			source, destination := b.TempDir(), b.TempDir()
			for i := 0; i < count; i++ {
				job, err := jobs.Create(ctx, &Job{Name: fmt.Sprintf("job-%d", i), Sources: []string{source}, TargetKind: TargetLocal, Target: TargetConfig{Path: destination}, Enabled: true}, nil)
				if err != nil {
					b.Fatal(err)
				}
				for day := range 10 {
					id, err := jobs.StartRun(ctx, job.ID, "schedule")
					if err != nil {
						b.Fatal(err)
					}
					if err := jobs.FinishRun(ctx, id, StatusSuccess, fmt.Sprintf("%d-%d.tar.gz", job.ID, day), 2048, ""); err != nil {
						b.Fatal(err)
					}
				}
			}
			b.ReportAllocs()
			for b.Loop() {
				list, err := jobs.List(ctx)
				if err != nil {
					b.Fatal(err)
				}
				if len(list) != count || list[0].LastRun == nil || list[0].Stored.Runs != 10 {
					b.Fatal("missing job history")
				}
			}
		})
	}
}
