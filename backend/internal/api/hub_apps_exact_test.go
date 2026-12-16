package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/blueprint"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// Both stores, the sealed key, the encrypted archive, import, staging and
// the job are real. Only the receipt adapter and Docker are stood in for.
type moveBench struct {
	*restoreFixture
	argsExact               hublink.RestoreArgs
	receipt                 moveReceipt
	checks, health, cleanup int
	dir                     string
	fail                    string
}

func (m *moveBench) ExactRecoveryReady(context.Context) bool { return m.fail != "unsupported" }
func (m *moveBench) MoveReceipt(context.Context, hublink.MoveArchive) (moveReceipt, error) {
	r := m.receipt
	if m.fail == "replaced" && m.cleanup > 0 {
		r.Archive.ArchiveID = r.Archive.CommandID
	}
	return r, nil
}
func (m *moveBench) CheckRecovery(_ context.Context, r backups.RecoveryCheckRequest) (backups.RecoveryCheckResult, error) {
	m.checks++
	m.dir = r.Directory
	data, err := os.ReadFile(filepath.Join(m.dir, "source-0001", "PG_VERSION"))
	if !r.Move || err != nil || string(data) != "17\n" {
		return backups.RecoveryCheckResult{}, errors.New("wrong spare")
	}
	d := r.Plan.ExpectedOutputDigest
	if m.fail == "contents" {
		d = "sha256:" + strings.Repeat("c", 64)
	}
	return backups.RecoveryCheckResult{ImageDigest: "sha256:" + strings.Repeat("a", 64), OutputDigest: d}, nil
}
func (m *moveBench) CheckSpare(_ context.Context, r backups.RecoveryCheckRequest, spare backups.MoveSpare, imageID string) (time.Time, error) {
	m.health++
	if m.fail == "health" || m.dir != r.Directory || spare.Targets["source-0001"] != "/data" ||
		len(m.volumes.created) != 0 || imageID != "sha256:"+strings.Repeat("a", 64) {
		return time.Time{}, errors.New("unhealthy")
	}
	// Writes made by the spare must not reach the promoted copy.
	if err := os.WriteFile(filepath.Join(m.dir, "source-0001", "PG_VERSION"), []byte("spare"), 0600); err != nil {
		return time.Time{}, err
	}
	return time.Now(), nil
}
func (m *moveBench) CleanupRecovery(context.Context, int64, string) error {
	m.cleanup++
	if m.fail == "cleanup" {
		return errors.New("cleanup failed")
	}
	return nil
}

func newMoveBench(t *testing.T) *moveBench {
	t.Helper()
	f := newRestoreFixture(t)
	m := &moveBench{restoreFixture: f}
	ctx := t.Context()
	image := "registry.example.com/shop@sha256:" + strings.Repeat("7", 64)
	b, err := blueprint.FromImage(blueprint.ImageTemplate{TemplateMeta: blueprint.TemplateMeta{Name: "shop", ID: "user-shop"}, Image: image,
		Volumes: []blueprint.Volume{{Name: "data", From: senderVolume, Target: "/data", Purpose: "persistent data", Backup: true, Data: true}}})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := blueprint.PrepareUserTemplate(b)
	if err != nil {
		t.Fatal(err)
	}
	job, err := f.sender.modules.backupStore.Get(ctx, f.jobID)
	if err != nil {
		t.Fatal(err)
	}
	job.Recovery = &backups.RecoveryPlan{Image: image, Command: []string{"checker"}, SchemaVersion: "17", ExpectedOutputDigest: "sha256:" + strings.Repeat("b", 64)}
	if _, err = f.sender.modules.backupStore.Update(ctx, f.jobID, job, nil); err != nil {
		t.Fatal(err)
	}
	f.backup(t)
	run, err := f.sender.modules.backupStore.LastRun(ctx, f.jobID)
	if err != nil {
		t.Fatal(err)
	}
	pin := hublink.MoveArchive{CommandID: "01JBNP65KQMEA7NCZBKGXQXS33", Sender: restoreSender, Keeper: restoreTarget,
		Project: "shop", JobID: f.jobID, RunID: run.ID, ArchiveID: "01JBNP65KQMEA7NCZBKGXQXS34", SHA256: strings.TrimPrefix(run.Manifest.ArtifactDigest, "sha256:")}
	manifest, err := json.Marshal(run.Manifest)
	if err != nil {
		t.Fatal(err)
	}
	digest, err := moveTemplateDigest(b)
	if err != nil {
		t.Fatal(err)
	}
	m.receipt = moveReceipt{Archive: pin, Key: filepath.Join(f.kept, filepath.Base(run.Artifact)), ManifestDigest: fmt.Sprintf("sha256:%x", sha256.Sum256(manifest)),
		TemplateDigest: digest, CapturedAt: time.Now().Add(-30 * time.Second), Volumes: map[string]string{senderVolume: "/data"}}
	m.argsExact = f.args()
	m.argsExact.NotBefore, m.argsExact.Archive, m.argsExact.Drill, m.argsExact.Template = 0, &pin, true, string(raw)
	m.h.restore.receipts = m
	m.h.restore.waitRun = m.activateTestRelease
	m.h.restore.runtimeOK = func(context.Context, string) bool { return true }
	m.target.modules.backupRunner.WithRecoveryChecker(m)
	f.seal(t)
	return m
}

