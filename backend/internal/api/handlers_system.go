package api

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/metrics"
	"github.com/Wayy01/Just-Dashboard/backend/internal/sysinfo"
	"github.com/go-chi/chi/v5"
)

func (s *Server) mountSystemRoutes(r chi.Router) {
	r.Route("/system", func(r chi.Router) {
		r.Method(http.MethodGet, "/host", s.handle(s.handleSystemHost))
		r.Method(http.MethodGet, "/metrics", s.handle(s.handleSystemMetrics))
		r.Method(http.MethodGet, "/metrics/history", s.handle(s.handleMetricsHistory))
		r.Method(http.MethodGet, "/metrics/storage", s.handle(s.handleStorageHistory))
		r.Method(http.MethodGet, "/metrics/gpus", s.handle(s.handleGPUHistory))
		// Who was using the machine: the recorded workloads over a window,
		// and at chosen moments.
		r.Method(http.MethodGet, "/metrics/workloads", s.handle(s.handleWorkloadHistory))
		r.Method(http.MethodGet, "/metrics/workloads/at", s.handle(s.handleWorkloadsAt))
		// When each filesystem fills, and whose volumes grow fastest.
		r.Method(http.MethodGet, "/metrics/capacity", s.handle(s.handleCapacityForecast))
		r.Method(http.MethodGet, "/metrics/events", s.handle(s.handleMetricsEvents))
		r.Method(http.MethodGet, "/disk-usage", s.handle(s.handleDiskBreakdown))
		r.Method(http.MethodGet, "/stream", s.handle(s.handleSystemStream))
		// The host's alert rules; see mountHostAlertRoutes.
		r.Route("/alerts", s.mountHostAlertRoutes)
		// Renaming the server; see mountHostnameRoutes.
		r.Route("/hostname", s.mountHostnameRoutes)
	})
}

func (s *Server) handleSystemHost(w http.ResponseWriter, r *http.Request) error {
	info, err := s.modules.sys.Host(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, info)
	return nil
}

func (s *Server) handleSystemMetrics(w http.ResponseWriter, r *http.Request) error {
	snap, err := s.modules.sys.Collect(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, snap)
	return nil
}

// handleMetricsHistory serves the recorded past, which is the only part of
// the metrics story that survives the browser tab being closed.
//
// The window is expressed either as a range back from now — the normal case,
// "show me the last 24 hours" — or as an explicit from/to for a client that
// wants to hold a window still while time moves. Either way the server picks
// the bucket width from the number of points asked for, so a week and a minute
// cost the same to render.
func (s *Server) handleMetricsHistory(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.metrics.Enabled() {
		return httpx.Err(http.StatusServiceUnavailable, "metrics_history_disabled",
			"metrics history is not being recorded on this host (JD_METRICS_RETENTION=0)")
	}
	from, to, points, err := historyWindow(r)
	if err != nil {
		return err
	}
	series, err := s.modules.metrics.Range(r.Context(), from, to, points)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, series)
	return nil
}

// handleStorageHistory answers "which filesystem is filling up", which the
// single fullest-mount figure in the host series can summarise but not answer.
func (s *Server) handleStorageHistory(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.metrics.Enabled() {
		return httpx.Err(http.StatusServiceUnavailable, "metrics_history_disabled",
			"metrics history is not being recorded on this host (JD_METRICS_RETENTION=0)")
	}
	from, to, points, err := historyWindow(r)
	if err != nil {
		return err
	}
	series, err := s.modules.metrics.StorageRange(r.Context(), from, to, points)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, series)
	return nil
}

// handleGPUHistory is each graphics processor's utilisation, memory and
// temperature over a window. A host without one answers an empty list.
func (s *Server) handleGPUHistory(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.metrics.Enabled() {
		return httpx.Err(http.StatusServiceUnavailable, "metrics_history_disabled",
			"metrics history is not being recorded on this host (JD_METRICS_RETENTION=0)")
	}
	from, to, points, err := historyWindow(r)
	if err != nil {
		return err
	}
	series, err := s.modules.metrics.GPURange(r.Context(), from, to, points)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, series)
	return nil
}

