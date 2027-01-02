package accesslog

import (
	"context"
	"errors"
	"math"
	"slices"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// The record, kept rather than re-read.
//
// An access log has no index. It is append-only and time-ordered, which means
// the only way to answer "the last hour" from the file is to read from
// somewhere before the last hour to the end — and with nothing to say where
// that is, the honest read was the last 24 MB every time. Two pollers on one
// page made that two scans a minute of the same bytes to produce the same
// figures, and a busy deployment's hour would not fit in the window anyway.
//
// The fix is the one the metrics recorder and the Docker event log already
// made: this process is long-running and already attached to the thing
// producing the record, so it should read each byte once and keep what it
// parsed. A route's record is seeded from what is on disk, then advanced by
// reading only what was appended since — a stat and a short read, not a scan
// — and every question is answered from memory: a time-ordered slice with a
// running high-water mark that a window is found in by binary search. The
// live tail continues from a sequence number rather than a timestamp, which
// is exact where "newer than the last one I saw" is not.
//
// What is kept is bounded by count and by age, and a route nobody has asked
// about for half an hour is dropped whole. The memory is the cost of the
// page being instant, and it goes away when nobody is looking.

// FileStat describes one generation of a record on disk. Identity is the
// inode: it changes when the ingress rolls the file, and it is what tells a
// reader that the bytes at a path are no longer the bytes it was following.
type FileStat struct {
	Exists   bool
	Identity string
	Size     int64
	Modified time.Time
}

// Reader is one route's record as bytes, however it is stored. Rotation is
// the reason it is not an io.Reader: the file at the path is replaced under
// the reader, and the tail of the old generation has to be found again by
// what it is rather than where it was.
type Reader interface {
	// Read hands whole lines from `offset` of the generation carrying
	// `identity` — the live file when identity is empty — to fn, reading at
	// most `limit` bytes; limit zero reads nothing and only reports. It
	// returns the generation it read (Exists false when no file carries that
	// identity any more), the live file as it stood, and the offset just past
	// the last whole line handed over — a line still being written is left for
	// the next read.
	Read(ctx context.Context, identity string, offset, limit int64, fn func(string)) (read, live FileStat, next int64, err error)
	// Rolled lists the rolled generations still on disk, oldest first.
	Rolled(ctx context.Context) ([]FileStat, error)
}

// Facts are what the page needs to know about where a record comes from,
// because the two ingress drivers do not record the same things.
type Facts struct {
	Driver  string `json:"driver,omitempty"`
	Format  Format `json:"format,omitempty"`
	Latency bool   `json:"latency"`
	Path    string `json:"path,omitempty"`
	// Where the same server says why it failed a request. The record says a
	// request was answered 502; Caddy's runtime log on the ingress
	// container's output, or the error file nginx writes beside the site's
	// access log, says the upstream refused the connection. At most one is
	// set, by the driver that writes it.
	Container string `json:"container,omitempty"`
	ErrorLog  string `json:"errorLog,omitempty"`
}

// Opener resolves a route to its record. It is called once per route the
// store is asked about, and again after a read failed or a cut record needs
// its older files — discovery costs a Docker inspection and is not something
// to repeat per poll.
type Opener func(ctx context.Context, route string) (Reader, Facts, error)

// Coverage says what the held record is, so an empty answer can explain
// itself: whether a record exists at all, how far back what is held reaches,
// whether that is the whole retained record or a tail of it, and how fresh
// it is.
type Coverage struct {
	Exists   bool       `json:"exists"`
	From     *time.Time `json:"from,omitempty"`
	To       *time.Time `json:"to,omitempty"`
	Held     int        `json:"held"`
	Complete bool       `json:"complete"`
	// Cursor is the newest request's sequence, for a live tail to continue
	// from exactly.
	Cursor      uint64    `json:"cursor"`
	RefreshedAt time.Time `json:"refreshedAt,omitzero"`
	// Stale reports that this answer is from the last successful read because
	// the current one failed — served rather than refused, since the figures
	// are still true of the moment they describe.
	Stale bool `json:"stale,omitempty"`
	// History is what the request history keeps of the route, where the
	// store has one (history.go). With it, From is the earliest request the
	// answer could draw on, in the history or in memory, and Complete says
	// whether anything the window covers is known to be missing.
	History *History `json:"history,omitempty"`
}

// Window is one answer: the rows and readings, what they cover, and where the
// record came from.
type Window struct {
	Result   *Result
	Coverage Coverage
	Facts    Facts
}

// FromNow asks After for only what arrives from here on.
const FromNow = ^uint64(0)

const (
	// refreshEvery is the least time between two reads of the same record.
	// Every poller and every live socket on a route shares one refresh.
	refreshEvery = 400 * time.Millisecond
	// seedBudget bounds the first read: the live file and then as many rolled
	// generations as fit, newest first. A quiet deployment's whole retained
	// record is a few megabytes and fits entirely; a busy one gets its most
	// recent 48 MB and a coverage that says so.
	seedBudget = 48 << 20
	// deltaCap bounds one advance. A record that grew by more than this since
	// the last read is read in successive refreshes rather than in one.
	deltaCap = 32 << 20
	// routeCap bounds one route's held requests; storeCap bounds all of them.
	routeCap = 150_000
	storeCap = 300_000
	// recentKept is how far back a record still reaches once the store has had
	// to make room (keepRecent): the hour that the cards, the alerts and the
	// watchers ask of every route in turn, and the time between two of their
	// polls. widestKept bounds what a wider alert can make of it.
	recentKept = 75 * time.Minute
	widestKept = 25 * time.Hour
	// keepFor is the oldest request worth holding — a day past the widest
	// window the page offers.
	keepFor = 8 * 24 * time.Hour
	// idleFor is how long a route goes unasked-about before its record is
	// dropped, and sweepEvery how often that is checked.
	idleFor    = 30 * time.Minute
	sweepEvery = time.Minute
	// internCap bounds the distinct strings a route interns. Past it, new
	// values are kept as they arrive; the common ones are already shared.
	internCap = 20_000
)

// Store keeps the parsed record of every route this process has been asked
// about.
type Store struct {
	open Opener
	// now is injectable so the tests can move time rather than wait for it.
	now func() time.Time

	mu      sync.Mutex
	routes  map[string]*record
	sweptAt time.Time

	// archive, when set, answers the part of a window older than memory
	// holds (history.go), and cache keeps the long windows that read it.
	archive Archive
	cache   windowCache
}

func NewStore(open Opener) *Store {
	return &Store{open: open, now: time.Now, routes: map[string]*record{}}
}

type fileCursor struct {
	identity string
	offset   int64
}

// record is one route's held requests and the position in the file they were
// read up to.
type record struct {
	route  string
	reader Reader
	facts  Facts

	mu      sync.Mutex
	entries []Entry
	// ceil[i] is the largest instant among entries[0..i]. Requests arrive in
	// file order, which is completion order, so two that overlapped can land
	// out of time order by a few milliseconds; a running maximum is monotone
	// regardless, and searching it for a window's start is exact: everything
	// before the index found is older than the window, and the filter decides
	// the rest.
	ceil    []int64
	seqBase uint64
	nextSeq uint64
	cursor  fileCursor
	// seeded says the first read has happened; complete says what is held
	// reaches the start of the retained record — no seed budget cut it, no
	// cap evicted from it, no rotation lost part of it.
	seeded   bool
	complete bool
	exists   bool
	// refreshed is when the record was last successfully advanced; stale is
	// set while the latest attempt failed.
	refreshed time.Time
	stale     bool
	intern    map[string]string
	// cut is set while the record holds only its recent part: every request
	// since then, unix nanoseconds. cutHeld is how many older ones were let go
	// and cutFrom the first of them, so its coverage reads as if they were
	// here: a read that wants them restores them from the files.
	// Dropping more of it (dropOldest) ends that.
	cut     int64
	cutHeld int
	cutFrom time.Time
	// widest is the longest stretch a read for figures has asked about.
	widest time.Duration

	// Under the store's lock, a record once tailed keeps its cursor until
	// the idle sweep. Evicting it whole would restart a drain's sequences.
	tailed bool
	// used and held are read under the store's lock without taking the
	// record's, for the sweep and the global cap.
	used atomic.Int64
	held atomic.Int64
}

func (s *Store) record(route string, now time.Time) *record {
	return s.getRecord(route, now, false)
}

func (s *Store) getRecord(route string, now time.Time, tail bool) *record {
	s.mu.Lock()
	defer s.mu.Unlock()
	if now.Sub(s.sweptAt) >= sweepEvery {
		s.sweptAt = now
		for name, rec := range s.routes {
			if name != route && now.Sub(time.Unix(0, rec.used.Load())) >= idleFor {
				delete(s.routes, name)
			}
		}
	}
	rec := s.routes[route]
	if rec == nil {
		rec = &record{route: route, seqBase: 1, nextSeq: 1, intern: map[string]string{}}
		s.routes[route] = rec
	}
	rec.tailed = rec.tailed || tail
	rec.used.Store(now.UnixNano())
	return rec
}

// enforceCap brings the store within its bound, least recently asked-about
// record first: each is cut to its recent part, and only where that is not
// enough are whole ones dropped. A tailed record keeps its file position
// and its sequences even if some of its recent requests have to go too.
// The route being served is left alone.
//
// Dropping first cost a whole read of every log on every poll. The overview,
// the cards and the alerts ask about every route in the same order, so on a
// host whose logs together exceed the cap the record dropped was always one
// the same poll, or the next, was about to read.
func (s *Store) enforceCap(serving string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var total int64
	others := make([]*record, 0, len(s.routes))
	for name, rec := range s.routes {
		total += rec.held.Load()
		if name != serving {
			others = append(others, rec)
		}
	}
	if total <= storeCap {
		return
	}
	sort.Slice(others, func(i, j int) bool { return others[i].used.Load() < others[j].used.Load() })
	now := s.now()
	for _, rec := range others {
		if total <= storeCap {
			return
		}
		// A record being read keeps what it has: nothing waits for a file
		// under the store's lock.
		if rec.mu.TryLock() {
			total -= int64(rec.keepRecent(now))
			rec.mu.Unlock()
		}
	}
	for _, rec := range others {
		if total <= storeCap {
			return
		}
		if rec.tailed {
			// Leave a tenth free as trim does, so the next arrival does
			// not have to copy another busy record.
			if rec.mu.TryLock() {
				n := len(rec.entries)
				rec.shrink(max(1, n-int(total-storeCap)-n/10))
				total -= int64(n - len(rec.entries))
				rec.mu.Unlock()
			}
			continue
		}
		total -= rec.held.Load()
		delete(s.routes, rec.route)
	}
}

// keepRecent lets go of the requests older than any read for figures asks
// about and says how many that was. The last request always stays: where a
// rolled file is taken up again is worked out from it.
func (r *record) keepRecent(now time.Time) int {
	cut := now.Add(-max(recentKept, min(r.widest, widestKept)*5/4)).UnixNano()
	drop := min(sort.Search(len(r.ceil), func(i int) bool { return r.ceil[i] >= cut }), len(r.entries)-1)
	// Not worth copying the rest for less than a fifth.
	if !r.seeded || drop <= 0 || drop*5 < len(r.entries) {
		return 0
	}
	if r.cut == 0 {
		r.cutFrom = r.entries[0].At()
	}
	r.cut, r.cutHeld = cut, r.cutHeld+drop
	r.discardPrefix(drop)
	return drop
}

// answers says whether what the record holds is all that the filter asks
// for. A record cut to its recent part answers for figures over that part
// and for nothing else.
func (r *record) answers(f Filter) bool {
	return r.cut == 0 || f.FiguresOnly && !f.Since.IsZero() && f.Since.UnixNano() >= r.cut
}

// restore reads back the older requests through the last byte already
// followed. Only advance may consume bytes after that point: a tail may be
// waiting on their sequence numbers, even across a roll or a truncation.
func (r *record) restore(ctx context.Context, s *Store) error {
	reader, facts, err := s.open(ctx, r.route)
	if err != nil {
		return err
	}
	past := &record{reader: reader, intern: map[string]string{}}
	if err := past.seed(ctx, &r.cursor); err != nil {
		return err
	}
	// An earlier eviction can put the start of this record part way into
	// the files. Never restore more than keepRecent let go.
	if extra := len(past.entries) - len(r.entries) - r.cutHeld; extra > 0 {
		past.dropOldest(extra)
	}
	restored := 0
	if n := len(past.entries) - len(r.entries); n > 0 && past.cursor == r.cursor {
		base := r.seqBase - uint64(n)
		for i := range past.entries {
			past.entries[i].Seq = base + uint64(i)
		}
		// If a generation disappeared or changed under the read, keep
		// the known tail rather than replacing it with unrelated rows.
		if slices.Equal(past.entries[n:], r.entries) {
			r.entries, r.ceil, r.intern = past.entries, past.ceil, past.intern
			r.seqBase = base
			r.held.Store(int64(len(r.entries)))
			restored = n
		}
	}
	// A copytruncate can grow past the old offset between polls. If the
	// generation is still there but no longer ends at the request we
	// followed, advance must start at its beginning, keeping nextSeq.
	if restored == 0 && r.cursor.offset > 0 && past.cursor.identity == r.cursor.identity && !r.sameEnd(past) {
		r.cursor.offset = 0
	}
	r.reader, r.facts = reader, facts
	r.complete = r.complete && restored == r.cutHeld
	r.cut, r.cutHeld, r.cutFrom = 0, 0, time.Time{}
	return nil
}

func (r *record) sameEnd(past *record) bool {
	if len(past.entries) == 0 {
		// When only part of the file fit, the last parseable line could
		// be before the read. An empty suffix cannot prove it changed.
		return r.cursor.offset > seedBudget
	}
	last := past.entries[len(past.entries)-1]
	last.Seq = r.nextSeq - 1
	return last == r.entries[len(r.entries)-1]
}

// Forget drops a route's record. A removed deployment's record goes with it
// the next time it is asked for anyway; this is for the caller that knows now.
func (s *Store) Forget(route string) {
	s.mu.Lock()
	delete(s.routes, route)
	s.mu.Unlock()
	s.cache.forget(route)
}

// Window refreshes the route's record — at most once per refreshEvery — and
// answers the filter over it.
func (s *Store) Window(ctx context.Context, route string, filter Filter) (Window, error) {
	return s.window(ctx, route, filter, refreshEvery)
}

func (s *Store) window(ctx context.Context, route string, filter Filter, minGap time.Duration) (Window, error) {
	now := s.now()
	key := ""
	if s.archive != nil {
		key = cacheKey(route, filter, now)
		if hit, ok := s.cache.get(key, now); key != "" && ok {
			return hit, nil
		}
	}
	c := NewCollector(filter)
	read, err := s.feed(ctx, route, filter, now, minGap, feeding{into: c, alone: true})
	if err != nil {
		return Window{}, err
	}
	window := Window{Result: c.Result(), Coverage: read.coverage, Facts: read.facts}
	if key != "" && read.archived {
		s.cache.put(key, window, now)
	}
	return window, nil
}

// feeding is where one record's part of an answer goes: the collector, the
// site its rows are stamped with (none for a record answered on its own),
// and whether the collector is this record's alone, which decides what a
// history that fails part way can still do about it.
type feeding struct {
	into  *Collector
	site  string
	alone bool
	// merged is the routes of the merged answer this record is read for,
	// whose cap Merged settles once each record is read (settleMerged);
	// nil for a record answered on its own, which enforceCap keeps to the
	// cap as it always has.
	merged map[string]bool
}

// fedRecord is what reading one record into a collector found.
type fedRecord struct {
	coverage Coverage
	facts    Facts
	archived bool
}

// feed answers the filter over one route's record into a collector: the
// history's part of the window, then memory's from where the two meet.
func (s *Store) feed(ctx context.Context, route string, filter Filter, now time.Time, minGap time.Duration, to feeding) (fedRecord, error) {
	snap, err := s.snapshot(ctx, route, filter, now, minGap)
	if err != nil {
		return fedRecord{}, err
	}
	if to.merged == nil {
		s.enforceCap(route)
	}
	p := s.plan(ctx, route, filter, snap.span())
	c := to.into
	if p.archive {
		err := s.scanArchive(ctx, route, filter, p, func(e Entry) error {
			c.Feed(to.stamp(e))
			return ctx.Err()
		})
		switch {
		case err == nil:
		case ctx.Err() != nil:
			return fedRecord{}, ctx.Err()
		case to.alone:
			// The history could not be read to the end: the answer is
			// memory's alone, as it was before there was a history.
			*c = *NewCollector(filter)
			p = answerPlan{complete: snap.complete, exists: snap.coverage.Exists, history: p.history}
		default:
			// Other records' requests are in the collector already, so
			// what the history gave stays, memory answers from the cut as
			// planned, and the answer says it is a floor.
			p.complete = false
		}
	}
	for _, entry := range snap.from(filter.Since, p.cut) {
		if err := ctx.Err(); err != nil {
			return fedRecord{}, err
		}
		if entry.at >= p.cut {
			c.Feed(to.stamp(entry))
		}
	}
	c.Format(snap.facts.Format)
	if !p.complete {
		c.Truncated()
	}
	coverage := snap.coverage
	coverage.Complete, coverage.Exists, coverage.History = p.complete, p.exists, p.history
	if p.from != nil {
		coverage.From = p.from
	}
	return fedRecord{coverage: coverage, facts: snap.facts, archived: p.archive}, nil
}

// stamp names the site a row came from. The entry is a copy: a held one is
// published to every reader and never written to.
func (to feeding) stamp(e Entry) Entry {
	if to.site != "" {
		e.Site = to.site
	}
	return e
}

// heldSnapshot is a route's record as one answer reads it, taken under the
// record's lock and read after it is released. Published entries are
// immutable: feed only appends and trim copies into a new backing array, so
// the slices do not copy a 150k-entry record per reader.
type heldSnapshot struct {
	entries  []Entry
	ceil     []int64
	coverage Coverage
	facts    Facts
	complete bool
}

// snapshot refreshes the route's record, at most once per minGap, and takes
// what it holds.
func (s *Store) snapshot(ctx context.Context, route string, filter Filter, now time.Time, minGap time.Duration) (heldSnapshot, error) {
	rec := s.record(route, now)
	rec.mu.Lock()
	defer rec.mu.Unlock()
	if !rec.answers(filter) {
		if err := rec.restore(ctx, s); err != nil {
			return heldSnapshot{}, err
		}
		// Appends since the cut can put the restored record over the
		// route cap even when this poll shares a recent refresh.
		rec.trim(now)
	}
	if filter.FiguresOnly && !filter.Since.IsZero() {
		rec.widest = max(rec.widest, now.Sub(filter.Since))
	}
	if err := rec.refresh(ctx, s, now, minGap); err != nil && len(rec.entries) == 0 && !rec.seeded {
		return heldSnapshot{}, err
	}
	n := len(rec.entries)
	return heldSnapshot{
		entries: rec.entries[:n:n], ceil: rec.ceil[:n:n],
		coverage: rec.coverage(), facts: rec.facts, complete: rec.complete,
	}, nil
}

func (h heldSnapshot) span() heldSpan {
	out := heldSpan{has: len(h.entries) > 0, complete: h.complete, exists: h.coverage.Exists}
	if out.has {
		// Of a record cut to its recent part, where the whole of it began: what
		// was let go is older than anything this read asks for.
		out.from = h.coverage.From.UnixNano()
	}
	return out
}

// from is the held entries that can fall in a window starting at since, and
// at or after cut — the ones before either are older than the running
// maximum says, and the caller drops the few after the index that are not.
func (h heldSnapshot) from(since time.Time, cut int64) []Entry {
	target := int64(math.MinInt64)
	if !since.IsZero() {
		target = since.UnixNano()
	}
	if cut > target {
		target = cut
	}
	if target == math.MinInt64 {
		return h.entries
	}
	return h.entries[sort.Search(len(h.ceil), func(i int) bool { return h.ceil[i] >= target }):]
}

// Export hands every request in the window that matches the filter to fn,
// oldest first, up to limit. It is the whole answer rather than the newest
// rows: a download is for taking the record somewhere else, not for reading
// it here.
func (s *Store) Export(ctx context.Context, route string, filter Filter, limit int, fn func(Entry)) (int, error) {
	now := s.now()
	snap, err := s.snapshot(ctx, route, filter, now, refreshEvery)
	if err != nil {
		return 0, err
	}
	s.enforceCap(route)
	if limit <= 0 {
		limit = 50_000
	}
	p := s.plan(ctx, route, filter, snap.span())
	n := 0
	if p.archive {
		err := s.scanArchive(ctx, route, filter, p, func(e Entry) error {
			if n >= limit {
				return errEnough
			}
			if filter.Match(e) {
				fn(e)
				n++
			}
			return ctx.Err()
		})
		if err != nil && !errors.Is(err, errEnough) {
			// Half a download is not passed off as the whole of one.
			return n, err
		}
	}
	entries := snap.from(filter.Since, p.cut)
	for i := 0; i < len(entries) && n < limit; i++ {
		if err := ctx.Err(); err != nil {
			return n, err
		}
		if entries[i].at >= p.cut && filter.Match(entries[i]) {
			fn(entries[i])
			n++
		}
	}
	return n, nil
}

// Cached answers like Window but is content with a record refreshed within
// maxAge. It is for the readers that ask about many routes at once — the
// fleet's cards — where "fresh to the minute" is plenty and a read of every
// record on every poll would be a read of every record on every poll.
func (s *Store) Cached(ctx context.Context, route string, filter Filter, maxAge time.Duration) (Window, error) {
	return s.window(ctx, route, filter, maxAge)
}

// After refreshes the record and returns, oldest first, the requests numbered
// past `after` that match the filter, up to limit — and the cursor to continue
// from. FromNow returns nothing and only positions the cursor; a cursor behind
// what is held returns everything held, which is a gap the caller can see by
// comparing sequences.
func (s *Store) After(ctx context.Context, route string, after uint64, filter Filter, limit int) ([]Entry, uint64, error) {
	now := s.now()
	rec := s.getRecord(route, now, true)
	rec.mu.Lock()
	defer func() {
		rec.mu.Unlock()
		s.enforceCap(route)
	}()
	if err := rec.refresh(ctx, s, now, refreshEvery); err != nil && len(rec.entries) == 0 && !rec.seeded {
		return nil, 0, err
	}
	start := 0
	switch {
	case after == FromNow:
		start = len(rec.entries)
	case after+1 > rec.seqBase:
		start = int(min(after+1-rec.seqBase, uint64(len(rec.entries))))
	}
	if limit <= 0 {
		limit = 500
	}
	out := make([]Entry, 0)
	for i := start; i < len(rec.entries); i++ {
		if filter.Match(rec.entries[i]) {
			out = append(out, rec.entries[i])
			if len(out) == limit {
				// A full batch can leave more arrivals for the next poll.
				return out, rec.entries[i].Seq, nil
			}
		}
	}
	return out, rec.nextSeq - 1, nil
}

// Facts reports where a route's record comes from, opening it if needed.
func (s *Store) Facts(ctx context.Context, route string) (Facts, error) {
	now := s.now()
	rec := s.record(route, now)
	rec.mu.Lock()
	defer rec.mu.Unlock()
	if rec.reader == nil {
		reader, facts, err := s.open(ctx, route)
		if err != nil {
			return Facts{}, err
		}
		rec.reader, rec.facts = reader, facts
	}
	return rec.facts, nil
}

func (r *record) coverage() Coverage {
	c := Coverage{
		Exists: r.exists, Held: len(r.entries) + r.cutHeld, Complete: r.complete,
		Cursor: r.nextSeq - 1, RefreshedAt: r.refreshed, Stale: r.stale,
	}
	if n := len(r.entries); n > 0 {
		from, to := r.entries[0].At(), time.Unix(0, r.ceil[n-1]).UTC()
		if r.cut != 0 {
			from = r.cutFrom
		}
		c.From, c.To = &from, &to
	}
	return c
}

// refresh brings the record up to date, once per refreshEvery. The caller
// holds the record's lock, so two pollers arriving together do one read.
func (r *record) refresh(ctx context.Context, s *Store, now time.Time, minGap time.Duration) error {
	if minGap < refreshEvery {
		minGap = refreshEvery
	}
	if !r.refreshed.IsZero() && now.Sub(r.refreshed) < minGap {
		return nil
	}
	if r.reader == nil {
		reader, facts, err := s.open(ctx, r.route)
		if err != nil {
			r.stale = r.seeded
			return err
		}
		r.reader, r.facts = reader, facts
	}
	// A refresh can span several files. The slices only grow until the
	// entire read succeeds, so their old headers are enough to roll back
	// the rows and their cursors together, without copying a busy record.
	entries, ceil, seq := r.entries, r.ceil, r.nextSeq
	cursor, exists, complete := r.cursor, r.exists, r.complete
	var err error
	if r.seeded {
		err = r.advance(ctx)
	} else {
		err = r.seed(ctx, nil)
	}
	if err != nil {
		r.cursor, r.exists, r.complete = cursor, exists, complete
		if r.nextSeq != seq {
			// An append may have used spare capacity before growing.
			// Neither that space nor the string table may pin failed rows.
			clear(entries[len(entries):min(cap(entries), len(r.entries))])
			r.entries, r.ceil, r.nextSeq = entries, ceil, seq
			r.intern = map[string]string{}
		}
		r.stale = true
		// A cancelled request is the caller's, not the reader's; anything
		// else is reason to resolve the ingress again next time, since the
		// container this reader was built on may be gone.
		if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			r.reader = nil
		}
		return err
	}
	r.seeded, r.stale, r.refreshed = true, false, now
	r.trim(now)
	r.held.Store(int64(len(r.entries)))
	return nil
}

