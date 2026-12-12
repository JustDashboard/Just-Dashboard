package proxysvc

import (
	"context"
	"fmt"
	"os"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// Every error log nginx writes, as one report.
//
// nginx's main error log holds only the lines of sites that name none of
// their own. Every route the dashboard writes for a deployment names its own,
// and so do many hand-written sites, so on a host of such sites the main log
// is empty while their upstream failures sit in files the engine-level
// reading never opened. This reads the main log and each site's own, each
// file once, every one confined as the single-site read confines it.

// What one report costs. The page asks every thirty seconds, and a host's
// logs mostly have nothing new: a file last written before the window opens
// has no line in it and is not opened; a report whose files are unchanged
// since one answered a moment ago is that answer; one report reads at most
// errorReportBudget bytes across every file, so a host of a hundred sites
// does not read a hundred tails of 8 MB on every poll; and one report is
// read at a time, so ten tabs asking at once read it once and the other nine
// are answered from memory, rather than reading ten times the budget.

// errorReportBudget bounds the bytes one report reads across every file. It
// is shared out smallest file first (errorShares), so every file written in
// the window is read as far as its share reaches, rather than the first few
// in the order of their names to the end and the rest not at all. A file cut
// short says so, and the report says its counts are floors. A variable so a
// test can spend it with small files.
var errorReportBudget int64 = 32 << 20

// allErrorsCacheFor is how long a report stands for a window that starts
// within as much of the one it was read for, while its files are unchanged:
// shorter than the page's 30-second poll, so a poll is always fresh, while
// two tabs or a filter changed back and forth share one read.
const allErrorsCacheFor = 25 * time.Second

// errorFile is one file the all-logs read opens, and the sites that name it
// as their own (none for nginx's main log).
type errorFile struct {
	path  string
	sites []SiteLogs
	// stat is the file as it stood before the read; exists false when it
	// could not be stat'ed, and the read then says why.
	stat errorFileStat
}

// errorFileStat is what a cached report is checked against: a file that
// grew, was rolled, or appeared since is a different report.
type errorFileStat struct {
	path     string
	sites    string
	exists   bool
	size     int64
	modified time.Time
}

type allErrorsCache struct {
	mu     sync.Mutex
	report ErrorReport
	files  []errorFileStat
	since  time.Time
	at     time.Time
	// reading is held while a report is read, so the reads are one at a
	// time (acquire). A channel rather than a mutex, so a request that ends
	// while it waits stops waiting.
	once    sync.Once
	reading chan struct{}
	// gen counts the reports put, so a request that waited for a read can
	// tell one was finished while it waited (sharedSince).
	gen uint64
}

func (c *allErrorsCache) generation() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.gen
}

// sharedSince is the report a read that finished while the caller waited
// put, for the same files and a window starting within as much of the
// caller's. Its sizes may differ from what the caller stat'ed: on a host
// whose logs are being written they always do, and a waiter that insisted
// on its own sizes would read the same files again, each in its turn, which
// is what reading one at a time is there to prevent. That read may have
// begun before the caller asked, so what was written in between can be
// missing from it: older than the caller's own read by at most one read's
// length (the handler's 30 seconds), and the page's next poll reads it.
func (c *allErrorsCache) sharedSince(asked uint64, files []errorFileStat, since time.Time) (ErrorReport, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.gen == asked || c.at.IsZero() || since.Sub(c.since).Abs() >= allErrorsCacheFor ||
		!slices.EqualFunc(files, c.files, sameErrorFile) {
		return ErrorReport{}, false
	}
	return c.report.clone(), true
}

// sameErrorFile is whether two stats are of the same file named by the same
// sites, whatever its size and time.
func sameErrorFile(a, b errorFileStat) bool { return a.path == b.path && a.sites == b.sites }

