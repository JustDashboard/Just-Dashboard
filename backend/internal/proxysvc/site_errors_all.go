package proxysvc

import (
	"context"
	"fmt"
	"sort"
	"strings"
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

// errorFile is one file the all-logs read opens, and the sites that name it
// as their own (none for nginx's main log).
type errorFile struct {
	path  string
	sites []SiteLogs
}

// AllErrors reads nginx's main error log and every site's own over the window
// since `since`, grouped as SiteErrors groups one log, with each group stamped
// with the site whose own log it came from.
func (s *Service) AllErrors(ctx context.Context, since time.Time) (ErrorReport, error) {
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

	grouper := newErrorGrouper(&report, since)
	report.Complete = true
	read := false
	var firstErr error
	limits := map[string]string{}
	for i, f := range files {
		if err := ctx.Err(); err != nil {
			// What was read is still worth showing; the rest is unread, so
			// every count is a floor.
			report.Complete = false
			report.Note = "Not every error log was read before the request ran out of time."
			for _, rest := range files[i:] {
				report.Sources = append(report.Sources, errorSourceOf(rest, "Not read: the request ran out of time."))
			}
			break
		}
		source := errorSourceOf(f, "")
		lines, reachedStart, exists, err := tailLines(f.path, errorTailBytes)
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
		report.Sources = append(report.Sources, source)
	}
	grouper.finish()
	if !read && firstErr != nil {
		return report, firstErr
	}
	return report, nil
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
