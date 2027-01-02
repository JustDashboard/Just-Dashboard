package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
)

// groupsOf is what the detail's two records and the fleet say a deployment's
// group is.
func groupsOf(t *testing.T, c *client, id int64) [3]string {
	t.Helper()
	detail := c.do(http.MethodGet, fmt.Sprintf("/api/v1/deploy/%d", id), "", nil)
	if detail.Code != http.StatusOK {
		t.Fatalf("detail = %d %s", detail.Code, detail.Body.String())
	}
	var one struct {
		Project    deploy.Project           `json:"project"`
		Deployment deploy.DeploymentSummary `json:"deployment"`
	}
	decodeDeployResponse(t, detail.Body.Bytes(), &one)
	fleet := c.do(http.MethodGet, "/api/v1/deploy/?view=fleet", "", nil)
	if fleet.Code != http.StatusOK {
		t.Fatalf("fleet = %d %s", fleet.Code, fleet.Body.String())
	}
	var all deploy.FleetReadModel
	decodeDeployResponse(t, fleet.Body.Bytes(), &all)
	for _, d := range all.Deployments {
		if d.ID == id {
			return [3]string{one.Project.Group, one.Deployment.Group, d.Group}
		}
	}
	t.Fatalf("deployment %d is not in the fleet", id)
	return [3]string{}
}

func TestDeploymentGroupIsSetChangedAndClearedWithoutTouchingThePlan(t *testing.T) {
	c, s := newClient(t)
	projectID, environmentID, _ := insertDeploymentConfigurationAPI(t, s)
	// Live on the desired revision, so a change that left something to deploy
	// would show as pending.
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_releases(project_id, environment_id, release_number, state, plan_revision, created_at, activated_at)
		VALUES(?, ?, 1, 'live', 1, 1, 1)`, projectID, environmentID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.DB.Exec(`UPDATE deploy_environments SET live_release_id = (SELECT id FROM deploy_releases WHERE environment_id = ?) WHERE id = ?`,
		environmentID, environmentID); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/api/v1/deploy/%d", projectID)
	state := func() string {
		t.Helper()
		var desired, live, runs int
		if err := s.Store.DB.QueryRow(`SELECT desired_revision, live_release_id, (SELECT COUNT(*) FROM deploy_runs) FROM deploy_environments WHERE id = ?`,
			environmentID).Scan(&desired, &live, &runs); err != nil {
			t.Fatal(err)
		}
		var one struct {
			Deployment deploy.DeploymentSummary `json:"deployment"`
		}
		decodeDeployResponse(t, c.do(http.MethodGet, path, "", nil).Body.Bytes(), &one)
		return fmt.Sprintf("desired %d, live %d, runs %d, pending %v", desired, live, runs, one.Deployment.PendingChanges)
	}
	before := state()
	if !strings.HasSuffix(before, "runs 0, pending false") {
		t.Fatalf("fixture = %s", before)
	}
	if got := groupsOf(t, c, projectID); got != [3]string{} {
		t.Fatalf("a deployment nobody grouped is in %q", got)
	}
	if body := c.do(http.MethodGet, path, "", nil).Body.String(); strings.Contains(body, `"group"`) {
		t.Fatalf("no group is stated as one: %s", body)
	}

	for _, step := range []struct{ body, name, group string }{
		{`{"group":"  Home lab "}`, "api-config-app", "Home lab"},
		{`{"name":"renamed"}`, "renamed", "Home lab"},
		{`{"name":"renamed-again","group":"home lab"}`, "renamed-again", "home lab"},
		{`{"group":""}`, "renamed-again", ""},
	} {
		response := c.do(http.MethodPut, path, step.body, nil)
		if response.Code != http.StatusOK {
			t.Fatalf("%s = %d %s", step.body, response.Code, response.Body.String())
		}
		var updated deploy.Project
		decodeDeployResponse(t, response.Body.Bytes(), &updated)
		if updated.Name != step.name || updated.Group != step.group || updated.RepoPath != "/srv/api-config-app" || !updated.Enabled {
			t.Fatalf("%s = %#v", step.body, updated)
		}
		if got := groupsOf(t, c, projectID); got != [3]string{step.group, step.group, step.group} {
			t.Fatalf("after %s the reads say %q", step.body, got)
		}
		if after := state(); after != before {
			t.Fatalf("%s moved the deployment: %s, was %s", step.body, after, before)
		}
	}
	var audited int
	if err := s.Store.DB.QueryRow(`SELECT COUNT(*) FROM audit_log WHERE action = 'deploy.project.update' AND success = 1 AND detail LIKE '%"group":%'`).
		Scan(&audited); err != nil || audited != 3 {
		t.Fatalf("group changes audited = %d %v, want 3", audited, err)
	}
}

func TestDeploymentGroupRefusals(t *testing.T) {
	c, s := newClient(t)
	project := createLegacyDeploymentFixture(t, s, "group-refusals")
	path := fmt.Sprintf("/api/v1/deploy/%d", project.ID)
	if w := c.do(http.MethodPut, path, `{"group":"Media"}`, nil); w.Code != http.StatusOK {
		t.Fatalf("set = %d %s", w.Code, w.Body.String())
	}
	for _, body := range []string{
		`{"group":"two\nlines"}`,
		`{"group":"` + strings.Repeat("a", 65) + `"}`,
		`{"name":"fine","group":"bell\u0007"}`,
	} {
		if w := c.do(http.MethodPut, path, body, nil); w.Code != http.StatusBadRequest {
			t.Errorf("%s = %d %s, want 400", body, w.Code, w.Body.String())
		}
	}
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "group-reader", auth.RoleReadOnly)}
	if w := reader.do(http.MethodPut, path, `{"group":"Mine"}`, nil); w.Code != http.StatusForbidden {
		t.Errorf("read-only change = %d, want 403", w.Code)
	}
	if got := groupsOf(t, reader, project.ID); got != [3]string{"Media", "Media", "Media"} {
		t.Fatalf("after the refusals the group is %q", got)
	}

	// Archived: the group is kept and shown, not changed, and comes back.
	if w := c.do(http.MethodPost, path+"/archive", `{}`, nil); w.Code != http.StatusOK {
		t.Fatalf("archive = %d %s", w.Code, w.Body.String())
	}
	if w := c.do(http.MethodPut, path, `{"group":"Other"}`, nil); w.Code != http.StatusConflict {
		t.Errorf("change of an archived one = %d, want 409", w.Code)
	}
	if w := c.do(http.MethodGet, "/api/v1/deploy/?view=archived", "", nil); !strings.Contains(w.Body.String(), `"group":"Media"`) {
		t.Errorf("archived list = %s", w.Body.String())
	}
	if w := c.do(http.MethodPost, path+"/unarchive", `{}`, nil); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"group":"Media"`) {
		t.Errorf("unarchive = %d %s", w.Code, w.Body.String())
	}
}