// acquire waits for the report being read, if one is, and holds the read for
// the caller until release is called; it gives up when ctx ends.
func (c *allErrorsCache) acquire(ctx context.Context) (release func(), err error) {
	c.once.Do(func() { c.reading = make(chan struct{}, 1) })
	// A free read is taken whatever ctx says, so a request that is already
	// over still answers with what it could list, as it did before the wait.
	select {
	case c.reading <- struct{}{}:
		return func() { <-c.reading }, nil
	default:
	}
	select {
	case c.reading <- struct{}{}:
		return func() { <-c.reading }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

func (c *allErrorsCache) get(files []errorFileStat, since, now time.Time) (ErrorReport, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.at.IsZero() || now.Sub(c.at) >= allErrorsCacheFor || now.Before(c.at) ||
		since.Sub(c.since).Abs() >= allErrorsCacheFor || !slices.Equal(files, c.files) {
		return ErrorReport{}, false
	}
	return c.report.clone(), true
}

func (c *allErrorsCache) put(files []errorFileStat, since, now time.Time, report ErrorReport) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.report, c.files, c.since, c.at = report.clone(), files, since, now
	c.gen++
}

// clone copies the slices a caller might append to, so a cached report is
// never written through.
func (r ErrorReport) clone() ErrorReport {
	r.Groups = append([]ErrorGroup(nil), r.Groups...)
	if r.Sources != nil {
		r.Sources = append([]ErrorSource(nil), r.Sources...)
	}
	return r
}

// AllErrors reads nginx's main error log and every site's own over the window
// since `since`, grouped as SiteErrors groups one log, with each group stamped
// with the site whose own log it came from.
func (s *Service) AllErrors(ctx context.Context, since time.Time) (ErrorReport, error) {
	return s.allErrorsAt(ctx, since, time.Now())
}

func (s *Service) allErrorsAt(ctx context.Context, since, now time.Time) (ErrorReport, error) {
	report := ErrorReport{Scope: "all", Since: since, Groups: []ErrorGroup{}, Sources: []ErrorSource{}}
	files := []errorFile{}
	seen := map[string]int{}
	named := s.mainErrorLog(ctx)
	if path, err := confineLog(named); err != nil {
		report.Sources = append(report.Sources, ErrorSource{
			Path: named,
			Note: fmt.Sprintf("nginx's error log is outside %s, which the dashboard does not read.", nginxLogRoot),
		})
	} else {
		report.Path = path
		seen[path] = len(files)
		files = append(files, errorFile{path: path})
	}
	sites := s.AllSiteLogs()
	sort.SliceStable(sites, func(i, j int) bool { return sites[i].Site < sites[j].Site })
	for _, logs := range sites {
		if logs.Error == "" {
			continue
		}
		// resolveSiteLog confined it already; this confines it again because
		// a link under the log root may have changed since the site was read.
		path, err := confineLog(logs.Error)
		if err != nil {
			continue
		}
		if i, ok := seen[path]; ok {
			// A site whose log is nginx's main one is covered by it, and its
			// lines stay unattributed as that log's are.
			if files[i].sites != nil {
				files[i].sites = append(files[i].sites, logs)
			}
			continue
		}
		seen[path] = len(files)
		files = append(files, errorFile{path: path, sites: []SiteLogs{logs}})
	}

	stats := make([]errorFileStat, len(files))
	for i := range files {
		files[i].stat = statErrorFile(files[i])
		stats[i] = files[i].stat
	}
	if hit, ok := s.allErrors.get(stats, since, now); ok {
		return hit, nil
	}
	asked := s.allErrors.generation()
	release, err := s.allErrors.acquire(ctx)
	if err != nil {
		return report, err
	}
	defer release()
	// Another request may have read the same files while this one waited.
	if hit, ok := s.allErrors.get(stats, since, now); ok {
		return hit, nil
	}
	if hit, ok := s.allErrors.sharedSince(asked, stats, since); ok {
		return hit, nil
	}

	grouper := newErrorGrouper(&report, since)
	report.Complete = true
	read, cut, short := false, false, false
	var firstErr error
	limits := map[string]string{}
	shares := errorShares(files, since, errorReportBudget)
	// What was read, so a file that grew between its stat and its read never
	// takes the report past its budget.
	var spent int64
	for i, f := range files {
		if err := ctx.Err(); err != nil {
			// What was read is still worth showing; the rest is unread, so
			// every count is a floor.
			report.Complete, cut = false, true
			report.Note = "Not every error log was read before the request ran out of time."
			for _, rest := range files[i:] {
				report.Sources = append(report.Sources, errorSourceOf(rest, "Not read: the request ran out of time."))
			}
			break
		}
		source := errorSourceOf(f, "")
		if f.stat.exists && f.stat.modified.Before(since) {
			// Last written before the window opened: every line in it is
			// older than the window, so there is nothing to open it for.
			read = true
			source.Exists, source.Complete = true, true
			report.Exists = true
			report.Sources = append(report.Sources, source)
			continue
		}
		limit := min(shares[i], errorReportBudget-spent)
		if f.stat.exists && limit <= 0 {
			report.Complete, short = false, true
			source.Exists = true
			source.Note = strings.TrimSpace("Not read: the report had read as much as it reads at once. " + source.Note)
			report.Sources = append(report.Sources, source)
			continue
		}
		lines, reachedStart, exists, n, err := tailRead(f.path, max(limit, 0))
		spent += n
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			source.Note = "This log could not be read."
			report.Complete = false
			report.Sources = append(report.Sources, source)
			continue
		}
		read = true
		source.Exists = exists
		report.Exists = report.Exists || exists
		counted, sawBefore := grouper.add(lines, func(line errorLine) (string, string, bool) {
			site := attributeLine(f.sites, line)
			if site == nil {
				return "", "", true
			}
			limit, ok := limits[site.Site]
			if !ok {
				limit = s.siteBodyLimit(site.File)
				limits[site.Site] = limit
			}
			return site.Site, limit, true
		})
		source.Lines = counted
		source.Complete = reachedStart || sawBefore
		report.Complete = report.Complete && source.Complete
		// Cut by its share of the budget rather than by the 8 MB a file is
		// read to at most: the note says why.
		short = short || (!source.Complete && limit < errorTailBytes)
		report.Sources = append(report.Sources, source)
	}
	if short && !cut {
		report.Note = "Not every error log was read to the start of the window: one report reads at most " + byteSize(errorReportBudget) + " across them."
	}
	grouper.finish()
	if !read && firstErr != nil {
		return report, firstErr
	}
	if !cut && firstErr == nil {
		s.allErrors.put(stats, since, now, report)
	}
	return report, nil
}

