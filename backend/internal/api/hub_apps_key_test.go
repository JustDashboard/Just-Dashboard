package api

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// The apps key's facts on this side (hub-link-protocol.md 7.8.6).

// coveredBench is a server with jobs backup jobs, the first covering every
// app volume and the others something else, and the volumes of apps apps,
// each app with two. It answers the reading's coverage, the folder the
// volumes are in and the first job.
func coveredBench(t *testing.T, jobs, apps int) (*Server, hubCoverage, string, int64) {
	t.Helper()
	s := testServer(t)
	ctx := t.Context()
	root := s.Cfg.FileRoots[0]
	volumes := filepath.Join(root, "volumes")
	for i := range apps {
		for _, v := range []string{"data", "uploads"} {
			if err := os.MkdirAll(filepath.Join(volumes, fmt.Sprintf("app-%03d-%s", i, v)), 0o700); err != nil {
				t.Fatal(err)
			}
		}
	}
	var first int64
	for i := range jobs {
		source := volumes
		if i > 0 {
			source = filepath.Join(root, fmt.Sprintf("other-%02d", i))
			if err := os.Mkdir(source, 0o700); err != nil {
				t.Fatal(err)
			}
		}
		job, err := s.modules.backupStore.Create(ctx, &backups.Job{Name: fmt.Sprintf("job-%02d", i), Sources: []string{source},
			TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(root, "output")}}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			first = job.ID
		}
	}
	h := &hubApps{s: s}
	return s, h.backupJobs(ctx), volumes, first
}

// One reading inspects each volume once and reads each job once, however
// many apps and jobs there are: the cost of a reading does not grow with
// apps × jobs.
func TestAReadingOfTheAppsKeyReadsEachJobAndVolumeOnce(t *testing.T) {
	const jobs, apps = 50, 300
	_, coverage, volumes, first := coveredBench(t, jobs, apps)
	ctx := t.Context()
	inspected := map[string]int{}
	coverage.gate.volumePath = func(_ context.Context, name string) (string, error) {
		inspected[name]++
		return filepath.Join(volumes, name), nil
	}
	if len(coverage.jobs) != jobs {
		t.Fatalf("%d jobs read", len(coverage.jobs))
	}
	for i := range apps {
		got := coverage.covering(ctx, []string{fmt.Sprintf("app-%03d-data", i), fmt.Sprintf("app-%03d-uploads", i)}, nil)
		if !slices.Equal(got, []int64{first}) {
			t.Fatalf("app %d is covered by %v, want [%d]", i, got, first)
		}
	}
	calls := 0
	for name, n := range inspected {
		if n != 1 {
			t.Fatalf("volume %s inspected %d times", name, n)
		}
		calls += n
	}
	memo := coverage.gate.memo
	t.Logf("one reading of %d apps against %d jobs: %d volume inspections, %d jobs' paths checked, %d paths resolved",
		apps, jobs, calls, len(memo.validated), len(memo.resolved))
	if calls != 2*apps || len(memo.validated) != jobs {
		t.Fatalf("%d inspections and %d jobs checked, want %d and %d", calls, len(memo.validated), 2*apps, jobs)
	}
}

// A volume that cannot be inspected is asked about once, and is never
// covered; a deployment's own gate, which keeps nothing, asks every time.
func TestAReadingRemembersAVolumeThatCouldNotBeInspected(t *testing.T) {
	_, coverage, _, _ := coveredBench(t, 3, 1)
	ctx := t.Context()
	asked := 0
	coverage.gate.volumePath = func(context.Context, string) (string, error) {
		asked++
		return "", fmt.Errorf("no such volume")
	}
	for range 4 {
		if got := coverage.covering(ctx, []string{"gone"}, nil); len(got) != 0 {
			t.Fatalf("an uninspectable volume is covered by %v", got)
		}
	}
	if asked != 1 {
		t.Fatalf("asked %d times", asked)
	}
	plain := *coverage.gate
	plain.memo = nil
	for range 2 {
		_, _, _, _ = plain.coverage(ctx, coverage.jobs[0], []string{"gone"}, nil)
	}
	if asked != 3 {
		t.Fatalf("the gate without a memo asked %d times in all", asked)
	}
}

// The jobs an app lists are the ones the backupJobs key lists and backup.run
// takes: an imported job is another server's record, even when its sources
// are the same paths.
func TestTheAppsKeyListsNoImportedJob(t *testing.T) {
	s, _, volumes, first := coveredBench(t, 2, 1)
	ctx := t.Context()
	if _, err := s.Store.DB.ExecContext(ctx, `UPDATE backup_jobs SET imported = 1, sources = ? WHERE id != ?`,
		`["`+volumes+`"]`, first); err != nil {
		t.Fatal(err)
	}
	h := &hubApps{s: s}
	coverage := h.backupJobs(ctx)
	coverage.gate.volumePath = func(_ context.Context, name string) (string, error) { return filepath.Join(volumes, name), nil }
	if got := coverage.covering(ctx, []string{"app-000-data"}, nil); !slices.Equal(got, []int64{first}) {
		t.Fatalf("covered by %v, want only [%d]", got, first)
	}
}

// A project that cannot be read is left out of the key and counted in more;
// the others are still listed.
func TestAnAppThatCannotBeReadIsLeftOutAlone(t *testing.T) {
	s, h := newHubAppsBench(t)
	ctx := t.Context()
	_, production := seedLiveImageDeployment(t, s, "a-secret-value-of-the-shop")
	if _, err := s.Store.DB.Exec(`INSERT INTO deploy_projects(name, profile, repo_path, branch, compose_file, hook_secret, hook_id, enabled, created_at, updated_at)
		VALUES('empty', 'web', '/srv/empty', 'main', 'compose.yml', '', 'empty-hook', 1, 1, 1)`); err != nil {
		t.Fatal(err)
	}
	// The live release is one the store does not hold.
	if _, err := s.Store.DB.Exec(`UPDATE deploy_environments SET live_release_id = 9999 WHERE id = ?`, production); err != nil {
		t.Fatal(err)
	}
	facts, err := h.Apps(ctx)
	if err != nil {
		t.Fatalf("one unreadable project cost the list: %v", err)
	}
	if len(facts) != 2 || facts[0].Name != "empty" || facts[0].Unread || !facts[1].Unread || facts[1].Name != "shop" {
		t.Fatalf("facts = %+v", facts)
	}
	// A fault while reading one is that project's alone too.
	reading := &hubAppsReading{h: h}
	if _, err := reading.project(ctx, -1); err == nil {
		t.Fatal("a missing project read")
	}
	h.s.modules.deployStore = nil
	if _, err := reading.project(ctx, 1); err == nil {
		t.Fatal("a fault was not caught")
	}
	_ = hublink.AppFact{}
}
