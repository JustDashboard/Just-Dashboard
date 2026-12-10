package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// The half of the Docker surface that explains rather than reports.
//
// Everything here is derived: a breakdown worked out by walking a filesystem,
// a cause inferred from four facts that individually say nothing, a deploy
// preview assembled by comparing a file against a record of the last one. None
// of it is a reading, so none of it is presented as one — every response
// carries how it was arrived at, and the routes are all lazy, because the cost
// of computing them does not belong in a table that polls.

// handleWritableLayer breaks a container's writable layer down by directory.
//
// Expensive and therefore explicitly asked for: it runs `du` inside the
// container. The result is cached in the client for ten minutes; `refresh=true`
// takes the walk again, which is what "analyze again" after a cleanup means.
//
// With `path` (repeated), it sizes those paths instead — the ones the Storage
// tab lists as not kept — and only those `docker diff` names as written
// (dockerx.MeasureWrittenPaths). Asked for by a press each time, so uncached.
func (s *Server) handleWritableLayer(w http.ResponseWriter, r *http.Request) error {
	refresh, err := httpx.QueryBool(r, "refresh")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()
	var report *dockerx.WritableLayerReport
	if paths := r.URL.Query()["path"]; len(paths) > 0 {
		report, err = s.modules.docker.MeasureWrittenPaths(ctx, httpx.URLParam(r, "id"), paths)
	} else {
		report, err = s.modules.docker.AnalyzeWritableLayer(ctx, httpx.URLParam(r, "id"), refresh)
	}
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.JSON(w, http.StatusOK, report)
	return nil
}

// handleMigrationPlan writes out how to move a directory onto a volume.
//
// It produces a plan and nothing else. Carrying it out means stopping a
// service and copying data the operator has just been told they cannot afford
// to lose, so the dashboard describes every step and the exact commands and
// lets them run it — see dockerx.MigrationPlan for the argument.
func (s *Server) handleMigrationPlan(w http.ResponseWriter, r *http.Request) error {
	path := strings.TrimSpace(r.URL.Query().Get("path"))
	if path == "" {
		return httpx.BadRequest("a path inside the container is required")
	}
	plan, err := s.modules.docker.PlanMigration(r.Context(), httpx.URLParam(r, "id"), path)
	if err != nil {
		if errors.Is(err, dockerx.ErrUnavailable) {
			return s.dockerErr(err)
		}
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, plan)
	return nil
}

// handleStackPreview says what a deploy is expected to change.
func (s *Server) handleStackPreview(w http.ResponseWriter, r *http.Request) error {
	name := httpx.URLParam(r, "name")
	stack, err := s.findStack(r, name)
	if err != nil {
		return err
	}
	current, err := s.stackComposeFile(stack)
	if err != nil {
		return err
	}
	previous, _ := s.modules.dockerDeploys.Latest(r.Context(), stack.Name)
	if previous != nil && s.withheldRecordFile(previous) {
		// Its lines would reach the reader as the diff.
		previous.Config, previous.OtherFiles = "", nil
	} else if previous != nil {
		previous.OtherFiles = s.readableRecordFiles(previous.OtherFiles)
	}

	action := r.URL.Query().Get("action")
	if action == "" {
		action = "up"
	}
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	facts := s.previewFacts(ctx, stack, httpx.MustPrincipal(r).Can(auth.CapSystemAdmin))
	facts.Others, facts.Unread = s.stackOtherFiles(stack)
	httpx.JSON(w, http.StatusOK,
		s.modules.docker.PreviewDeploy(ctx, stack, current.Content, previous, action, facts))
	return nil
}

// handleStackDeployments lists what this dashboard has recorded for a stack.
func (s *Server) handleStackDeployments(w http.ResponseWriter, r *http.Request) error {
	name := httpx.URLParam(r, "name")
	list, err := s.modules.dockerDeploys.List(r.Context(), name, 50)
	if err != nil {
		return httpx.Wrap(http.StatusInternalServerError, "history_failed", err)
	}
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

// handleStackDeployment returns one record with its compose file, which is
// what a rollback would restore and what the operator has to read first.
func (s *Server) handleStackDeployment(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.ParseInt(httpx.URLParam(r, "id"), 10, 64)
	if err != nil {
		return httpx.BadRequest("a deployment id is required")
	}
	record, err := s.modules.dockerDeploys.Get(r.Context(), id)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.ErrNotFound
	}
	if err != nil {
		return httpx.Wrap(http.StatusInternalServerError, "history_failed", err)
	}
	if record.Project != httpx.URLParam(r, "name") {
		// The id is global and the route is scoped to a stack. Refusing the
		// mismatch rather than serving it keeps a deployment id from being a
		// way to read another stack's compose file, which may hold anything.
		return httpx.ErrNotFound
	}

	// What a rollback would actually be able to do. An image that is no longer
	// on this host and no longer in its registry cannot be restored, and
	// saying so before the operator commits is the difference between a
	// rollback and an outage.
	out := struct {
		*dockerx.StackDeployment
		Restorable bool     `json:"restorable"`
		Missing    []string `json:"missing"`
		// Withheld says the file was recorded from a folder outside
		// JD_FILE_ROOTS, so it is not sent: Files would not read it either.
		Withheld bool `json:"withheld,omitempty"`
	}{StackDeployment: record, Restorable: true, Missing: []string{}}
	if s.withheldRecordFile(record) {
		record.Config, out.Withheld = "", true
	}
	for service, digest := range record.ImageDigests {
		if digest == "" {
			continue
		}
		if _, err := s.modules.docker.InspectImage(r.Context(), digest); err != nil {
			out.Restorable = false
			out.Missing = append(out.Missing, service+" ("+digest+")")
		}
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// handleCleanupPreview measures each category of removable object.
func (s *Server) handleCleanupPreview(w http.ResponseWriter, r *http.Request) error {
	preview, err := s.modules.docker.PreviewCleanup(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.JSON(w, http.StatusOK, preview)
	return nil
}

// handleCleanupRun carries out the selected categories.
//
// The route is behind the destructive gate for every selected category.
func (s *Server) handleCleanupRun(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Categories []string `json:"categories"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if len(req.Categories) == 0 {
		return httpx.BadRequest("choose at least one category to remove")
	}
	reports, err := s.modules.docker.RunCleanup(r.Context(), req.Categories)
	if err != nil {
		return s.dockerErr(err)
	}
	var reclaimed int64
	for _, rep := range reports {
		reclaimed += int64(rep.SpaceReclaimed)
	}
	httpx.SetAudit(r, "docker.cleanup", strings.Join(req.Categories, ","),
		map[string]any{"reclaimed": reclaimed, "reports": reports})
	httpx.JSON(w, http.StatusOK, map[string]any{"reports": reports, "reclaimed": reclaimed})
	return nil
}