// errorShares is how many bytes the report reads from each file: nothing
// from one last written before the window (it is not opened), and for the
// rest the budget shared out smallest first, each at most errorTailBytes. A
// file smaller than its share takes only its size and leaves the rest to the
// larger ones, so fifty quiet logs beside one busy one do not cut the busy
// one to a fiftieth. A file whose size could not be read is given its share
// as if it were large.
func errorShares(files []errorFile, since time.Time, budget int64) []int64 {
	shares := make([]int64, len(files))
	order := make([]int, 0, len(files))
	for i, f := range files {
		if f.stat.exists && f.stat.modified.Before(since) {
			continue
		}
		order = append(order, i)
	}
	size := func(i int) int64 {
		if !files[i].stat.exists {
			return errorTailBytes
		}
		return files[i].stat.size
	}
	sort.SliceStable(order, func(a, b int) bool { return size(order[a]) < size(order[b]) })
	for n, i := range order {
		share := min(int64(errorTailBytes), budget/int64(len(order)-n))
		shares[i] = share
		budget -= min(size(i), share)
	}
	return shares
}

// statErrorFile is the file as the read is about to find it. A file that
// cannot be stat'ed is left to the read, which says why.
func statErrorFile(f errorFile) errorFileStat {
	names := make([]string, 0, len(f.sites))
	for _, site := range f.sites {
		names = append(names, site.Site)
	}
	out := errorFileStat{path: f.path, sites: strings.Join(names, "\x00")}
	if info, err := os.Stat(f.path); err == nil {
		out.exists, out.size, out.modified = true, info.Size(), info.ModTime()
	}
	return out
}

// byteSize says a power-of-two size in the unit it is a whole number of.
func byteSize(n int64) string {
	switch {
	case n >= 1<<20 && n%(1<<20) == 0:
		return fmt.Sprintf("%d MB", n>>20)
	case n >= 1<<10 && n%(1<<10) == 0:
		return fmt.Sprintf("%d KB", n>>10)
	}
	return fmt.Sprintf("%d bytes", n)
}

func errorSourceOf(f errorFile, note string) ErrorSource {
	source := ErrorSource{Path: f.path, Note: note}
	if len(f.sites) > 0 {
		source.Site = f.sites[0].Site
		if len(f.sites) > 1 {
			others := make([]string, 0, len(f.sites)-1)
			for _, other := range f.sites[1:] {
				others = append(others, other.Site)
			}
			source.Note = strings.TrimSpace(source.Note + " Also the own log of " + strings.Join(others, ", ") + ".")
		}
	}
	return source
}

// attributeLine is the site a line from a site's own log belongs to: the one
// file's site, or, when several sites name the same file, the one whose
// server names the line was for, falling back to the first.
func attributeLine(sites []SiteLogs, line errorLine) *SiteLogs {
	if len(sites) == 0 {
		return nil
	}
	if len(sites) > 1 {
		for i := range sites {
			if servesName(sites[i].ServerNames, line.server, line.host) {
				return &sites[i]
			}
		}
	}
	return &sites[0]
}
