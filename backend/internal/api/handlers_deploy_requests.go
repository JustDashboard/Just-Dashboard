package api

import (
	"encoding/csv"
	"fmt"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accesslog"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// The two readings a deployment's Logs page needs that its container's output
// cannot give: what the proxy served, and what Docker did to the container.
//
// Both are about the same deployment over the same window, which is why they
// are one file: a spike of 502s and a restart at the same minute are one event
// described from two sides, and the page draws them on one timeline.

// requestFilterFrom parses the question. It is deliberately the same shape as
// the log filter beside it — a window, a set of chips, a substring — so that
// moving between the Requests and Output views does not mean learning a second
// set of controls.
//
// The row limit, the pages flag and the window are refused when they are there
// and cannot be read: a window left out answers a different question, with a
// 200, and the caller cannot tell.
func requestFilterFrom(q url.Values) (accesslog.Filter, error) {
	query := httpx.QueryOf(q)
	filter := accesslog.Filter{
		Path:   strings.TrimSpace(q.Get("path")),
		Host:   strings.TrimSpace(q.Get("host")),
		Client: strings.TrimSpace(q.Get("client")),
		// A family ("Chrome", "Googlebot") and a site ("www.google.com"), the
		// values the Agents and Came from lists rank, so a row of either is a
		// filter like every other list's.
		Agent:   strings.TrimSpace(q.Get("agent")),
		Referer: strings.TrimSpace(q.Get("referer")),
		Limit:   query.Int("limit", 500, 1, requestRowsMax),
		Since:   query.Time("since"),
		Until:   query.Time("until"),
	}
	if methods := q.Get("methods"); methods != "" {
		filter.Methods = strings.Split(strings.ToUpper(methods), ",")
	}
	if classes := q.Get("classes"); classes != "" {
		filter.Classes = strings.Split(strings.ToLower(classes), ",")
	}
	for _, code := range strings.Split(q.Get("status"), ",") {
		if n, err := strconv.Atoi(strings.TrimSpace(code)); err == nil && n >= 100 && n <= 599 {
			filter.Status = append(filter.Status, n)
		}
	}
	filter.MinMs, _ = strconv.ParseFloat(q.Get("minMs"), 64)
	filter.MaxMs, _ = strconv.ParseFloat(q.Get("maxMs"), 64)
	filter.PagesOnly = query.Bool("pages")
	if err := query.Err(); err != nil {
		return accesslog.Filter{}, err
	}
	// One side of the audience (accesslog.IsPerson). Refused when it names
	// neither: "people" spelt another way answered with everyone is the wrong
	// figure under the right heading.
	switch who := strings.ToLower(strings.TrimSpace(q.Get("who"))); who {
	case "", accesslog.WhoPeople, accesslog.WhoBots:
		filter.Who = who
	default:
		return accesslog.Filter{}, &httpx.APIError{Status: http.StatusBadRequest, Code: "bad_request",
			Message: "who must be people or bots", Field: "who"}
	}
	// An unbounded read walks the whole retained record to answer a question
	// about "now", which on a busy deployment is tens of millions of lines.
	// A default window keeps the common case instant and is reported back, so
	// an empty answer is never read as "nothing ever happened".
	if filter.Since.IsZero() && filter.Until.IsZero() {
		filter.Since = time.Now().Add(-24 * time.Hour).UTC()
	}
	return filter, nil
}

// requestRowsMax is the most rows one window of the request record returns,
// which is accesslog's own bound: more is refused rather than answered with
// the default.
const requestRowsMax = 5000

func (s *Server) handleDeploymentRequests(w http.ResponseWriter, r *http.Request) error {
	environmentID, err := s.deploymentEnvironment(r)
	if err != nil {
		return err
	}
	filter, err := requestFilterFrom(r.URL.Query())
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	var record deploy.RequestRecord
	if s.modules.requests != nil {
		record = s.modules.requests
	}
	window := deploy.ObserveRequests(ctx, record, environmentID, filter)
	httpx.JSON(w, http.StatusOK, window)
	return nil
}

// handleDeploymentRequestStream is the live tail of the request record.
func (s *Server) handleDeploymentRequestStream(w http.ResponseWriter, r *http.Request) error {
	environmentID, err := s.deploymentEnvironment(r)
	if err != nil {
		return err
	}
	if s.modules.requests == nil {
		return httpx.BadRequest("the proxy is unavailable, so requests cannot be followed")
	}
	return s.followRequests(w, r, deploy.RouteNameFor(environmentID),
		"The request record could not be followed. Open Proxy to check the ingress is running.")
}

// handleDeploymentRequestExport streams the window as CSV.
func (s *Server) handleDeploymentRequestExport(w http.ResponseWriter, r *http.Request) error {
	environmentID, err := s.deploymentEnvironment(r)
	if err != nil {
		return err
	}
	if s.modules.requests == nil {
		return httpx.BadRequest("the proxy is unavailable, so requests cannot be exported")
	}
	return s.exportRequests(w, r, deploy.RouteNameFor(environmentID), fmt.Sprintf("requests-%d", environmentID))
}

// followRequests is the live tail of one route's record — a deployment's or
// a site's, which are one loop over two routes.
//
// It continues from the cursor the window handed the page — a sequence, not a
// timestamp — so the rows that arrived between the window being read and the
// socket opening are neither missed nor sent twice, and two requests in the
// same second (which is every request, in nginx's format) are two. The store
// is the only reader: the socket asks it for what is new a few times a second,
// and the store reads the file at most that often however many sockets and
// pollers are open on the route.
func (s *Server) followRequests(w http.ResponseWriter, r *http.Request, route, failure string) error {
	filter, err := requestFilterFrom(r.URL.Query())
	if err != nil {
		return err
	}
	// A live tail has no window: the rows are the ones arriving now, and a
	// since bound copied from the history view would silently drop them all
	// on a host whose clock differs from the browser's.
	filter.Since, filter.Until = time.Time{}, time.Time{}
	after := accesslog.FromNow
	if raw := r.URL.Query().Get("after"); raw != "" {
		if n, err := strconv.ParseUint(raw, 10, 64); err == nil {
			after = n
		}
	}

	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	facts, err := s.modules.requests.Facts(ctx, route)
	if err != nil {
		conn.SendError(failure)
		return nil
	}
	conn.Send("meta", map[string]any{
		"driver": facts.Driver, "format": facts.Format, "latency": facts.Latency,
	})

	ticker := time.NewTicker(400 * time.Millisecond)
	defer ticker.Stop()
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
		}
		batch, cursor, err := s.modules.requests.After(ctx, route, after, filter, 500)
		if err != nil {
			// One failed read is a hiccup; a run of them is the proxy or its
			// log gone, and the page should hear that rather than watch a
			// silent socket.
			if failures++; failures >= 10 {
				conn.SendError(failure)
				return nil
			}
			continue
		}
		failures = 0
		after = cursor
		if len(batch) > 0 {
			conn.Send("requests", batch)
		}
	}
}