// handleWorkloadHistory ranks the recorded workloads over a window by one
// measure (by: cpu, memory, disk or network) and returns the heaviest limit of
// them as series, with everything else as the last. With recording off it
// answers recording: false and no workloads rather than an error: the
// Processes page draws its live picture either way, and says why there is no
// past.
func (s *Server) handleWorkloadHistory(w http.ResponseWriter, r *http.Request) error {
	limitParam, err := httpx.QueryInt(r, "limit", 8, 0, math.MaxInt)
	if err != nil {
		return err
	}
	from, to, points, err := historyWindow(r)
	if err != nil {
		return err
	}
	by, err := metrics.ParseWorkloadMeasure(r.URL.Query().Get("by"))
	if err != nil {
		return httpx.BadRequest("by: %v", err)
	}
	limit := min(max(limitParam, 1), 24)
	series, err := s.modules.metrics.WorkloadRange(r.Context(), from, to, points, limit, by)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, series)
	return nil
}

// handleWorkloadsAt answers one or more moments (at, repeated or
// comma-separated, unix seconds or RFC3339) with the recorded sample nearest
// each, so a chart's list of notable moments is one read.
func (s *Server) handleWorkloadsAt(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	by, err := metrics.ParseWorkloadMeasure(q.Get("by"))
	if err != nil {
		return httpx.BadRequest("by: %v", err)
	}
	var instants []time.Time
	for _, v := range q["at"] {
		for _, part := range strings.Split(v, ",") {
			if part = strings.TrimSpace(part); part == "" {
				continue
			}
			at, perr := parseInstant(part)
			if perr != nil {
				return httpx.BadRequest("at: %v", perr)
			}
			instants = append(instants, at)
		}
	}
	if len(instants) == 0 {
		return httpx.BadRequest("at: name at least one moment")
	}
	if len(instants) > 50 {
		return httpx.BadRequest("at: at most 50 moments in one read")
	}
	moments, err := s.modules.metrics.WorkloadsAt(r.Context(), instants, by)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, moments)
	return nil
}

// handleMetricsEvents serves what happened during a window, so a chart can say
// *why* a line moved rather than only that it did.
//
// Unlike the series endpoints this one works with history recording turned
// off: deploys, backups and audited actions are stored regardless of
// JD_METRICS_RETENTION, and the markers are worth having on a live chart too.
// Only the reboot markers, which are inferred from the recorded uptime column,
// go quiet in that configuration.
func (s *Server) handleMetricsEvents(w http.ResponseWriter, r *http.Request) error {
	limit, err := httpx.QueryInt(r, "limit", 200, 0, math.MaxInt)
	if err != nil {
		return err
	}
	from, to, _, err := historyWindow(r)
	if err != nil {
		return err
	}
	if limit > 500 {
		limit = 500
	}
	events, err := s.modules.metrics.Events(r.Context(), from, to, limit)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, events)
	return nil
}

// historyWindow reads the window every history endpoint accepts, so the host
// series and a container's series are asked for the same way.
func historyWindow(r *http.Request) (from, to time.Time, points int, err error) {
	pointsParam, err := httpx.QueryInt(r, "points", 240, 0, math.MaxInt)
	if err != nil {
		return from, to, 0, err
	}
	q := r.URL.Query()

	points = pointsParam
	if points < 2 {
		points = 2
	}
	// The ceiling is about the chart, not the database: a series with more
	// points than the canvas has pixels costs bandwidth to say nothing.
	if points > 2000 {
		points = 2000
	}

	to = time.Now()
	if v := q.Get("to"); v != "" {
		parsed, perr := parseInstant(v)
		if perr != nil {
			return from, to, points, httpx.BadRequest("to: %v", perr)
		}
		to = parsed
	}
	from = to.Add(-time.Hour)
	if v := q.Get("from"); v != "" {
		parsed, perr := parseInstant(v)
		if perr != nil {
			return from, to, points, httpx.BadRequest("from: %v", perr)
		}
		from = parsed
	} else if v := q.Get("range"); v != "" {
		window, werr := metrics.ParseWindow(v)
		if werr != nil {
			return from, to, points, httpx.BadRequest("range: %v", werr)
		}
		from = to.Add(-window)
	}
	if !from.Before(to) {
		return from, to, points, httpx.BadRequest("the requested window ends before it starts")
	}
	return from, to, points, nil
}