// seed reads the live file and as many rolled generations as the budget
// allows, newest first, read in the order they were written. During a
// restore the file and offset at end stand in for the live file's end.
func (r *record) seed(ctx context.Context, end *fileCursor) error {
	var live FileStat
	if end == nil {
		_, stat, _, err := r.reader.Read(ctx, "", 0, 0, nil)
		if err != nil {
			return err
		}
		live = stat
	} else {
		live = FileStat{Exists: end.identity != "", Identity: end.identity, Size: end.offset}
	}
	rolled, err := r.reader.Rolled(ctx)
	if err != nil {
		return err
	}
	// The file may have rolled since the cursor was taken. Its tail and
	// any newer generations belong to the next advance.
	if i := generationIndex(rolled, live.Identity); i >= 0 {
		rolled = rolled[:i]
	}
	r.exists = live.Exists || len(rolled) > 0
	if !r.exists {
		r.complete, r.cursor = true, fileCursor{}
		return nil
	}

	// Which generations, and from where in each. The newest is worth the
	// most, so the budget is spent from the live file backwards; a generation
	// the budget only reaches part of is read from that point, and its first
	// partial line is dropped by the parser.
	type piece struct {
		identity string
		from     int64
	}
	var plan []piece
	remaining := int64(seedBudget)
	complete := true
	take := func(f FileStat) {
		if remaining <= 0 {
			complete = false
			return
		}
		from := int64(0)
		if f.Size > remaining {
			from = f.Size - remaining
			complete = false
		}
		remaining -= f.Size - from
		plan = append(plan, piece{f.Identity, from})
	}
	if live.Exists {
		take(live)
	}
	for i := len(rolled) - 1; i >= 0; i-- {
		take(rolled[i])
	}

	// Written oldest first, so the held slice is in time order.
	for i := len(plan) - 1; i >= 0; i-- {
		p := plan[i]
		limit := int64(seedBudget)
		if end != nil && p.identity == end.identity {
			limit = end.offset - p.from
		}
		read, _, next, err := r.reader.Read(ctx, p.identity, p.from, limit, r.feed)
		if err != nil {
			return err
		}
		if live.Exists && p.identity == live.Identity && read.Exists {
			r.cursor = fileCursor{read.Identity, next}
		}
	}
	if !live.Exists {
		r.cursor = fileCursor{}
	}
	r.complete = complete
	return nil
}

