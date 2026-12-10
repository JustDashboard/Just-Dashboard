package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// The marks the dashboard's own compose project carries, as the Stacks pages
// read them (`dashboardProjects` in the frontend's containers.ts): the name
// docker-compose.yml gives the project, the label it puts on every service,
// and the backend's image from any registry at any tag or digest.
const (
	shippedDashboardProject = "just-dashboard"
	dashboardRoleLabel      = "io.just-dashboard.role"
)

var dashboardBackendImage = regexp.MustCompile(`(^|/)just-dashboard-backend(:|@|$)`)

// refuseDashboardsOwnStack refuses a compose verb, or a save of the compose
// file, on the dashboard's own stack. The pages withhold them, but the
// assistant and any API client act through these routes: a `stop` or `down`
// of it stops the backend that would have to start it again (an explicit stop
// is not undone by `unless-stopped`), and an `up` or a saved file recreates
// the dashboard from under its updater, which is what moves it. Reading it
// stays open. The updater and Restart the dashboard run compose themselves
// (selfupdate, selfconfig), never through these routes, so nothing they do
// passes here. Docker that cannot be listed refuses: the check fails closed.
func (s *Server) refuseDashboardsOwnStack(ctx context.Context, stack *dockerx.ComposeStack) error {
	containers, err := s.modules.docker.ListContainers(ctx, true)
	if err != nil {
		return s.dockerErr(err)
	}
	if !dashboardsOwnStack(stack, containers, s.selfProject(containers)) {
		return nil
	}
	return httpx.Err(http.StatusConflict, "own_stack", fmt.Sprintf(
		"%s is the dashboard's own stack: its updater moves it, and Restart the dashboard on its Configuration page restarts it", stack.Name))
}

// refusedOwnStackAudit writes a refusal down for a route the audit middleware
// does not record (the runner is a GET until its socket opens).
func (s *Server) refusedOwnStackAudit(r *http.Request, action, name string) {
	e := httpx.AuditEntry(r)
	e.Action, e.Target, e.Status, e.Success = action, name, http.StatusConflict, false
	e.Detail = audit.Detail(map[string]any{"refused": "the dashboard's own stack"})
	s.Audit.Record(r.Context(), e)
}

// dashboardsOwnStack says whether stack is the dashboard's own: the project of
// the container mounting its data directory (self, `Server.selfProject`), the
// shipped project's name, or a project one of whose containers is labelled the
// dashboard's or is a `backend` service on the dashboard's image, the rule the
// Stacks pages withhold its verbs by. A deployment's project is the
// deployment's, whatever image its containers run, as the pages draw it.
func dashboardsOwnStack(stack *dockerx.ComposeStack, containers []dockerx.Container, self string) bool {
	own := map[string]bool{shippedDashboardProject: true}
	if self != "" {
		own[self] = true
	}
	for _, c := range containers {
		if c.ComposeStack == "" {
			continue
		}
		if deploymentContainer(c) {
			if c.ComposeStack == stack.Name && stack.Name != self {
				return false
			}
			continue
		}
		if c.Labels[dashboardRoleLabel] == "dashboard" ||
			(c.ComposeSvc == "backend" && dashboardBackendImage.MatchString(c.Image)) {
			own[c.ComposeStack] = true
		}
	}
	return own[stack.Name]
}

// deploymentContainer is a container a deployment runs: managed, with an
// environment, and named for it (`deploymentOf` in the frontend's
// containers.ts), so a label alone does not make one.
func deploymentContainer(c dockerx.Container) bool {
	if c.Labels["io.just-dashboard.managed"] != "true" {
		return false
	}
	environment, err := strconv.ParseInt(c.Labels["io.just-dashboard.environment-id"], 10, 64)
	if err != nil || environment <= 0 {
		return false
	}
	project := "jd-e" + strconv.FormatInt(environment, 10)
	name := strings.TrimPrefix(c.Name, "/")
	return c.ComposeStack == project || strings.HasPrefix(name, project+"-") ||
		strings.HasPrefix(name, "jd-preview-e"+strconv.FormatInt(environment, 10)+"-")
}

// ownStackRefusal is refuseDashboardsOwnStack's answer, as against Docker's.
func ownStackRefusal(err error) bool {
	var refused *httpx.APIError
	return errors.As(err, &refused) && refused.Code == "own_stack"
}