func TestExactRestoreDrillAndPromotion(t *testing.T) {
	for _, drill := range []bool{true, false} {
		t.Run(fmt.Sprint(drill), func(t *testing.T) {
			m := newMoveBench(t)
			m.argsExact.Drill = drill
			c := restoreCommand(4, hublink.KindProjectRestore, restoreTarget)
			// A newer eligible run contains different data.
			if err := os.WriteFile(filepath.Join(m.source, "PG_VERSION"), []byte("18\n"), 0600); err != nil {
				t.Fatal(err)
			}
			m.backup(t)
			if err := m.h.StartRestore(t.Context(), c, m.argsExact); err != nil {
				t.Fatal(err)
			}
			m.wait(t)
			state, why, data := jobRow(t, m.target.Store.DB, c.ID)
			proof, _ := data["recovery"].(map[string]any)
			if state != "succeeded" || m.checks != 1 || m.health != 1 || m.cleanup != 1 || data["project"] != "shop" ||
				len(proof) != 8 || proof["healthy"] != true || proof["outboundDisabled"] != true || proof["isolated"] != true ||
				proof["contentsVerified"] != true || proof["cleanedUp"] != true || proof["ageSeconds"].(float64) < 30 ||
				proof["archive"].(map[string]any)["sha256"] != m.receipt.Archive.SHA256 {
				t.Fatalf("job %s %q %+v checks=%d health=%d cleanup=%d", state, why, data, m.checks, m.health, m.cleanup)
			}
			if _, err := os.Stat(m.dir); !os.IsNotExist(err) {
				t.Fatalf("workspace remains: %v", err)
			}
			if drill {
				var n int
				if err := m.target.Store.DB.QueryRow("SELECT (SELECT COUNT(*) FROM deploy_projects)+(SELECT COUNT(*) FROM deploy_drafts)").Scan(&n); err != nil || n != 0 || data["state"] != "verified" || len(m.volumes.created) != 0 {
					t.Fatalf("drill published resources: %d %v %+v", n, err, data)
				}
			} else {
				if len(m.volumes.created) != 1 || data["state"] != "deployed" {
					t.Fatalf("move: %+v", data)
				}
				got, err := os.ReadFile(filepath.Join(m.volumes.dir(m.volumes.created[0]), "PG_VERSION"))
				if err != nil || string(got) != "17\n" {
					t.Fatalf("promoted bytes %q, %v", got, err)
				}
			}
		})
	}
}

func TestExactRestoreFailureCannotPromote(t *testing.T) {
	for _, fail := range []string{"receipt", "manifest", "template", "missing template", "coverage", "clock", "contents", "health", "cleanup", "replaced", "corrupt"} {
		t.Run(fail, func(t *testing.T) {
			m := newMoveBench(t)
			m.fail = fail
			m.argsExact.Drill = false
			switch fail {
			case "receipt":
				m.receipt.Archive.RunID++
			case "manifest":
				m.receipt.ManifestDigest = "sha256:" + strings.Repeat("0", 64)
			case "template":
				// A different production command with identical image and
				// mounts still invalidates the previously exported template.
				current, err := decodeHubTemplate(m.argsExact.Template)
				if err != nil {
					t.Fatal(err)
				}
				current.Image.Command = []string{"serve", "--new-mode"}
				if _, err := blueprint.PrepareUserTemplate(current); err != nil {
					t.Fatal(err)
				}
				m.receipt.TemplateDigest, err = moveTemplateDigest(current)
				if err != nil {
					t.Fatal(err)
				}
			case "missing template":
				m.receipt.TemplateDigest = ""
			case "coverage":
				m.receipt.Volumes[senderVolume] = "/other"
			case "clock":
				m.receipt.CapturedAt = time.Time{}
			case "corrupt":
				file, err := os.OpenFile(m.receipt.Key, os.O_WRONLY, 0)
				if err != nil {
					t.Fatal(err)
				}
				_, err = file.WriteAt([]byte("corrupt"), 0)
				if errors.Join(err, file.Close()) != nil {
					t.Fatal("could not corrupt the fixture")
				}
			}
			c := restoreCommand(5, hublink.KindProjectRestore, restoreTarget)
			if err := m.h.StartRestore(t.Context(), c, m.argsExact); err != nil {
				t.Fatal(err)
			}
			m.wait(t)
			state, why, data := jobRow(t, m.target.Store.DB, c.ID)
			id, err := m.h.liveProject(t.Context(), "shop")
			if err != nil || state != "failed" || data["recovery"] != nil || id != 0 || len(m.volumes.created) != 0 ||
				strings.Contains(why, m.kept) || (m.checks > 0 && m.cleanup != 1) {
				t.Fatalf("job %s %q %+v project %d %v", state, why, data, id, err)
			}
			if (fail == "health" || fail == "replaced" || fail == "cleanup") && m.health != 1 {
				t.Fatal("failed before reaching health")
			}
			if (fail == "template" || fail == "missing template") && (m.checks != 0 || countRows(t, m.target, "SELECT count(*) FROM backup_jobs WHERE imported=1") != 0) {
				t.Fatal("imported or checked an archive for a different template")
			}
		})
	}
}