// advance reads what was appended since the last read, and follows the file
// across a roll.
func (r *record) advance(ctx context.Context) error {
	read, live, next, err := r.reader.Read(ctx, r.cursor.identity, r.cursor.offset, deltaCap, r.feed)
	if err != nil {
		return err
	}
	switch {
	case !read.Exists && r.cursor.identity != "":
		// The generation being followed is gone before its tail was read —
		// rolled and already deleted, or the route removed. Whatever it
		// carried past the cursor is lost.
		r.complete = false
		r.cursor = fileCursor{}
	case read.Exists && read.Size < r.cursor.offset:
		// Shorter than where the last read ended, same identity: truncated in
		// place, which is what logrotate's copytruncate does. What was written
		// between the last read and the truncation is gone, and what is there
		// now is new.
		r.complete = false
		_, _, next, err = r.reader.Read(ctx, read.Identity, 0, deltaCap, r.feed)
		if err != nil {
			return err
		}
		r.cursor = fileCursor{read.Identity, next}
	case read.Exists:
		r.cursor = fileCursor{read.Identity, next}
	}

	r.exists = live.Exists || read.Exists
	if !live.Exists {
		if !read.Exists {
			r.vanish()
		}
		return nil
	}
	if live.Identity == r.cursor.identity {
		return nil
	}
	return r.rollover(ctx, live)
}

