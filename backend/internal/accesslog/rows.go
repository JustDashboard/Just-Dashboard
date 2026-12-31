package accesslog

import (
	"context"
	"errors"
	"math"
)

// The rows past a window's newest.
//
// A window answers with its newest Limit rows and readings over all of it, so
// "the last 7 days" and "the last 30 days" open on the same rows. Reading on
// is a different question — the matching requests before the oldest one shown
// — and needs no readings, so it is walked backwards from that instant and
// stops when it has a page, rather than counting a month to return 500 rows.

// Rows hands back, newest first, up to filter.Limit requests matching filter,
// and whether older ones remain. filter.Until is the instant of the oldest
// row the caller already holds and skip how many of the rows at exactly that
// instant it holds: a whole second is one instant in nginx's format, and more
// than a page of requests can share it.
func (s *Store) Rows(ctx context.Context, route string, filter Filter, skip int) ([]Entry, bool, error) {
	snap, err := s.snapshot(ctx, route, filter, s.now(), refreshEvery)
	if err != nil {
		return nil, false, err
	}
	s.enforceCap(route)
	limit := filter.Limit
	if limit <= 0 || limit > 5000 {
		limit = 500
	}
	boundary := int64(math.MinInt64)
	if !filter.Until.IsZero() {
		boundary = filter.Until.UnixNano()
	}
	out := make([]Entry, 0, limit+1)
	// take keeps a matching request and reports whether the page, and the one
	// row that says there is more, are full.
	take := func(e Entry) bool {
		if !filter.Match(e) {
			return false
		}
		if skip > 0 && e.at == boundary {
			skip--
			return false
		}
		out = append(out, e)
		return len(out) > limit
	}

	p := s.plan(ctx, route, filter, snap.span())
	entries := snap.from(filter.Since, p.cut)
	full := false
	for i := len(entries) - 1; i >= 0 && !full; i-- {
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		if entries[i].at >= p.cut {
			full = take(entries[i])
		}
	}
	if !full && p.archive {
		until := p.cut
		if boundary != math.MinInt64 && boundary < math.MaxInt64 && boundary+1 < until {
			until = boundary + 1
		}
		from := int64(0)
		if !filter.Since.IsZero() {
			from = filter.Since.UnixNano()
		}
		err := s.archive.ScanBack(ctx, route, from, until, func(e Entry) error {
			if take(e) {
				return errEnough
			}
			return ctx.Err()
		})
		if err != nil && !errors.Is(err, errEnough) {
			// A page cut short by a history that cannot be read would say the
			// record ends where it does not.
			return nil, false, err
		}
	}
	if len(out) > limit {
		return out[:limit], true, nil
	}
	return out, false, nil
}
