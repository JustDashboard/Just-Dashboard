package accesslog

import (
	"context"
	"sort"
	"time"
)

// Several records answered as one.
//
// The proxy overview reads the newest requests through every site at once,
// with the filter, readings and rows a single site's page has. Everything a
// Collector counts is a fold that does not care in which order requests
// arrive, so one collector fed every record's matching requests answers the
// readings as if the records were one. The rows are the exception: a single
// record's are "the last fed", which is the newest because a record is read
// oldest to newest, and records read one after another are not. KeepNewest
// swaps that buffer for one that keeps the newest by instant.

// KeepNewest makes the collector keep its rows by instant rather than by the
// order they were fed, for an answer fed several records one after another.
// A record read on its own does not need it and does not pay for it.
func (c *Collector) KeepNewest() {
	c.newest = &newestRows{limit: c.filter.Limit}
}

// newestRows keeps the newest limit requests whatever order they arrive in:
// a min-heap whose root is the oldest kept, so a request older than it is
// turned away at the cost of one comparison and a newer one replaces it.
type newestRows struct {
	limit int
	rows  []keptRow
	fed   uint64
}

// keptRow is a request with the order it was fed in, which breaks a tie
// between two that share an instant — nginx stamps every request to the
// second — the way a single record's rows do: the later one is newer.
type keptRow struct {
	entry Entry
	order uint64
}

func (r keptRow) olderThan(o keptRow) bool {
	if r.entry.at != o.entry.at {
		return r.entry.at < o.entry.at
	}
	return r.order < o.order
}

func (n *newestRows) keep(e Entry) {
	n.fed++
	row := keptRow{entry: e, order: n.fed}
	if len(n.rows) < n.limit {
		n.rows = append(n.rows, row)
		n.up(len(n.rows) - 1)
		return
	}
	if !n.rows[0].olderThan(row) {
		return
	}
	n.rows[0] = row
	n.down(0)
}

func (n *newestRows) up(i int) {
	for i > 0 {
		parent := (i - 1) / 2
		if !n.rows[i].olderThan(n.rows[parent]) {
			return
		}
		n.rows[i], n.rows[parent] = n.rows[parent], n.rows[i]
		i = parent
	}
}

func (n *newestRows) down(i int) {
	for {
		oldest, left, right := i, 2*i+1, 2*i+2
		if left < len(n.rows) && n.rows[left].olderThan(n.rows[oldest]) {
			oldest = left
		}
		if right < len(n.rows) && n.rows[right].olderThan(n.rows[oldest]) {
			oldest = right
		}
		if oldest == i {
			return
		}
		n.rows[i], n.rows[oldest] = n.rows[oldest], n.rows[i]
		i = oldest
	}
}

// sorted is the kept rows newest first, leaving the heap as it was.
func (n *newestRows) sorted() []Entry {
	rows := append([]keptRow(nil), n.rows...)
	sort.Slice(rows, func(i, j int) bool { return rows[j].olderThan(rows[i]) })
	out := make([]Entry, len(rows))
	for i, row := range rows {
		out[i] = row.entry
	}
	return out
}

// Source is one record of a merged answer: the route it is held under, and
// the site its rows are stamped with (Entry.Site).
type Source struct {
	Route string
	Site  string
}

// SourceAnswer is what one record gave a merged answer.
type SourceAnswer struct {
	Source
	Coverage Coverage
	Facts    Facts
	// Matched is how many of the window's matching requests came from this
	// record.
	Matched int
	// Err is why the record could not be read; what it gave before failing
	// stays in the answer, which is then marked as a floor.
	Err error
}

// Merged answers one filter over several records as one window: readings
// over every record's matching requests, and the newest Limit of them as
// rows, each stamped with its source's site. Each record is read exactly as
// a single-record answer reads it — refreshed at most once per minGap under
// its own lock, its history for what memory no longer holds — one record at
// a time, so no record's lock is held while another is read. A record the
// answer could not read is reported beside the result rather than failing
// it, and an answer whose context ends stops reading the records left. The
// sources are expected to name distinct routes: one read twice would be
// counted twice.
func (s *Store) Merged(ctx context.Context, sources []Source, filter Filter, minGap time.Duration) (*Result, []SourceAnswer) {
	c := NewCollector(filter)
	c.KeepNewest()
	answers := make([]SourceAnswer, 0, len(sources))
	for _, source := range sources {
		answer := SourceAnswer{Source: source}
		if answer.Err = ctx.Err(); answer.Err == nil {
			before := c.total
			var read fedRecord
			read, answer.Err = s.feed(ctx, source.Route, filter, s.now(), minGap, feeding{into: c, site: source.Site})
			answer.Coverage, answer.Facts, answer.Matched = read.coverage, read.facts, c.total-before
			if answer.Err != nil && answer.Matched > 0 {
				c.Truncated()
			}
		}
		answers = append(answers, answer)
	}
	return c.Result(), answers
}
