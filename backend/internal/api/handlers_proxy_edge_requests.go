package api

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// Every site's requests, read as one record.
//
// The proxy overview's log opens on the newest requests through the whole
// edge, drawn by the workspace a single site's page uses. So the answer is a
// single site's window — the same filter, readings and rows — over every
// record a site keeps: each nginx site's file, as its own page resolves it,
// and each route on the Docker Caddy ingress, as the traffic summary reads
// it. Each row says which site it came from, and the sites the answer could
// not read are listed with the reason, rather than failing the whole answer.

// edgeRequestAge is how fresh each record must be. The page polls every ten
// seconds, so a poll still sees what arrived since the last one, while two
// tabs, or a filter changed twice in a row, share one read of each file —
// which reads only what the file gained since the read before.
const edgeRequestAge = 5 * time.Second

// edgeRequestWindow is the merged window with the sites it was read from.
// The live-tail cursor in its coverage is zero: there is no tail across
// records, and a page that follows one site's requests does so on its page.
type edgeRequestWindow struct {
	deploy.RequestWindow
	Sites []edgeRequestSite `json:"sites"`
}

// edgeRequestSite is one site the answer considered, named as GET
// /proxy/traffic names it, with how many of the window's requests it gave.
type edgeRequestSite struct {
	Site     string `json:"site"`
	Engine   string `json:"engine"`
	Status   string `json:"status"`
	Reason   string `json:"reason,omitempty"`
	Requests int    `json:"requests"`
	// route is the record the site resolved to; empty when it keeps none.
	route string
	err   error
}

func (s *Server) handleEdgeRequests(w http.ResponseWriter, r *http.Request) error {
	filter, err := requestFilterFrom(r.URL.Query())
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	httpx.JSON(w, http.StatusOK, s.observeEdgeRequests(ctx, filter))
	return nil
}

// observeEdgeRequests answers the filter over every site's record at once.
func (s *Server) observeEdgeRequests(ctx context.Context, filter accesslog.Filter) edgeRequestWindow {
	out := edgeRequestWindow{RequestWindow: deploy.RequestWindow{
		Status: "unavailable", ObservedAt: time.Now().UTC(),
		Entries: []accesslog.Entry{}, Summary: accesslog.Summary{Classes: map[string]int{}, Buckets: []accesslog.Bucket{}},
	}}
	sites := s.edgeRequestSites(ctx)
	sources, readers := edgeRequestSources(sites)
	if len(sources) > 0 && s.modules.requests != nil {
		result, answers := s.modules.requests.Merged(ctx, sources, filter, edgeRequestAge)
		mergeEdgeAnswers(&out.RequestWindow, sites, readers, answers)
		if out.Status == "available" {
			out.Entries, out.Slowest, out.Summary = result.Entries, result.Slowest, result.Summary
		}
	}
	for i := range sites {
		// A site sharing another's log keeps a record as far as that one
		// does; its requests are counted on the other's line.
		if first, ok := readers[sites[i].route]; ok && first != i {
			sites[i].Status = sites[first].Status
		}
		if sites[i].Status != "available" && sites[i].Reason == "" {
			sites[i].Reason = edgeSiteReason(sites[i].err)
		}
	}
	if out.Status != "available" {
		out.Reason = edgeRequestsReason(sites)
	}
	out.Sites = sites
	return out
}

// edgeRequestSites is every site the edge serves and the record each keeps:
// the nginx sites as their own pages resolve them, then the ingress's routes.
func (s *Server) edgeRequestSites(ctx context.Context) []edgeRequestSite {
	sites := []edgeRequestSite{}
	for _, logs := range s.modules.proxy.AllSiteLogs() {
		site := edgeRequestSite{Site: logs.Site, Engine: "nginx", Status: "unavailable"}
		site.route, site.err = s.siteRequestRoute(ctx, logs.Site)
		sites = append(sites, site)
	}
	routes, err := s.modules.proxy.IngressRouteNames(ctx)
	if err != nil {
		s.Log.Warn("ingress routes unreadable for the edge's requests", "err", err)
	}
	for _, route := range routes {
		sites = append(sites, edgeRequestSite{Site: route, Engine: "caddy-ingress", Status: "unavailable", route: route})
	}
	return sites
}