// The legacy form sends every field it knows, and it does not know groups.
func TestALegacyProjectKeepsItsGroupThroughAFullBodyWithoutOne(t *testing.T) {
	c, s := newClient(t)
	repo := createLegacyDeploymentFixture(t, s, "group-legacy-root").RepoPath
	created := c.do(http.MethodPost, "/api/v1/deploy/", fmt.Sprintf(
		`{"name":"group-legacy","group":" Media ","repoPath":%q,"branch":"main","composeFile":"compose.yml","enabled":true}`, repo), nil)
	if created.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", created.Code, created.Body.String())
	}
	var body struct {
		Project deploy.Project `json:"project"`
	}
	decodeDeployResponse(t, created.Body.Bytes(), &body)
	if body.Project.Group != "Media" {
		t.Fatalf("created group = %q", body.Project.Group)
	}
	for _, step := range []struct{ group, want string }{{"", "Media"}, {`"group":"Games",`, "Games"}, {`"group":"",`, ""}} {
		w := c.do(http.MethodPut, fmt.Sprintf("/api/v1/deploy/%d", body.Project.ID), fmt.Sprintf(
			`{%s"name":"group-legacy","repoPath":%q,"branch":"develop","composeFile":"compose.yml","preCommand":"","postCommand":"","enabled":true}`,
			step.group, repo), nil)
		var updated deploy.Project
		decodeDeployResponse(t, w.Body.Bytes(), &updated)
		if w.Code != http.StatusOK || updated.Group != step.want || updated.Branch != "develop" {
			t.Fatalf("full body with %q = %d %s, want group %q", step.group, w.Code, w.Body.String(), step.want)
		}
	}
}