func TestExactRestoreRejectsUnavailableRuntimeAndWrongKeeper(t *testing.T) {
	m := newMoveBench(t)
	c := restoreCommand(6, hublink.KindProjectRestore, restoreTarget)
	m.fail = "unsupported"
	if m.h.ExactRecoverySupported(t.Context(), restoreTarget) || m.h.StartRestore(t.Context(), c, m.argsExact) == nil {
		t.Fatal("unsupported runtime accepted")
	}
	m.fail = ""
	m.argsExact.Archive.Keeper = "another-keeper"
	if m.h.StartRestore(t.Context(), c, m.argsExact) == nil {
		t.Fatal("accepted another keeper's receipt")
	}
}

func TestExactRecoveryClockBounds(t *testing.T) {
	start := time.Now()
	for _, elapsed := range []time.Duration{-time.Second, hubRestoreLimit + time.Nanosecond} {
		if _, _, err := recoveryTimes(start, start.Add(-time.Minute), start.Add(elapsed), start.Add(elapsed)); err == nil {
			t.Fatalf("accepted %v", elapsed)
		}
	}
}

func TestExactRestoreRechecksThePinOnResume(t *testing.T) {
	m := newMoveBench(t)
	ctx := t.Context()
	c := restoreCommand(10, hublink.KindProjectRestore, restoreTarget)
	if err := m.h.StartRestore(ctx, c, m.argsExact); err != nil {
		t.Fatal(err)
	}
	m.wait(t)
	var raw string
	if err := m.target.Store.DB.QueryRow("SELECT resume FROM hub_link_jobs WHERE command_id=?", c.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var st hubRestoreResume
	if err := json.Unmarshal([]byte(raw), &st); err != nil || !st.Imported || st.Exact == nil || !st.Drill {
		t.Fatalf("missing durable pin: %v", err)
	}
	m.receipt.Archive.RunID++
	c = restoreCommand(11, hublink.KindProjectRestore, restoreTarget)
	j, err := m.hub.StartJob(ctx, c, hublink.RestoreRestoring, st)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.h.ResumeRestore(ctx, j); err != nil {
		t.Fatal(err)
	}
	m.wait(t)
	state, _, data := jobRow(t, m.target.Store.DB, c.ID)
	if state != "failed" || data["recovery"] != nil || m.health != 1 {
		t.Fatalf("reused a stale proof: %s %v", state, data)
	}
	st.Drill, st.Promoting = false, true
	c = restoreCommand(12, hublink.KindProjectRestore, restoreTarget)
	j, err = m.hub.StartJob(ctx, c, hublink.RestoreDeploying, st)
	if err != nil {
		t.Fatal(err)
	}
	if err := m.h.ResumeRestore(ctx, j); err == nil {
		t.Fatal("resumed through an uncertain production write")
	}
}

func TestExactExportChecksKeeperRules(t *testing.T) {
	h := &hubApps{}
	image := "registry.example.com/shop@sha256:" + strings.Repeat("7", 64)
	for _, pinned := range []bool{true, false} {
		ref := image
		if !pinned {
			ref = "registry.example.com/shop:latest"
		}
		b, err := blueprint.FromImage(blueprint.ImageTemplate{TemplateMeta: blueprint.TemplateMeta{Name: "shop", ID: "user-shop"}, Image: ref,
			Volumes: []blueprint.Volume{{Name: "data", From: senderVolume, Target: "/data", Purpose: "persistent data", Backup: true, Data: true}}})
		if err != nil {
			t.Fatal(err)
		}
		raw, err := blueprint.PrepareUserTemplate(b)
		if err != nil {
			t.Fatal(err)
		}
		if err := movableTemplate(b, string(raw)); err != nil {
			t.Fatalf("ordinary move: %v", err)
		}
		if err := h.CheckExactTemplate("shop", string(raw)); (err == nil) != pinned {
			t.Fatalf("pinned=%v: %v", pinned, err)
		}
		if h.CheckExactTemplate("unrelated", string(raw)) == nil {
			t.Fatal("attested a different project")
		}
	}
}
