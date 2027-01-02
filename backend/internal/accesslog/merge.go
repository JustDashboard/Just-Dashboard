package accesslog

import (
	"context"
	"sort"
	"strings"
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
//
// An answer that read the history is kept for a while, as window keeps a
// single record's (history.go), keyed on the question and the sources.
func (s *Store) Merged(ctx context.Context, sources []Source, filter Filter, minGap time.Duration) (*Result, []SourceAnswer) {
	now := s.now()
	key := ""
	if s.archive != nil {
		key = cacheKey(mergedCacheRoute(sources), filter, now)
		if hit, ok := s.cache.lookup(key, now); key != "" && ok {
			return hit.window.Result, append([]SourceAnswer(nil), hit.sources...)
		}
	}
	c := NewCollector(filter)
	c.KeepNewest()
	answers := make([]SourceAnswer, 0, len(sources))
	set := make(map[string]bool, len(sources))
	for _, source := range sources {
		set[source.Route] = true
	}
	archived, failed := false, false
	for _, source := range sources {
		answer := SourceAnswer{Source: source}
		if answer.Err = ctx.Err(); answer.Err == nil {
			before := c.total
			var read fedRecord
			read, answer.Err = s.feed(ctx, source.Route, filter, s.now(), minGap, feeding{into: c, site: source.Site, merged: set})
			answer.Coverage, answer.Facts, answer.Matched = read.coverage, read.facts, c.total-before
			if answer.Err != nil && answer.Matched > 0 {
				c.Truncated()
			}
			archived = archived || read.archived
			s.settleMerged(set)
		}
		failed = failed || answer.Err != nil
		answers = append(answers, answer)
	}
	result := c.Result()
	// An answer with a record missing is not one to hand the next poll.
	if key != "" && archived && !failed {
		s.cache.keep(key, cachedWindow{window: Window{Result: result}, sources: append([]SourceAnswer(nil), answers...), at: now})
	}
	return result, answers
}

// mergedCacheRoute is what a merged answer is cached under in place of a
// route: every source in order, in a form no route takes, so Forget of one
// route never matches it — and a removed site changes the list anyway.
func mergedCacheRoute(sources []Source) string {
	var b strings.Builder
	b.WriteString("\x01merged")
	for _, source := range sources {
		b.WriteString("\x01" + source.Route + "\x02" + source.Site)
	}
	return b.String()
}

// settleMerged keeps the store within storeCap while a merged answer reads
// its records. Those records and any followed by a tail keep their cursors.
//
// enforceCap drops the least recently asked-about record, which is right for
// one page reading one record. A merged answer reads the same records in the
// same order every poll, so once they together exceed the cap, the record
// dropped is always the one the next poll reads first: every poll re-read
// every record from the start. Instead, records outside that protected set
// go first, least recently asked-about first, as far as the set leaves room —
// it is given at least half the store — and then the set's largest records
// are trimmed of their oldest requests to an even share of what the smaller
// ones leave, marked incomplete as routeCap's trim marks it. A trimmed
// record keeps its place in the file, so the next poll reads only what was
// appended; what was trimmed, the history still answers.
//
// The bound: after each record of a merged read the store holds at most
// storeCap less a tenth (the tenth is slack, so appends between polls do not
// set off enforceCap on a single-site read); while one record is being read,
// at most storeCap plus that record, which routeCap bounds.
func (s *Store) settleMerged(set map[string]bool) {
	if len(set) == 0 {
		return
	}
	s.mu.Lock()
	var total, outside int64
	type member struct {
		rec  *record
		held int64
	}
	members := make([]member, 0, len(set))
	for name, rec := range s.routes {
		held := rec.held.Load()
		total += held
		if set[name] || rec.tailed {
			members = append(members, member{rec, held})
		} else {
			outside += held
		}
	}
	if total <= storeCap {
		s.mu.Unlock()
		return
	}
	target := int64(storeCap - storeCap/10)
	budget := max(target-outside, target/2)
	for outside > target-budget {
		var oldest *record
		oldestName := ""
		for name, rec := range s.routes {
			if set[name] || rec.tailed {
				continue
			}
			if oldest == nil || rec.used.Load() < oldest.used.Load() {
				oldest, oldestName = rec, name
			}
		}
		if oldest == nil {
			break
		}
		outside -= oldest.held.Load()
		delete(s.routes, oldestName)
	}
	s.mu.Unlock()
	// The budget is shared out smallest first: a record under its share
	// keeps all it holds and leaves the rest to the others, so fifty quiet
	// sites beside three busy ones do not cut the busy ones to a fiftieth.
	sort.Slice(members, func(i, j int) bool { return members[i].held < members[j].held })
	for i, m := range members {
		share := budget / int64(len(members)-i)
		m.rec.mu.Lock()
		m.rec.shrink(int(share))
		budget -= int64(len(m.rec.entries))
		m.rec.mu.Unlock()
	}
}
