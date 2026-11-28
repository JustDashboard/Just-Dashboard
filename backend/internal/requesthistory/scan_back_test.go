package requesthistory

import (
	"context"
	"errors"
	"fmt"
	"math"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
)

// Read backwards, a route is the same requests a scan hands over, newest
// first, whichever chunk each falls in — two that share an instant included.
func TestScanBackIsScanNewestFirst(t *testing.T) {
	a, c := openTest(t)
	start := c.Now().Add(-time.Hour)
	var entries []accesslog.Entry
	for i := 0; i < backChunk+50; i++ {
		// Pairs share an instant, and one pair straddles the chunk boundary.
		at := start.Add(time.Duration((i+1)/2) * time.Second)
		entries = append(entries, parse(t, caddyLine(at, fmt.Sprintf("/%d", i), 200, "curl/8")))
	}
	if err := a.Append(context.Background(), "r", entries, Cursor{Generation: "g", Offset: 1}); err != nil {
		t.Fatal(err)
	}
	forward := scanAll(t, a, "r")
	var back []accesslog.Entry
	if err := a.ScanBack(context.Background(), "r", 0, math.MaxInt64, func(e accesslog.Entry) error {
		back = append(back, e)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if len(back) != len(forward) {
		t.Fatalf("read back %d, scanned %d", len(back), len(forward))
	}
	for i := range back {
		if want := forward[len(forward)-1-i]; back[i].Path != want.Path {
			t.Fatalf("row %d is %s, want %s", i, back[i].Path, want.Path)
		}
	}

	// from is inclusive and until is not, as Scan's bounds are, and an error
	// stops the read.
	from, until := start.Add(3*time.Second), start.Add(5*time.Second)
	var some []string
	stop := errors.New("stop")
	err := a.ScanBack(context.Background(), "r", from.UnixNano(), until.UnixNano(), func(e accesslog.Entry) error {
		some = append(some, e.Path)
		if len(some) == 3 {
			return stop
		}
		return nil
	})
	if !errors.Is(err, stop) || fmt.Sprint(some) != "[/8 /7 /6]" {
		t.Fatalf("bounded read = %v (%v)", some, err)
	}
	if err := a.ScanBack(context.Background(), "unknown", 0, math.MaxInt64, func(accesslog.Entry) error { return stop }); err != nil {
		t.Fatalf("a route never recorded: %v", err)
	}
}
