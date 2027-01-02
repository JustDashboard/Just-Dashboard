package deploy

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	basestore "github.com/Wayy01/Just-Dashboard/backend/internal/store"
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

// beforePrepare opens SQLite connections that call before with each statement
// about to be prepared, so a test can put another writer's commit exactly
// between a method's read and its write.
type beforePrepare struct {
	driver driver.Driver
	dsn    string
	before func(query string)
}

func (c *beforePrepare) Driver() driver.Driver { return c.driver }

func (c *beforePrepare) Connect(context.Context) (driver.Conn, error) {
	conn, err := c.driver.Open(c.dsn)
	if err != nil {
		return nil, err
	}
	return &beforePrepareConn{Conn: conn, before: c.before}, nil
}

type beforePrepareConn struct {
	driver.Conn
	before func(query string)
}

func (c *beforePrepareConn) Prepare(query string) (driver.Stmt, error) {
	c.before(query)
	return c.Conn.Prepare(query)
}

// An archive that commits after a change has looked at the project and before
// it writes wins: the archived row keeps its group and its tombstone name, and
// the name the change asked for stays free.
func TestAnArchiveLandingBeforeTheWriteOfAProjectChangeWins(t *testing.T) {
	t.Parallel()
	group, name := "Games", "wanted-name"
	for _, change := range []struct {
		title string
		apply func(*Store, context.Context, *Project) (*Project, error)
	}{
		{"relabel group", func(s *Store, ctx context.Context, p *Project) (*Project, error) {
			return s.Relabel(ctx, p.ID, nil, &group)
		}},
		{"relabel name and group", func(s *Store, ctx context.Context, p *Project) (*Project, error) {
			return s.Relabel(ctx, p.ID, &name, &group)
		}},
		{"full update", func(s *Store, ctx context.Context, p *Project) (*Project, error) {
			return s.Update(ctx, p.ID, &Project{Name: name, RepoPath: p.RepoPath, Branch: "develop", Enabled: true}, &group)
		}},
	} {
		t.Run(change.title, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			dir, root := t.TempDir(), t.TempDir()
			base, err := basestore.Open(dir)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = base.Close() })
			sealer, err := auth.NewSealer(strings.Repeat("cd", 32))
			if err != nil {
				t.Fatal(err)
			}
			projects := NewStore(base, sealer, []string{root})
			project, _, err := projects.Create(ctx, &Project{Name: "archived-meanwhile", Group: "Media", RepoPath: root, Enabled: true})
			if err != nil {
				t.Fatal(err)
			}
			row := func() (stored [5]string) {
				t.Helper()
				if err := base.DB.QueryRowContext(ctx, `SELECT name, archived_name, group_name, branch, enabled FROM deploy_projects WHERE id = ?`, project.ID).
					Scan(&stored[0], &stored[1], &stored[2], &stored[3], &stored[4]); err != nil {
					t.Fatal(err)
				}
				return stored
			}
			var archived [5]string
			racing := sql.OpenDB(&beforePrepare{
				driver: base.DB.Driver(),
				dsn:    filepath.Join(dir, basestore.DatabaseFile) + "?_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)",
				before: func(query string) {
					if archived[0] != "" || !strings.Contains(query, "UPDATE deploy_projects") {
						return
					}
					if _, err := projects.Archive(ctx, project.ID); err != nil {
						t.Error(err)
					}
					archived = row()
				},
			})
			t.Cleanup(func() { _ = racing.Close() })

			_, err = change.apply(NewStore(&basestore.Store{DB: racing}, sealer, []string{root}), ctx, project)
			if archived[0] == "" {
				t.Fatal("the archive never landed before the write")
			}
			if !errors.Is(err, ErrProjectArchived) {
				t.Errorf("err = %v, want ErrProjectArchived", err)
			}
			if after := row(); after != archived {
				t.Errorf("archived row = %q, was %q", after, archived)
			}
			if _, _, err := projects.Create(ctx, &Project{Name: name, RepoPath: root, Enabled: true}); err != nil {
				t.Errorf("creating a project with the name asked for: %v", err)
			}
		})
	}
}