// edgeRequestSources is the records to read, each once: two sites whose
// files name one access log are one record, read for the first and
// counted there. readers maps each route to the site that reads it.
func edgeRequestSources(sites []edgeRequestSite) ([]accesslog.Source, map[string]int) {
	sources := []accesslog.Source{}
	readers := map[string]int{}
	for i, site := range sites {
		if site.route == "" {
			continue
		}
		if first, ok := readers[site.route]; ok {
			sites[i].Reason = "This site writes to the same access log as " + sites[first].Site + ", whose line counts the requests in it."
			continue
		}
		readers[site.route] = i
		sources = append(sources, accesslog.Source{Route: site.route, Site: site.Site})
	}
	return sources, readers
}

// mergeEdgeAnswers marks each site by what its record gave, and the window
// by what they gave together: available when any record exists and was
// read, complete only when every one that was read is, and the driver and
// format only where every one agrees.
func mergeEdgeAnswers(out *deploy.RequestWindow, sites []edgeRequestSite, readers map[string]int, answers []accesslog.SourceAnswer) {
	out.Complete = true
	drivers, formats := map[string]bool{}, map[string]bool{}
	for _, answer := range answers {
		site := &sites[readers[answer.Route]]
		site.Requests = answer.Matched
		if answer.Err != nil && answer.Matched > 0 {
			// Cut partway — the answer's time ran out inside this record —
			// its requests so far are in the window's counts and rows, so
			// the line says it was read, and that the count is a floor.
			site.Status, out.Status, out.Complete = "available", "available", false
			site.Reason = edgePartialReason(answer.Err)
			continue
		}
		if answer.Err != nil {
			site.err, out.Complete = answer.Err, false
			continue
		}
		if !answer.Coverage.Exists {
			site.Reason = "Nothing has been recorded for this site yet. Its access log is written when the site answers its first request."
			continue
		}
		site.Status, out.Status = "available", "available"
		drivers[answer.Facts.Driver], formats[string(answer.Facts.Format)] = true, true
		out.Latency = out.Latency || answer.Facts.Latency
		out.Complete = out.Complete && answer.Coverage.Complete
		mergeCoverage(&out.Coverage, answer.Coverage)
	}
	if out.Status != "available" {
		out.Complete = false
	}
	out.Coverage.Complete = out.Complete
	out.Driver, out.Format = onlyOne(drivers), onlyOne(formats)
}

// mergeCoverage widens the window's coverage by one record's: the span
// between the earliest and the latest any record reaches, everything held,
// and as fresh as the stalest record, since that is what the whole answer
// can claim.
func mergeCoverage(into *accesslog.Coverage, c accesslog.Coverage) {
	if !into.Exists {
		into.Exists, into.RefreshedAt = true, c.RefreshedAt
	}
	if c.From != nil && (into.From == nil || c.From.Before(*into.From)) {
		into.From = c.From
	}
	if c.To != nil && (into.To == nil || c.To.After(*into.To)) {
		into.To = c.To
	}
	into.Held += c.Held
	if !c.RefreshedAt.IsZero() && c.RefreshedAt.Before(into.RefreshedAt) {
		into.RefreshedAt = c.RefreshedAt
	}
	into.Stale = into.Stale || c.Stale
}

// onlyOne is the single value a set holds, or empty when it holds several.
func onlyOne(set map[string]bool) string {
	if len(set) != 1 {
		return ""
	}
	for value := range set {
		return value
	}
	return ""
}

// edgeSiteReason is siteRecordReason, except for a record the answer ran
// out of time before reading, which is the answer's limit, not the site's.
func edgeSiteReason(err error) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return "There was no time left to read this site's record in this answer."
	}
	return siteRecordReason(err)
}

// edgePartialReason is why a site's count is a floor when its record was cut
// partway through.
func edgePartialReason(err error) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return "Its count is partial: the answer ran out of time partway through this site's record."
	}
	return "Its count is partial: this site's record could not be read to the end."
}

// edgeRequestsReason is why the whole answer is empty, in the operator's
// terms: no site at all, no site keeping a record, or records not yet
// written or not readable, which each site's line says.
func edgeRequestsReason(sites []edgeRequestSite) string {
	if len(sites) == 0 {
		return "No site is configured on this host yet."
	}
	for _, site := range sites {
		if site.route != "" {
			return "No site's request record could be read yet. Each site below says why."
		}
	}
	return "No site keeps a request record. Turn a site's access log on in its form to record its requests here."
}