// rollover follows the record onto a new live file. The generation the cursor
// was on has already been read to its end by advance, by identity rather than
// by path, which is what closes the gap a roll would otherwise leave; what
// remains is any generation rolled in between, and the new live file from its
// start.
func (r *record) rollover(ctx context.Context, live FileStat) error {
	rolled, err := r.reader.Rolled(ctx)
	if err != nil {
		return err
	}
	var newest time.Time
	if n := len(r.ceil); n > 0 {
		newest = time.Unix(0, r.ceil[n-1]).UTC()
	}
	// Several generations can share a modification second. Use their
	// order whenever the generation we followed is still there.
	followed := generationIndex(rolled, r.cursor.identity)
	for _, gen := range rolled[followed+1:] {
		// Stop at the live file advance observed. It may have rolled
		// before this listing, or it may roll just after it. In either
		// case later files belong to the next refresh.
		if gen.Identity == live.Identity {
			break
		}
		if followed < 0 && !gen.Modified.After(newest) {
			continue
		}
		read, _, _, err := r.reader.Read(ctx, gen.Identity, 0, deltaCap, r.feed)
		if err != nil {
			return err
		}
		if !read.Exists {
			r.complete = false
		}
	}
	read, _, next, err := r.reader.Read(ctx, live.Identity, 0, deltaCap, r.feed)
	if err != nil {
		return err
	}
	if read.Exists {
		r.cursor = fileCursor{read.Identity, next}
	} else {
		r.complete = false
		r.cursor = fileCursor{}
	}
	return nil
}