// exportRequests streams one route's window as CSV. Streamed rather than
// buffered because the whole point of a download is a window bigger than the
// page shows, and the row limit is the store's export bound rather than the
// table's. A site's download and a deployment's share the columns, so they
// open in the same spreadsheet.
func (s *Server) exportRequests(w http.ResponseWriter, r *http.Request, route, stem string) error {
	filter, err := requestFilterFrom(r.URL.Query())
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q",
		fmt.Sprintf("%s-%s.csv", stem, time.Now().UTC().Format("20060102-150405"))))
	writer := csv.NewWriter(w)
	_ = writer.Write(requestCSVHeader)
	_, err = s.modules.requests.Export(ctx, route, filter, 0, func(e accesslog.Entry) {
		_ = writer.Write(requestCSVRow(e))
	})
	writer.Flush()
	if err != nil {
		// The headers are sent; the body says what happened where a status no
		// longer can.
		fmt.Fprintf(w, "# export stopped: the request record could not be read\n")
	}
	return nil
}

// csvText is a cell a stranger wrote — a user agent, a referer, a path — made
// safe to open in a spreadsheet, which runs a cell that starts like a formula.
// A leading quote is the spreadsheets' own way to say "this is text".
func csvText(v string) string {
	if v != "" && strings.ContainsRune("=+-@\t\r", rune(v[0])) {
		return "'" + v
	}
	return v
}

