package api

import (
	"fmt"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// What the catalogue offers the hub and what the preflight lets through
// without host authority agree: a blueprint every render of which the
// preflight would block is not offered, and deploy.blueprint of it is unsafe
// before anything is spent or made.
func TestTheCatalogueOffersNothingThePreflightAlwaysBlocksForTheHub(t *testing.T) {
	catalogue, err := blueprint.Catalog()
	if err != nil {
		t.Fatal(err)
	}
	offeredN := 0
	for _, b := range catalogue {
		blocked := true
		for _, f := range b.Fixtures {
			blocked = blocked && deploy.BlueprintRequiresHostAuthority(b, f.Inputs)
		}
		if blocked && offered(b) {
			t.Errorf("%s is offered, and the preflight blocks every render of it for the hub", b.ID)
		}
		if offered(b) {
			offeredN++
		}
	}
	for _, id := range []string{"portainer", "dozzle"} {
		b, err := blueprint.Get(id)
		if err != nil {
			t.Fatal(err)
		}
		if offered(b) {
			t.Errorf("%s mounts the Docker socket and is offered", id)
		}
	}
	t.Logf("%d of %d built-ins offered", offeredN, len(catalogue))

	s, h := newHubAppsBench(t)
	ctx := t.Context()
	list, err := h.Blueprints(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range list {
		if e.ID == "portainer" || e.ID == "dozzle" {
			t.Fatalf("blueprint.list lists %s", e.ID)
		}
	}
	b, _ := blueprint.Get("portainer")
	for i := 0; i < 3; i++ {
		_, err := h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000A1"),
			hublink.BlueprintDeploy{Blueprint: "portainer", Version: b.Version, Name: "ports", Inputs: map[string]string{}})
		wantReason(t, err, accountlink.ReasonUnsafe)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_drafts`); n != 0 {
		t.Fatalf("%d drafts left", n)
	}
	// Nothing was spent: the budget still allows a destructive action.
	if err := s.allowDestructive("hub:home"); err != nil {
		t.Fatalf("the refusals spent the budget: %v", err)
	}
}

// Asked again is the same blueprint, version, name and inputs: those answer
// what the first made and spend nothing. The same name with other inputs
// after a draft is a new ask, which opens its own; a project of that name
// made with other inputs is refused.
func TestDeployBlueprintAskedAgainIsTheSameInputsToo(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	d := hublink.BlueprintDeploy{Blueprint: "mongo-express", Version: "1.0.0", Name: "mongo-ui", Inputs: map[string]string{"admin-user": "ann"}}
	first, err := h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000B1"), d)
	if err != nil || first.Deployed {
		t.Fatalf("first = %+v, %v", first, err)
	}
	if again, err := h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000B2"), d); err != nil || again.Path != first.Path {
		t.Fatalf("the same ask = %+v, %v", again, err)
	}
	d.Inputs = map[string]string{"admin-user": "bob"}
	other, err := h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000B3"), d)
	if err != nil || other.Path == first.Path || other.Deployed {
		t.Fatalf("other inputs = %+v, %v (first %s)", other, err, first.Path)
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_drafts`); n != 2 {
		t.Fatalf("%d drafts", n)
	}

	// A project: the same inputs answer it, others are refused.
	p := hublink.BlueprintDeploy{Blueprint: "postgresql", Version: "1.0.0", Name: "db", Inputs: map[string]string{"database": "shop"}}
	made, err := h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000B4"), p)
	if err != nil || !made.Deployed {
		t.Fatalf("made = %+v, %v", made, err)
	}
	if again, err := h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000B5"), p); err != nil || again != made {
		t.Fatalf("the same ask = %+v, %v", again, err)
	}
	p.Inputs = map[string]string{"database": "blog"}
	_, err = h.DeployBlueprint(ctx, appsCommand("01JB00000000000000000000B6"), p)
	wantReason(t, err, accountlink.ReasonInvalid)
}

// A project the hub opens takes no domain without a person when the name is
// this dashboard's own, or one another project's plan names: the draft is
// left blocked, and nothing is made.
func TestTheHubTakesNeitherTheDashboardsNameNorAnotherProjectsDomain(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	s.Cfg.Site = "Panel.Example.com:443"
	seedLiveImageDeployment(t, s, "x")
	for i, domain := range []string{"panel.example.com", "shop.example.com"} {
		out, err := h.DeployBlueprint(ctx, appsCommand(fmt.Sprintf("01JB00000000000000000000C%d", i)),
			hublink.BlueprintDeploy{Blueprint: "whoami", Version: "1.0.0", Name: fmt.Sprintf("who-%d", i), Inputs: map[string]string{"domain": domain}})
		if err != nil || out.Deployed || out.Why != hublink.DraftBlocked || !strings.Contains(out.Detail, domain) {
			t.Fatalf("%s: %+v, %v", domain, out, err)
		}
	}
	if n := countRows(t, s, `SELECT COUNT(*) FROM deploy_projects WHERE name LIKE 'who-%'`); n != 0 {
		t.Fatalf("%d projects made", n)
	}
	// A wildcard over the dashboard's name is its name too.
	why, err := h.domainHeld(ctx, &deploy.PlanConfiguration{Domains: []deploy.PlannedDomain{{Hostname: "*.example.com"}}})
	if err != nil || why == "" {
		t.Fatalf("wildcard: %q, %v", why, err)
	}
	why, err = h.domainHeld(ctx, &deploy.PlanConfiguration{Domains: []deploy.PlannedDomain{{Hostname: "free.example.com"}}})
	if err != nil || why != "" {
		t.Fatalf("a free domain: %q, %v", why, err)
	}
	// A domain only an earlier release of a project answered on is no longer
	// that project's.
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_dependencies(environment_id, release_id, kind, ownership, resource_kind, resource_id, config_json, created_at)
		SELECT id, live_release_id + 1000, 'domain', 'managed', 'proxy_site', 'former.example.com', '{}', 1 FROM deploy_environments LIMIT 1`); err != nil {
		t.Fatal(err)
	}
	why, err = h.domainHeld(ctx, &deploy.PlanConfiguration{Domains: []deploy.PlannedDomain{{Hostname: "former.example.com"}}})
	if err != nil || why != "" {
		t.Fatalf("a domain a project gave up: %q, %v", why, err)
	}
}
