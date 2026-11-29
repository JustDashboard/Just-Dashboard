package accesslog

import (
	"context"
	"time"
)

// One request's line, found again.
//
// The files are time-ordered and have no index, so the line is found by
// halving: read a little from the middle of a generation, see which side of
// the instant it is on, and narrow until what is left is short enough to read
// through. A 16 MiB generation takes six small reads and one or two larger
// ones, which on the Caddy ingress is that many `docker exec`s for a press —
// rather than the whole file through the daemon.

// Sought names one request by what its row carries.
type Sought struct {
	At       time.Time
	Method   string
	Path     string
	Query    string
	RemoteIP string
	Status   int
	TraceID  string
}

func (s Sought) matches(e Entry) bool {
	return e.at == s.At.UnixNano() && e.Status == s.Status && e.Method == s.Method &&
		e.Path == s.Path && e.Query == s.Query && e.RemoteIP == s.RemoteIP &&
		(s.TraceID == "" || e.TraceID == s.TraceID)
}

const (
	probeBytes  = 64 << 10
	windowBytes = 256 << 10
	// scanBytes bounds what one generation's read-through may take: a burst of
	// thousands of requests in the seconds around the one sought.
	scanBytes = 8 << 20
	// orderSlack is how far out of time order two lines of a file can be: a
	// proxy writes a request when it is answered, and two that overlapped land
	// a moment apart.
	orderSlack = int64(5 * time.Second)
)

// Lookup finds the line the proxy wrote for one request, in the live file or a
// rolled generation still on disk, and answers false when none holds it.
func (s *Store) Lookup(ctx context.Context, route string, want Sought) (Detail, bool, error) {
	reader, _, err := s.open(ctx, route)
	if err != nil {
		return Detail{}, false, err
	}
	_, live, _, err := reader.Read(ctx, "", 0, 0, nil)
	if err != nil {
		return Detail{}, false, err
	}
	generations, err := reader.Rolled(ctx)
	if err != nil {
		return Detail{}, false, err
	}
	if live.Exists {
		generations = append(generations, live)
	}
	at := want.At.UnixNano()
	for _, generation := range generations {
		// Last written before the request was served: it cannot hold it.
		if !generation.Modified.IsZero() && generation.Modified.UnixNano() < at-orderSlack {
			continue
		}
		line, found, past, err := search(ctx, reader, generation, want)
		if err != nil {
			return Detail{}, false, err
		}
		if found {
			detail, ok := ParseDetail(line)
			return detail, ok, nil
		}
		// It starts after the request: every later generation does too.
		if past {
			break
		}
	}
	return Detail{}, false, nil
}

// search looks for want in one generation. past reports that the generation
// begins after the instant sought.
func search(ctx context.Context, reader Reader, generation FileStat, want Sought) (line string, found, past bool, err error) {
	at := want.At.UnixNano()
	low, high := int64(0), generation.Size
	for high-low > windowBytes {
		mid := low + (high-low)/2
		when, ok, err := instantAt(ctx, reader, generation.Identity, mid)
		if err != nil {
			return "", false, false, err
		}
		if ok && when < at-orderSlack {
			low = mid
		} else {
			high = mid
		}
	}
	offset, read := low, int64(0)
	for read < scanBytes && !found && !past {
		first := true
		_, _, next, err := reader.Read(ctx, generation.Identity, offset, windowBytes, func(text string) {
			// A read that starts inside a line hands over its tail first.
			partial := first && offset > 0
			first = false
			if partial || found || past {
				return
			}
			e, ok := Parse(text)
			if !ok {
				return
			}
			if want.matches(e) {
				line, found = text, true
				return
			}
			if e.at > at+orderSlack {
				past = true
			}
		})
		if err != nil {
			return "", false, false, err
		}
		if next <= offset {
			break
		}
		read += next - offset
		offset = next
	}
	// Past the instant without the line, and nothing before it in the file:
	// the whole generation is later.
	return line, found, past && low == 0, nil
}

// instantAt is when the first whole line after offset was served.
func instantAt(ctx context.Context, reader Reader, identity string, offset int64) (int64, bool, error) {
	var when int64
	var ok, skipped bool
	_, _, _, err := reader.Read(ctx, identity, offset, probeBytes, func(text string) {
		if !skipped {
			skipped = true
			return
		}
		if ok {
			return
		}
		if e, parsed := Parse(text); parsed {
			when, ok = e.at, true
		}
	})
	return when, ok, err
}
