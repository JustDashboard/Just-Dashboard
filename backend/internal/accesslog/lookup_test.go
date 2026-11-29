package accesslog

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// A request is found by halving, in whichever generation still holds it,
// without the files being read through.
func TestLookupFindsARequestInARolledGeneration(t *testing.T) {
	reader, clock := newFake()
	start := clock.Now()
	// Lines wide enough that a generation is several windows long.
	pad := strings.Repeat("x", 900)
	write := func(i int) {
		clock.Advance(time.Second)
		reader.append(line(clock.Now(), fmt.Sprintf("/%d?pad=%s", i, pad), 200))
	}
	for i := 0; i < 2000; i++ {
		write(i)
	}
	reader.roll()
	for i := 2000; i < 4000; i++ {
		write(i)
	}
	store := newTestStore(reader, clock)
	for _, i := range []int{0, 1, 700, 1999, 2000, 3333, 3999} {
		before := reader.bytesRead
		want := Sought{At: start.Add(time.Duration(i+1) * time.Second), Method: "GET",
			Path: fmt.Sprintf("/%d", i), Query: "pad=" + pad, RemoteIP: "1.1.1.1", Status: 200}
		detail, found, err := store.Lookup(context.Background(), "r", want)
		if err != nil {
			t.Fatal(err)
		}
		if !found || !strings.Contains(detail.Raw, fmt.Sprintf(`/%d?pad=`, i)) {
			t.Fatalf("request %d: found %v", i, found)
		}
		if read := reader.bytesRead - before; read > 1500<<10 {
			t.Fatalf("request %d read %d bytes to find one line", i, read)
		}
	}
}

func TestLookupAnswersNotFoundForWhatTheFilesNoLongerHold(t *testing.T) {
	reader, clock := newFake()
	at := clock.Now()
	reader.append(line(at, "/kept", 200))
	store := newTestStore(reader, clock)
	for _, want := range []Sought{
		{At: at.Add(-time.Hour), Method: "GET", Path: "/kept", RemoteIP: "1.1.1.1", Status: 200},
		{At: at, Method: "GET", Path: "/kept", RemoteIP: "1.1.1.1", Status: 404},
		{At: at.Add(time.Hour), Method: "GET", Path: "/kept", RemoteIP: "1.1.1.1", Status: 200},
	} {
		if _, found, err := store.Lookup(context.Background(), "r", want); err != nil || found {
			t.Fatalf("%+v: found %v, err %v", want, found, err)
		}
	}
}