func generationIndex(rolled []FileStat, identity string) int {
	return slices.IndexFunc(rolled, func(gen FileStat) bool { return gen.Identity == identity })
}

// vanish empties a record whose files are all gone: the route was removed.
// Sequences keep counting, so a tail that was following it sees nothing
// rather than a replay.
func (r *record) vanish() {
	r.entries, r.ceil = nil, nil
	r.intern = map[string]string{}
	r.cut, r.cutHeld, r.cutFrom = 0, 0, time.Time{}
	r.seqBase = r.nextSeq
	r.cursor = fileCursor{}
	r.seeded, r.complete, r.exists = false, false, false
	r.held.Store(0)
}

// shrink makes room for a merged answer or another tail without losing a
// file cursor. The record no longer reaches the start of what is retained.
func (r *record) shrink(limit int) {
	if drop := len(r.entries) - limit; drop > 0 {
		r.dropOldest(drop)
		r.complete = false
	}
}

// dropOldest lets go of the first drop requests for good. A record cut to its
// recent part (keepRecent) is an ordinary one from here on: it began where its
// cut says only as long as it held every request since then, and a window that
// reaches into what is dropped now has to be told that it does.
func (r *record) dropOldest(drop int) {
	r.cut, r.cutHeld, r.cutFrom = 0, 0, time.Time{}
	r.discardPrefix(drop)
}