// requestCSVHeader and requestCSVRow are the one spelling of a request as a
// CSV row, shared by every download of a request record.
var requestCSVHeader = []string{"time", "method", "path", "query", "status", "durationMs", "size", "client", "host", "proto", "tls", "userAgent", "referer"}

func requestCSVRow(e accesslog.Entry) []string {
	duration := ""
	if ms, ok := e.Duration(); ok {
		duration = strconv.FormatFloat(ms, 'f', 3, 64)
	}
	return []string{
		e.At().Format(time.RFC3339Nano), csvText(e.Method), csvText(e.Path), csvText(e.Query), strconv.Itoa(e.Status), duration,
		strconv.FormatInt(e.Size, 10), csvText(e.RemoteIP), csvText(e.Host), csvText(e.Proto), strconv.FormatBool(e.TLS),
		csvText(e.UserAgent), csvText(e.Referer),
	}
}

// handleDeploymentRunTraffic compares the traffic either side of a run's
// activation, beside the container metrics the run page already shows.
func (s *Server) handleDeploymentRunTraffic(w http.ResponseWriter, r *http.Request) error {
	projectID, runID, err := deploymentRunIDs(r)
	if err != nil {
		return err
	}
	snapshot, err := s.modules.deployRuns.Snapshot(r.Context(), runID)
	if err != nil {
		return mapDeployError(err)
	}
	if snapshot.Run.ProjectID != projectID {
		return mapDeployError(deploy.ErrRunNotFound)
	}
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	var record deploy.RequestRecord
	if s.modules.requests != nil {
		record = s.modules.requests
	}
	httpx.JSON(w, http.StatusOK, deploy.ObserveRunTraffic(ctx, record, *snapshot, time.Now().UTC()))
	return nil
}