// A legacy form left open while its project was archived sends the whole body.
// The archived row keeps its group and its tombstone name, and the name the
// form asked for stays free.
func TestAStaleFullBodyLeavesAnArchivedProjectAlone(t *testing.T) {
	c, s := newClient(t)
	project := createLegacyDeploymentFixture(t, s, "stale-form")
	path := fmt.Sprintf("/api/v1/deploy/%d", project.ID)
	if w := c.do(http.MethodPut, path, `{"group":"Media"}`, nil); w.Code != http.StatusOK {
		t.Fatalf("set = %d %s", w.Code, w.Body.String())
	}
	if w := c.do(http.MethodPost, path+"/archive", `{}`, nil); w.Code != http.StatusOK {
		t.Fatalf("archive = %d %s", w.Code, w.Body.String())
	}
	row := func() (stored [5]string) {
		t.Helper()
		if err := s.Store.DB.QueryRow(`SELECT name, archived_name, group_name, branch, enabled FROM deploy_projects WHERE id = ?`, project.ID).
			Scan(&stored[0], &stored[1], &stored[2], &stored[3], &stored[4]); err != nil {
			t.Fatal(err)
		}
		return stored
	}
	full := func(labels string) string {
		return fmt.Sprintf(`{%s,"repoPath":%q,"branch":"develop","composeFile":"compose.yml","preCommand":"","postCommand":"","enabled":true}`,
			labels, project.RepoPath)
	}
	archived := row()
	for _, labels := range []string{
		`"name":"stale-form"`,
		`"name":"stale-form","group":"Games"`,
		`"name":"stale-form-renamed","group":"Games"`,
	} {
		w := c.do(http.MethodPut, path, full(labels), nil)
		if w.Code != http.StatusConflict || decodedAPIError(t, w.Body.Bytes()).Code != "project_archived" {
			t.Errorf("full body with %s = %d %s, want 409 project_archived", labels, w.Code, w.Body.String())
		}
		if after := row(); after != archived {
			t.Errorf("after a full body with %s the row is %q, was %q", labels, after, archived)
		}
	}
	if w := c.do(http.MethodPost, "/api/v1/deploy/", full(`"name":"stale-form-renamed"`), nil); w.Code != http.StatusCreated {
		t.Errorf("creating a project with the name asked for = %d %s", w.Code, w.Body.String())
	}

	// A project that is not there is missing, not archived.
	for _, body := range []string{`{"group":"Games"}`, `{"name":"nobody"}`, full(`"name":"nobody","group":"Games"`)} {
		if w := c.do(http.MethodPut, "/api/v1/deploy/999999", body, nil); w.Code != http.StatusNotFound {
			t.Errorf("%s on a missing project = %d %s, want 404", body, w.Code, w.Body.String())
		}
	}
}

// The group is saved with the name, committed with the deployment, and
// copied into a duplicate's draft.
func TestADraftCommitsAndDuplicatesItsGroup(t *testing.T) {
	s, checkout := planningServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}
	result, _ := commitWorkerDraft(t, c, checkout, "grouped-worker", func(draft deploy.Draft) deploy.DraftCommitRequest {
		group := " Workers "
		draft = saveDraftThroughAPI(t, c, draft, deploy.DraftSaveRequest{
			Revision: draft.Revision, Step: deploy.DraftIntent,
			Intent: &deploy.DraftIntentConfig{Name: "grouped-worker", Profile: deploy.ProfileWorker, Group: &group},
		})
		// Saving a step asks for its checks again.
		checked := doPlanningJSON(t, c, http.MethodPost,
			"/api/v1/deploy/drafts/"+draft.ID+"/preflight", map[string]int{"revision": draft.Revision})
		if checked.Code != http.StatusOK {
			t.Fatalf("preflight = %d %s", checked.Code, checked.Body.String())
		}
		var body struct {
			Draft deploy.Draft `json:"draft"`
		}
		decodePlanningResponse(t, checked.Body.Bytes(), &body)
		request := deploy.DraftCommitRequest{Revision: body.Draft.Revision}
		for _, finding := range body.Draft.Findings {
			request.AcknowledgedWarnings = append(request.AcknowledgedWarnings, finding.Code)
		}
		return request
	})
	if got := groupsOf(t, c, result.ProjectID); got != [3]string{"Workers", "Workers", "Workers"} {
		t.Fatalf("committed group = %q", got)
	}
	copied := doDeployJSON(t, c, http.MethodPost, fmt.Sprintf("/api/v1/deploy/%d/duplicate", result.ProjectID), map[string]any{"name": "grouped-copy"})
	if copied.Code != http.StatusCreated || !strings.Contains(copied.Body.String(), `"group":"Workers"`) {
		t.Fatalf("duplicate = %d %s", copied.Code, copied.Body.String())
	}
}