func (r *record) discardPrefix(drop int) {
	drop = min(drop, len(r.entries))
	// A substantial cut should release the old paths and agents too. The
	// survivors already share their strings. Start a fresh table for appends
	// rather than hashing every surviving field under the store's lock.
	if drop*10 >= len(r.entries) {
		r.intern = map[string]string{}
	}
	// Never compact an array an aggregator or export may still be reading,
	// or keep its discarded prefix alive by reslicing it.
	r.entries = append([]Entry(nil), r.entries[drop:]...)
	r.ceil = append([]int64(nil), r.ceil[drop:]...)
	r.seqBase += uint64(drop)
	r.held.Store(int64(len(r.entries)))
}

// feed parses one line into the record.
func (r *record) feed(line string) {
	e, ok := Parse(line)
	if !ok {
		return
	}
	e.Method, e.Path, e.Host = r.share(e.Method), r.share(e.Path), r.share(e.Host)
	e.Proto, e.RemoteIP = r.share(e.Proto), r.share(e.RemoteIP)
	e.UserAgent, e.Referer = r.share(e.UserAgent), r.share(e.Referer)
	e.Release, e.User = r.share(e.Release), r.share(e.User)
	e.Seq = r.nextSeq
	r.nextSeq++
	top := e.at
	if n := len(r.ceil); n > 0 && r.ceil[n-1] > top {
		top = r.ceil[n-1]
	}
	r.entries = append(r.entries, e)
	r.ceil = append(r.ceil, top)
}

