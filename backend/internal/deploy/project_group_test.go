package deploy

import (
	"strings"
	"testing"
)

func TestNormalizeGroup(t *testing.T) {
	t.Parallel()
	for in, want := range map[string]string{
		"":                       "",
		"   ":                    "",
		"  Home lab ":            "Home lab",
		"media":                  "media",
		"Médias & jeux":          "Médias & jeux",
		strings.Repeat("é", 64):  strings.Repeat("é", 64),
		strings.Repeat(" ", 100): "",
	} {
		got, err := NormalizeGroup(in)
		if err != nil || got != want {
			t.Errorf("NormalizeGroup(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{
		strings.Repeat("a", 65), "two\nlines", "tab\tbed", "nul\x00", "line\u2028separator", "bad\xff",
	} {
		if got, err := NormalizeGroup(in); err == nil {
			t.Errorf("NormalizeGroup(%q) = %q, want a refusal", in, got)
		}
	}
}

// A group goes from a deployment to its duplicate's draft, survives a save by
// a page that does not know of groups, and is cleared only when asked.
func TestDraftIntentKeepsItsGroupUntilItIsCleared(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	fixture := newPlanningStoreFixture(t)
	source := buildSourceProjectForDuplication(t, fixture.plans, 7, "grouped-app")
	if _, err := fixture.plans.db.ExecContext(ctx, `UPDATE deploy_projects SET group_name = 'Media' WHERE id = ?`, source); err != nil {
		t.Fatal(err)
	}
	draft, err := fixture.plans.Duplicate(ctx, source, 7, "tester", "grouped-copy")
	if err != nil {
		t.Fatal(err)
	}
	save := func(group *string) string {
		t.Helper()
		draft, err = fixture.plans.Save(ctx, draft.ID, 7, true, DraftSaveRequest{
			Revision: draft.Revision, Step: DraftIntent,
			Intent: &DraftIntentConfig{Name: "grouped-copy", Profile: ProfileWorker, Group: group},
		})
		if err != nil {
			t.Fatal(err)
		}
		return draft.Data.Intent.groupName()
	}
	if got := draft.Data.Intent.groupName(); got != "Media" {
		t.Fatalf("duplicate's group = %q, want Media", got)
	}
	if got := save(nil); got != "Media" {
		t.Fatalf("group after a save without one = %q, want Media", got)
	}
	other, none := " Games ", ""
	if got := save(&other); got != "Games" || *draft.Data.Intent.Group != "Games" {
		t.Fatalf("group after a change = %q, want Games", got)
	}
	if got := save(&none); got != "" || draft.Data.Intent.Group != nil {
		t.Fatalf("group after clearing = %q, want none", got)
	}
}
