package api

import (
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netcapture"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netdiag"
	"github.com/Wayy01/Just-Dashboard/backend/internal/wsx"
	"github.com/go-chi/chi/v5"
)

// Compose can print expanded environment values, including in errors.
// Keep the whole record under the same gate as the command.
func privateJob(kind string) bool {
	return strings.HasPrefix(kind, composeJobPrefix) || privateNetworkJob(kind)
}

func privateNetworkJob(kind string) bool {
	return strings.HasPrefix(kind, netdiag.JobPrefix) || strings.HasPrefix(kind, netcapture.JobPrefix)
}

func (s *Server) mountJobRoutes(r chi.Router) {
	r.Route("/jobs", func(r chi.Router) {
		r.Method(http.MethodGet, "/", s.handle(s.handleJobList))
		r.Method(http.MethodGet, "/{id}", s.handle(s.handleJobGet))
		r.Method(http.MethodGet, "/{id}/stream", s.handle(s.handleJobStream))
		// Stopping a running upgrade needs the capability that started it,
		// which only the job knows, so handleJobCancel asks; service.control
		// is the least any job takes. It is not in the destructive group:
		// interrupting is how you *avoid* a bad outcome, and a typed phrase in
		// front of a stop button is a phrase somebody types while something is
		// going wrong.
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapServiceControl))
			r.Method(http.MethodPost, "/{id}/cancel", s.handle(s.handleJobCancel))
		})
	})
}

func jobVisibleTo(job jobs.Job, p *httpx.Principal) bool {
	if job.OwnerID != 0 {
		return job.OwnerID == vmCloudOwner(p)
	}
	return !privateJob(job.Kind) || p.Can(auth.CapSystemAdmin)
}

func (s *Server) handleJobList(w http.ResponseWriter, r *http.Request) error {
	p := httpx.MustPrincipal(r)
	all := s.modules.jobs.List()
	list := make([]jobs.Job, 0, len(all))
	for _, job := range all {
		if jobVisibleTo(job, p) {
			list = append(list, job)
		}
	}
	diagnosticPrivate(w)
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

func (s *Server) handleJobGet(w http.ResponseWriter, r *http.Request) error {
	job, lines, ok := s.modules.jobs.Get(chi.URLParam(r, "id"))
	if !ok {
		return httpx.ErrNotFound
	}
	if !jobVisibleTo(job, httpx.MustPrincipal(r)) {
		return httpx.ErrForbidden
	}
	if privateJob(job.Kind) || job.OwnerID != 0 {
		diagnosticPrivate(w)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"job": job, "lines": lines})
	return nil
}

func (s *Server) handleJobCancel(w http.ResponseWriter, r *http.Request) error {
	id := chi.URLParam(r, "id")
	job, _, ok := s.modules.jobs.Get(id)
	if !ok {
		return httpx.BadRequest("that operation is not running")
	}
	if needs := jobStopCapability(job); !httpx.MustPrincipal(r).Can(needs) || !jobVisibleTo(job, httpx.MustPrincipal(r)) {
		httpx.SetAudit(r, "job.cancel", id, map[string]any{"kind": job.Kind, "needs": needs})
		return httpx.ErrForbidden
	}
	if privateNetworkJob(job.Kind) {
		if strings.HasPrefix(job.Kind, netcapture.JobPrefix) {
			captureID := strings.Split(strings.TrimPrefix(job.Kind, netcapture.JobPrefix), ".")[0]
			httpx.SetAudit(r, "network.capture.cancel", captureID, map[string]any{"jobId": id})
			if _, err := s.modules.captures.Cancel(r.Context(), captureID); err != nil {
				return mapCaptureError(err)
			}
			httpx.NoContent(w)
			return nil
		}
		parts := strings.Split(strings.TrimPrefix(job.Kind, netdiag.JobPrefix), ".")
		httpx.SetAudit(r, "network.diagnostic.cancel", parts[0], map[string]any{"jobId": id})
		if _, err := s.modules.diagnostics.Cancel(r.Context(), parts[0]); err != nil {
			return mapDiagnosticError(err)
		}
		httpx.NoContent(w)
		return nil
	}
	if !s.modules.jobs.Cancel(id) {
		return httpx.BadRequest("that operation is not running")
	}
	httpx.SetAudit(r, "job.cancel", id, nil)
	httpx.NoContent(w)
	return nil
}

// jobStopCapability is what stopping a job takes. One with none named is a
// record from before jobs named one, and fails closed.
func jobStopCapability(job jobs.Job) auth.Capability {
	if job.Capability == "" || privateJob(job.Kind) {
		return auth.CapSystemAdmin
	}
	return job.Capability
}