// share returns the one copy of a string the record already holds, so a
// hundred thousand requests from one browser carry one user agent between
// them rather than a hundred thousand.
func (r *record) share(s string) string {
	if s == "" {
		return ""
	}
	if have, ok := r.intern[s]; ok {
		return have
	}
	if len(r.intern) < internCap {
		r.intern[s] = s
	}
	return s
}

// trim drops what is too old to be asked for and, past the cap, the oldest
// tenth — in one go, so a busy route is not copying its slice per request.
func (r *record) trim(now time.Time) {
	drop := 0
	if cutoff := now.Add(-keepFor).UnixNano(); len(r.ceil) > 0 && r.ceil[0] < cutoff {
		drop = sort.Search(len(r.ceil), func(i int) bool { return r.ceil[i] >= cutoff })
	}
	if len(r.entries)-drop > routeCap {
		drop = len(r.entries) - routeCap + routeCap/10
		r.complete = false
	}
	if drop > 0 {
		r.dropOldest(drop)
	}
}

// ConsumeLines hands every whole line in data to fn and reports how many
// bytes that took — through the last newline, so a line still being written
// is left for the next read to finish. A single line that fills the whole
// read on its own is skipped: nothing a proxy writes is that long, and a
// reader that waited for its newline would wait forever.
func ConsumeLines(data []byte, full bool, fn func(string)) int64 {
	start := 0
	for i, c := range data {
		if c != '\n' {
			continue
		}
		line := data[start:i]
		if n := len(line); n > 0 && line[n-1] == '\r' {
			line = line[:n-1]
		}
		if fn != nil {
			fn(string(line))
		}
		start = i + 1
	}
	if start == 0 && full && len(data) > 0 {
		return int64(len(data))
	}
	return int64(start)
}