// handleDeploymentTrafficPulse is every project's last hour at once, for the
// fleet's cards. Cached to the minute per route: twenty cards polling every
// ten seconds must not become twenty file reads every ten seconds.
func (s *Server) handleDeploymentTrafficPulse(w http.ResponseWriter, r *http.Request) error {
	fleet, err := s.modules.deployRuns.Fleet(r.Context(), deploy.QueueBudget{
		Heavy: s.Cfg.DeployHeavySlots,
		Light: s.Cfg.DeployLightSlots,
	})
	if err != nil {
		return httpx.Internal(err)
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	var record deploy.CachedRecord
	if s.modules.requests != nil {
		record = s.modules.requests
	}
	now := time.Now().UTC()
	out := map[string]deploy.TrafficPulse{}
	for _, project := range fleet.Deployments {
		if ctx.Err() != nil {
			break
		}
		out[strconv.FormatInt(project.ID, 10)] = deploy.ObserveTrafficPulse(ctx, record, project.EnvironmentID, now)
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// deploymentLifecycle is what Docker did to this deployment's containers:
// exits with their codes, OOM kills, restart-policy firings and health flips.
//
// It is the third of the page's three questions. A container that is silent
// because the application logs nothing and a container that is silent because
// it died four minutes ago look identical in a log tail, and this is the
// reading that tells them apart.
//
// The answer is read from two places: the ring in memory, which has the
// moment, and the store, which has the month. A restart of the dashboard
// used to empty the record — the exit at four in the morning was gone by the
// time anybody asked at nine — and the record now begins at RecordSince
// rather than at the process.
type deploymentLifecycle struct {
	Status string `json:"status"`
	Reason string `json:"reason,omitempty"`
	// Watching reports whether the event stream is connected, so an empty
	// feed can say "nothing happened" rather than leaving the reader to guess
	// whether anybody was listening.
	Watching bool `json:"watching"`
	// Since is when this process connected to the stream: what the ring
	// holds from. The record itself reaches back to RecordSince.
	Since *time.Time `json:"since,omitempty"`
	// RecordSince is the oldest event the store holds for any deployment —
	// how far back the feed can see. Absent until the first event is kept.
	RecordSince *time.Time `json:"recordSince,omitempty"`
	// RetentionDays is how long an event is kept, so the footer can say what
	// the record is rather than leave the reader to infer it.
	RetentionDays int             `json:"retentionDays"`
	Events        []dockerx.Event `json:"events"`
}

// deploymentEventKinds is what a deployment owns that the daemon emits events
// about. Containers are the reading the page exists for; a network vanishing
// under a running deployment is the other thing worth hearing, and `ownsEvent`
// below is what makes recognising one possible at all.
var deploymentEventKinds = []string{"container", "network"}

// ownsEvent reports whether an event happened to something this environment
// owns: a container by the dashboard's labels on the event, a network by the
// name this dashboard gave it, since the daemon sends a network's labels on
// no event. The rule is dockerx's (Event.EnvironmentID), because the store
// that keeps a deployment's events past this process asks the same question
// of every event as it arrives, and two spellings of it would be two answers.
//
// A container joining or leaving one of its networks is not one: the store
// never keeps a join, and its container's start and stop already say it. The
// socket's plain subscription is handed none; this holds if it ever is.
func ownsEvent(event dockerx.Event, environmentID int64) bool {
	return !event.JoinsNetwork() && event.OwnedBy(environmentID)
}

// lifecycleQuery is the question the Events view asks, in the two halves it is
// answered in: `kinds` and `search` the buffer can apply while it walks itself,
// `since` this package applies after the owner filter.
type lifecycleQuery struct {
	kinds  []string
	search string
	since  time.Time
}

func lifecycleQueryFrom(q url.Values) (lifecycleQuery, error) {
	out := lifecycleQuery{kinds: deploymentEventKinds, search: strings.TrimSpace(q.Get("search"))}
	if raw := strings.TrimSpace(q.Get("kinds")); raw != "" {
		out.kinds = strings.Split(raw, ",")
	}
	// The window is bounded here rather than in the browser: a reading like
	// "restarts in the last hour" computed during render reads the clock on
	// every re-render, which makes the figure depend on when React happened to
	// paint. Asking the server for the window makes it one answer.
	//
	// A window that is there and cannot be read is refused. It used to be left
	// out, on the reasoning that drawing the whole feed beats refusing to draw
	// it; but "restarts since 09:00" answered with every restart on record is
	// a figure nobody asked for, shown as the one they did.
	since, _, err := httpx.QueryTimeOf(q, "since")
	if err != nil {
		return lifecycleQuery{}, err
	}
	out.since = since
	return out, nil
}

// ownedByEnvironment narrows a slice of the host's buffer to one deployment.
//
// The buffer is host-wide and bounded, so the scan asks for a wide slice and
// narrows it here: one environment's events are a small fraction of a busy
// host's, and asking the buffer for only `limit` of them would return a hundred
// events belonging to other containers and none belonging to this one.
func ownedByEnvironment(events []dockerx.Event, environmentID int64, since time.Time, limit int) []dockerx.Event {
	out := []dockerx.Event{}
	for _, event := range events {
		if !ownsEvent(event, environmentID) {
			continue
		}
		if !since.IsZero() && event.Time.Before(since) {
			continue
		}
		out = append(out, event)
		if len(out) >= limit {
			break
		}
	}
	return out
}

// deploymentLifecycleEvents is the feed's answer: the ring's events this
// environment owns and the store's, as one list newest first with each event
// once. The ring goes first because it is the one with the last few seconds
// in it; the store is what reaches past the ring's bound and past the last
// restart of this process. A store that cannot be read costs the history and
// not the feed: the ring's answer stands alone, as it did before there was a
// store.
//
// An exit somebody asked for comes back settled as the stop it was
// (dockerx.SettleAskedExits), the rule the container and stack pages draw in
// the browser, so a `docker restart`'s 143 is not a crash on the deployment's
// pages while it is a stop on the container's. Below system.admin the labels
// each event carries are then withheld (withholdEvents): the page, its stream
// and the assistant's tool all read it.
func (s *Server) deploymentLifecycleEvents(r *http.Request, environmentID int64, query lifecycleQuery, limit int) []dockerx.Event {
	if limit <= 0 {
		limit = 100
	}
	recent := ownedByEnvironment(
		s.modules.dockerEvents.Recent(eventScanWidth, query.kinds, query.search),
		environmentID, query.since, limit,
	)
	kept, err := s.modules.deployEvents.Find(r.Context(), environmentID,
		dockerx.EventFilter{Kinds: query.kinds, Search: query.search}, query.since, limit)
	if err != nil {
		s.Log.Warn("deployment events could not be read from the store", "environment", environmentID, "error", err)
		return withholdEvents(r, dockerx.SettleAskedExits(recent))
	}
	return withholdEvents(r, dockerx.SettleAskedExits(mergeLifecycleEvents(recent, kept, limit)))
}

// mergeLifecycleEvents joins the ring's slice and the store's into one list,
// newest first and at most limit long, with an event held by both counted
// once. Two copies of one event agree on the daemon's nanosecond, its kind,
// its action and the object it happened to, which is the key the browser
// dedupes on as well. The ring's copy is the one kept, with the store's
// `requested`, which the ring does not carry: the store judged the exit with
// the kill or the stop in hand, and the list may no longer hold either.
func mergeLifecycleEvents(recent, kept []dockerx.Event, limit int) []dockerx.Event {
	seen := make(map[string]int, len(recent)+len(kept))
	out := make([]dockerx.Event, 0, len(recent)+len(kept))
	for _, batch := range [][]dockerx.Event{recent, kept} {
		for _, ev := range batch {
			key := lifecycleKey(ev)
			if at, ok := seen[key]; ok {
				out[at].Requested = out[at].Requested || ev.Requested
				continue
			}
			seen[key] = len(out)
			out = append(out, ev)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Time.After(out[j].Time) })
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

// lifecycleKey is what two copies of one event agree on: the daemon's
// nanosecond, its kind, its action and the object it happened to.
func lifecycleKey(ev dockerx.Event) string {
	return ev.Time.UTC().Format(time.RFC3339Nano) + "|" + ev.Type + "|" + ev.Action + "|" + ev.ID + "|" + ev.Name
}

// eventScanWidth is the whole ring: the owner filter below it is selective
// enough that anything narrower answers a quiet deployment with nothing.
const eventScanWidth = 2000

func (s *Server) handleDeploymentLifecycle(w http.ResponseWriter, r *http.Request) error {
	target, err := s.deploymentTarget(r)
	if err != nil {
		return err
	}
	query, err := lifecycleQueryFrom(r.URL.Query())
	if err != nil {
		return err
	}
	limit, err := httpx.QueryInt(r, "limit", 100, 1, eventScanWidth)
	if err != nil {
		return err
	}
	result := deploymentLifecycle{Status: "unavailable", Events: []dockerx.Event{}}
	if s.modules.dockerEvents == nil {
		result.Reason = "Docker is unavailable on this host, so container lifecycle cannot be observed."
		httpx.JSON(w, http.StatusOK, result)
		return nil
	}
	running, watchingSince, _ := s.modules.dockerEvents.Status()
	result.Status, result.Watching = "available", running
	if !watchingSince.IsZero() {
		result.Since = &watchingSince
	}
	result.RetentionDays = int(s.modules.deployEvents.Retention() / (24 * time.Hour))
	if since, err := s.modules.deployEvents.Since(r.Context()); err == nil && !since.IsZero() {
		result.RecordSince = &since
	}
	result.Events = s.deploymentLifecycleEvents(r, target.EnvironmentID, query, limit)
	s.correlateDeploymentEvents(r, result.Events, target.Name)
	if !running {
		result.Reason = "The Docker event stream is not connected, so this list stops at the last event heard."
	}
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

// handleDeploymentLifecycleStream follows this environment's events as they
// arrive, so the feed moves on the restart rather than up to ten seconds after
// it. The buffered past goes first, for the same reason the host feed's does: a
// tab opened at 09:00 must still show the container that died at 03:00.
//
// Nothing here is correlated against the audit log. A single arriving event
// would cost its own audit query, and the poll beside this socket re-reads the
// same event with its trigger a moment later — which is why the client prefers
// the polled copy when both hold the same event.
func (s *Server) handleDeploymentLifecycleStream(w http.ResponseWriter, r *http.Request) error {
	environmentID, err := s.deploymentEnvironment(r)
	if err != nil {
		return err
	}
	if s.modules.dockerEvents == nil {
		return httpx.BadRequest("Docker is unavailable on this host, so container lifecycle cannot be followed")
	}
	query, err := lifecycleQueryFrom(r.URL.Query())
	if err != nil {
		return err
	}
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	// Subscribed before the past is read, as the host feed is, so an event
	// recorded between the two is sent rather than lost; one the past already
	// holds is not sent again, since the page keeps the copy that came last.
	events, unsubscribe := s.modules.dockerEvents.Subscribe()
	defer unsubscribe()
	recent := s.deploymentLifecycleEvents(r, environmentID, query, 200)
	// An exit a kill or a stop just before it asked for is settled as it
	// passes, the past included, so a stop pressed just before the page
	// opened is a stop here as on the poll; one only the stop after it names
	// is settled by the next poll, whose copy the page prefers.
	settler := dockerx.NewExitSettler()
	sent := make(map[string]bool, len(recent))
	for i := len(recent) - 1; i >= 0; i-- {
		settler.Settle(recent[i])
		sent[lifecycleKey(recent[i])] = true
	}
	if len(recent) > 0 {
		if err := conn.Send("events", recent); err != nil {
			return nil
		}
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case ev, ok := <-events:
			if !ok {
				return nil
			}
			if !ownsEvent(ev, environmentID) || sent[lifecycleKey(ev)] {
				continue
			}
			ev = settler.Settle(ev)
			if err := conn.Send("events", withholdEvents(r, []dockerx.Event{ev})); err != nil {
				return nil
			}
		}
	}
}

// deployCorrelationWindow is how long before a container event an audit entry
// for a release may sit and still be its cause. A release is not an instant:
// the entry is written when the button is pressed and the containers appear
// after the build, which on a cold cache is minutes rather than seconds.
const deployCorrelationWindow = 15 * time.Minute

// correlateDeploymentEvents answers "did something in this dashboard do that"
// for one deployment's containers.
//
// The host feed's match — a name, in a window symmetric around the event —
// answers it for `docker.*` actions and is run first, because an audit entry
// naming this exact container is a better answer than anything below it. It
// finds nothing for a release, though: a deploy is audited against the
// *project* ("lampino"), never the container it goes on to create, and by the
// time that container starts the entry is minutes old. So the second pass
// matches the project's name across a directional window — the entry must come
// before the event, because a release cannot be explained by a button pressed
// after it.
//
// Two actions are never a release's doing however well they line up. The
// kernel's OOM reaper and a health check changing its verdict are the daemon
// reporting something that happened *to* a container, and filing those under
// "this dashboard" would send an operator to the audit log for an answer that
// is not there.
func (s *Server) correlateDeploymentEvents(r *http.Request, events []dockerx.Event, project string) {
	s.correlateEvents(r, events)
	s.correlateSleepEvents(r, events, project)
	project = strings.TrimSpace(project)
	if project == "" {
		return
	}
	s.correlateEventsWith(r, events, "deploy.", deployCorrelationWindow,
		func(entry *audit.Entry, ev *dockerx.Event) bool {
			if strings.TrimSpace(entry.Target) != project || daemonOwnedAction(ev.Action) {
				return false
			}
			lead := ev.Time.Sub(entry.TS)
			return lead >= 0 && lead <= deployCorrelationWindow
		})
}

// daemonOwnedAction reports the events nobody asks for: a container exiting,
// the kernel stopping one, and a health check changing its verdict. `dockerx`
// draws the same line when it decides an event's source.
//
// An exit is on the list because this match is coarse. A release does cause
// one when it recreates a container, and the host feed is right to attribute
// that — it has an audit entry naming the container, seconds away. This pass
// has a project's name and a fifteen-minute window, which a container that
// crashed of its own accord a minute after an unrelated deploy fits perfectly
// well. Labelling a crash "this dashboard did it" is the one error worth
// engineering against: an exit is what the reader came here to explain.
func daemonOwnedAction(action string) bool {
	return action == "die" || action == "oom" || strings.HasPrefix(action, "health_status")
}

// deploymentEnvironment resolves the project in the URL to the environment its
// route and its containers are labelled with. Every reading on this page is
// keyed by the environment rather than the project, because a project with two
// environments serves two different sites.
func (s *Server) deploymentEnvironment(r *http.Request) (int64, error) {
	summary, err := s.deploymentTarget(r)
	if err != nil {
		return 0, err
	}
	return summary.EnvironmentID, nil
}

// deploymentTarget is the same resolution for the readings that need more of
// the deployment than its environment id — the lifecycle feed wants the
// project's name, because that is what an audit entry for a deploy names.
func (s *Server) deploymentTarget(r *http.Request) (*deploy.DeploymentSummary, error) {
	id, err := parseID(r)
	if err != nil {
		return nil, err
	}
	// ?environment= reads a staging environment's route and containers in
	// place of production's; the summary refuses one of another project.
	environmentID, err := environmentQuery(r)
	if err != nil {
		return nil, err
	}
	summary, err := s.modules.deployRuns.EnvironmentDeploymentSummary(r.Context(), id, environmentID, deploy.QueueBudget{
		Heavy: s.Cfg.DeployHeavySlots,
		Light: s.Cfg.DeployLightSlots,
	})
	if err != nil {
		return nil, mapDeployError(err)
	}
	if summary == nil || summary.EnvironmentID <= 0 {
		return nil, httpx.BadRequest("this project has no environment to read requests for")
	}
	return summary, nil
}

// requestRows is one page of a window read backwards.
type requestRows struct {
	Entries []accesslog.Entry `json:"entries"`
	// More reports that older matching requests remain in the window.
	More bool `json:"more"`
}

// handleDeploymentRequestRows reads on past a window's newest rows: the
// matching requests at or before the oldest one the page already shows.
func (s *Server) handleDeploymentRequestRows(w http.ResponseWriter, r *http.Request) error {
	environmentID, err := s.deploymentEnvironment(r)
	if err != nil {
		return err
	}
	filter, err := requestFilterFrom(r.URL.Query())
	if err != nil {
		return err
	}
	query := httpx.QueryOf(r.URL.Query())
	before := query.Time("before")
	skip := query.Int("skip", 0, 0, 1_000_000)
	if err := query.Err(); err != nil {
		return err
	}
	if before.IsZero() {
		return httpx.BadRequest("before is the instant of the oldest request already shown, and is required")
	}
	filter.Until = before
	if s.modules.requests == nil {
		return httpx.BadRequest("the proxy is unavailable, so requests cannot be read")
	}
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	entries, more, err := s.modules.requests.Rows(ctx, deploy.RouteNameFor(environmentID), filter, skip)
	if err != nil {
		return httpx.BadRequest("the request record could not be read")
	}
	httpx.JSON(w, http.StatusOK, requestRows{Entries: entries, More: more})
	return nil
}

// requestRecordReading is one request as the proxy wrote it, or why that is
// no longer to be had.
type requestRecordReading struct {
	Found  bool              `json:"found"`
	Record *accesslog.Detail `json:"record,omitempty"`
}

// handleDeploymentRequestRecord reads one request's whole log entry back from
// the ingress's files. The files are the ingress's to keep: a request older
// than they hold is answered as not found, never from somewhere else.
func (s *Server) handleDeploymentRequestRecord(w http.ResponseWriter, r *http.Request) error {
	environmentID, err := s.deploymentEnvironment(r)
	if err != nil {
		return err
	}
	q := r.URL.Query()
	query := httpx.QueryOf(q)
	want := accesslog.Sought{
		At: query.Time("at"), Method: q.Get("method"), Path: q.Get("path"), Query: q.Get("query"),
		RemoteIP: q.Get("client"), Status: query.Int("status", 0, 100, 999), TraceID: q.Get("trace"),
	}
	if err := query.Err(); err != nil {
		return err
	}
	if want.At.IsZero() || want.Method == "" || want.Path == "" || want.Status == 0 {
		return httpx.BadRequest("at, method, path and status name the request, and are required")
	}
	if s.modules.requests == nil {
		return httpx.BadRequest("the proxy is unavailable, so the request cannot be read")
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	detail, found, err := s.modules.requests.Lookup(ctx, deploy.RouteNameFor(environmentID), want)
	if err != nil {
		// A transport error carries socket paths and daemon addresses.
		return httpx.BadRequest("the proxy's log could not be read")
	}
	out := requestRecordReading{Found: found}
	if found {
		out.Record = &detail
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}