// handleJobStream tails a job.
//
// `after` is what makes reconnecting cheap and correct: a client that saw up
// to sequence 400 gets everything after 400 and nothing it already has.
func (s *Server) handleJobStream(w http.ResponseWriter, r *http.Request) error {
	after, err := httpx.QueryInt(r, "after", 0, 0, math.MaxInt)
	if err != nil {
		return err
	}
	id := chi.URLParam(r, "id")

	return s.streamJob(w, r, id, after, nil)
}

// The legacy Compose socket is already upgraded. Its done frame stays
// compatible while a job frame also gives it the id for a safe reconnect.
func (s *Server) streamJob(w http.ResponseWriter, r *http.Request, id string, after int, legacy *wsx.Conn) error {
	job, backlog, lines, unsubscribe, ok := s.modules.jobs.Subscribe(id, after)
	if !ok {
		if legacy != nil {
			legacy.SendError("This operation is no longer in the recent list.")
			return nil
		}
		return httpx.ErrNotFound
	}
	defer unsubscribe()
	if !jobVisibleTo(job, httpx.MustPrincipal(r)) {
		return httpx.ErrForbidden
	}

	conn := legacy
	if conn == nil {
		var err error
		conn, err = s.WS.Upgrade(w, r)
		if err != nil {
			return nil
		}
		defer conn.Close()
	}
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	// A browser subscribes to a personal cloud operation independently
	// of the job. Revoking its sign-in stops the stream, not the runner.
	var check vmSocketCheck
	if job.OwnerID != 0 {
		check = s.vmSocketAccess(r, "", "")
		if _, ok := check(ctx); !ok {
			return nil
		}
		go s.watchVMAccess(ctx, cancel, check)
	}

	// A very short Compose run may already be over. A terminal frame
	// closes its watcher, so send that frame after the retained output.
	if job.EndedAt == nil || !strings.HasPrefix(job.Kind, composeJobPrefix) {
		if err := conn.Send("job", job); err != nil {
			return nil
		}
	}
	if len(backlog) > 0 {
		if err := conn.Send("output", backlog); err != nil {
			return nil
		}
		after = backlog[len(backlog)-1].Seq
	}

	// A build emits hundreds of lines a second and a frame each would spend more
	// time in the socket than in the terminal.
	batch := make([]jobs.Line, 0, 64)
	flush := time.NewTicker(120 * time.Millisecond)
	defer flush.Stop()
	send := func() bool {
		if len(batch) == 0 {
			return true
		}
		if err := conn.Send("output", batch); err != nil {
			return false
		}
		after = batch[len(batch)-1].Seq
		batch = batch[:0]
		return true
	}

	// A burst may fill the subscription channel. Catch up from the
	// retained buffer before advancing the cursor across a gap.
	catchUp := func(retained []jobs.Line) bool {
		for len(retained) > 0 && retained[0].Seq <= after {
			retained = retained[1:]
		}
		if len(retained) == 0 {
			return true
		}
		if conn.Send("output", retained) != nil {
			return false
		}
		after = retained[len(retained)-1].Seq
		return true
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case line, open := <-lines:
			if !open {
				if check != nil {
					if _, ok := check(ctx); !ok {
						return nil
					}
				}
				if !send() {
					return nil
				}
				final, retained, ok := s.modules.jobs.Get(id)
				if !ok || final.EndedAt == nil {
					return nil
				}
				if after < final.Lines && !catchUp(retained) {
					return nil
				}
				conn.Send("job", final)
				if legacy != nil {
					if composeRunnerError(final) {
						conn.SendError(final.Error)
					} else {
						conn.Send("done", map[string]any{"exitCode": final.ExitCode})
					}
				}
				return nil
			}
			if line.Seq <= after {
				continue
			}
			if line.Seq > after+len(batch)+1 {
				if !send() {
					return nil
				}
				_, retained, ok := s.modules.jobs.Get(id)
				if !ok || !catchUp(retained) {
					return nil
				}
				continue
			}
			batch = append(batch, line)
			if len(batch) >= 64 && !send() {
				return nil
			}
		case <-flush.C:
			if !send() {
				return nil
			}
		}
	}
}

// startJob is the shared tail of every handler that hands work to the runner:
// record who asked, and answer 202 with the job so the client can attach.
func (s *Server) startJob(w http.ResponseWriter, r *http.Request, spec jobs.Spec, run jobs.Runner) {
	spec.StartedBy = httpx.MustPrincipal(r).Username()
	job := s.modules.jobs.Start(spec, run)
	httpx.JSON(w, http.StatusAccepted, job)
}