// parseInstant accepts either RFC3339 or unix seconds, because the first is
// what a human writes into a URL and the second is what Date.now()/1000 gives
// the frontend without a formatting round trip.
func parseInstant(v string) (time.Time, error) {
	if n, err := strconv.ParseInt(v, 10, 64); err == nil {
		return time.Unix(n, 0), nil
	}
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return time.Time{}, fmt.Errorf("expected unix seconds or an RFC3339 timestamp, got %q", v)
	}
	return t, nil
}

// handleDiskBreakdown answers "what is filling this mount". It is a recursive
// walk, so it runs under a hard deadline and a bound on its work, and answers
// with whatever it measured when either runs out: each entry it did not finish
// says so (partial), its figures then floors.
func (s *Server) handleDiskBreakdown(w http.ResponseWriter, r *http.Request) error {
	limit, err := httpx.QueryInt(r, "limit", 25, 0, math.MaxInt)
	if err != nil {
		return err
	}
	path := r.URL.Query().Get("path")
	if path == "" {
		path = "/"
	}
	if limit < 1 {
		return httpx.BadRequest("limit must be positive")
	}
	if limit > 100 {
		limit = 100
	}
	// The server's mount, not this container's: it is the same question the
	// Files page asks, so it is answered from the same tree.
	resolved, err := s.modules.hostFiles.Resolve(path)
	if err != nil {
		return mapFileError(err)
	}
	select {
	case s.diskScans <- struct{}{}:
		defer func() { <-s.diskScans }()
	default:
		return httpx.Err(http.StatusTooManyRequests, "disk_scan_busy",
			"two disk usage scans are already running")
	}
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	// Each of the scan's workers runs in the host's mount namespace, which a
	// goroutine does not inherit.
	entries, err := sysinfo.DirBreakdown(ctx, resolved, limit, s.modules.onHost)
	if err != nil {
		if errors.Is(err, sysinfo.ErrDirScanLimit) {
			return httpx.Err(http.StatusUnprocessableEntity, "disk_scan_limit",
				fmt.Sprintf("%s holds more than 10,000 entries, more than a breakdown ranks: scan a folder inside it", path))
		}
		return httpx.BadRequest("cannot scan %s: %v", path, err)
	}
	httpx.JSON(w, http.StatusOK, entries)
	return nil
}

// handleSystemStream pushes a metrics snapshot on an interval the client
// chooses within a sane band, so a dashboard tab left open does not sample
// the host harder than it needs to.
func (s *Server) handleSystemStream(w http.ResponseWriter, r *http.Request) error {
	interval := 2 * time.Second
	if v := r.URL.Query().Get("interval"); v != "" {
		if ms, err := strconv.Atoi(v); err == nil {
			interval = clampDuration(time.Duration(ms)*time.Millisecond, time.Second, 30*time.Second)
		}
	}
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil // the upgrader has already written a response
	}
	defer conn.Close()

	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	if host, err := s.modules.sys.Host(ctx); err == nil {
		conn.Send("host", host)
	}
	frames, unsubscribe := s.modules.systemStreams.subscribe(interval, sysinfo.NewCollector().Collect)
	defer unsubscribe()
	for {
		select {
		case <-ctx.Done():
			return nil
		case frame, ok := <-frames:
			if !ok {
				return nil
			}
			if frame.err != nil {
				conn.SendError(frame.err.Error())
				continue
			}
			if err := conn.Send("metrics", frame.snapshot); err != nil {
				return nil
			}
		}
	}
}
