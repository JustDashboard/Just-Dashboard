package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// The Engine consumes the request, but the caller goes away before it
// receives an ID. A fresh recovery checker sees only the persisted owner,
// row and workspace. The object becomes listable later on a second retry.
func TestMoveRecoveryReconcilesDelayedCreateAcrossRestart(t *testing.T) {
	for _, role := range []string{"restore", "spare"} {
		t.Run(role, func(t *testing.T) {
			checker := role == "restore"
			f := newVerifyFixture(t)
			s := f.s
			const key = "ABC234567890MORE"
			workspace := filepath.Join(s.Cfg.DataDir, "staging", "restore-check-"+key)
			directory := filepath.Join(workspace, "data")
			if err := os.MkdirAll(filepath.Join(directory, "source-0001"), 0o700); err != nil {
				t.Fatal(err)
			}
			row, err := s.Store.DB.Exec(`INSERT INTO backup_restore_tests(run_id,state,owner_key,workspace) VALUES(?,'running',?,?)`, f.run.ID, key, workspace)
			if err != nil {
				t.Fatal(err)
			}
			id, err := row.LastInsertId()
			if err != nil {
				t.Fatal(err)
			}
			// Check the name sent to Docker and used on disk independently
			// of the helper shared by creation and recovery.
			name := fmt.Sprintf("jd-%s-%d-abc234567890", role, id)
			marker := filepath.Join(workspace, ".creating-"+name)
			image := "sha256:" + strings.Repeat("a", 64)
			start, cancel := context.WithCancel(t.Context())
			defer cancel()
			var requested, removed, mismatch atomic.Bool
			var lists, visibleAfter atomic.Int32
			visibleAfter.Store(10000)
			engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/_ping" {
					w.Header().Set("API-Version", "1.47")
					return
				}
				w.Header().Set("Content-Type", "application/json")
				path := strings.TrimPrefix(r.URL.Path, "/v1.47")
				switch {
				case strings.HasPrefix(path, "/images/") && strings.HasSuffix(path, "/json"):
					fmt.Fprintf(w, `{"Id":%q,"Os":"linux","Config":{"Healthcheck":{"Test":["CMD","probe"]}}}`, image)
				case strings.HasSuffix(path, "/history"):
					fmt.Fprint(w, "[]")
				case path == "/containers/create":
					if _, err := os.Stat(marker); err != nil || r.URL.Query().Get("name") != name || requested.Swap(true) {
						t.Errorf("create without its own durable intent: %v, %s", err, r.URL)
					}
					cancel()
					w.WriteHeader(http.StatusInternalServerError)
					fmt.Fprint(w, `{"message":"create outcome lost"}`)
				case path == "/containers/json":
					if lists.Add(1) <= visibleAfter.Load() || removed.Load() {
						fmt.Fprint(w, "[]")
					} else {
						fmt.Fprintf(w, `[{"Id":"late","Names":["/%s"],"State":"created"}]`, name)
					}
				case path == "/containers/late/json":
					owner := key
					if mismatch.Load() {
						owner = "another-owner"
					}
					fmt.Fprintf(w, `{"Id":"late","Name":"/%s","Config":{"Labels":{"io.just-dashboard.restore-check":"%d","io.just-dashboard.restore-owner":%q}}}`, name, id, owner)
				case path == "/containers/late" && r.Method == http.MethodDelete:
					if mismatch.Load() || removed.Swap(true) {
						t.Error("removed another owner's container or removed twice")
					}
					w.WriteHeader(http.StatusNoContent)
				default:
					t.Errorf("unexpected Engine request: %s %s", r.Method, path)
					w.WriteHeader(http.StatusBadRequest)
				}
			}))
			t.Cleanup(engine.Close)
			s.modules.docker = dockerx.New(engine.URL)
			t.Cleanup(func() { _ = s.modules.docker.Close() })
			request := backups.RecoveryCheckRequest{VerificationID: id, OwnerKey: key, Move: true, Directory: directory, Plan: *f.job.Recovery}
			owner := &backupRecoveryChecker{server: s}
			if checker {
				_, err = owner.CheckRecovery(start, request)
			} else {
				_, err = owner.CheckSpare(start, request, backups.MoveSpare{Image: request.Plan.Image, Targets: map[string]string{"source-0001": "/data"}}, image)
			}
			if err == nil || !requested.Load() {
				t.Fatalf("did not interrupt an admitted create: %v", err)
			}
			restart := func() error {
				return s.modules.backupRunner.WithRecoveryChecker(&backupRecoveryChecker{server: s}).RecoverRestoreChecks(t.Context())
			}
			if err := restart(); err == nil || lists.Load() < 2 {
				t.Fatalf("empty listings discharged a pending create: %v (%d listings)", err, lists.Load())
			}
			record, err := s.modules.backupStore.RestoreVerification(t.Context(), f.run.ID)
			if err != nil || record == nil || record.State != "cleanup_failed" || record.CleanupComplete {
				t.Fatalf("cleanup debt lost: %+v %v", record, err)
			}
			visibleAfter.Store(0)
			mismatch.Store(true)
			if err := restart(); err == nil || removed.Load() {
				t.Fatalf("accepted a mismatched owner: %v", err)
			}
			if _, err := os.Stat(marker); err != nil {
				t.Fatalf("lost pending intent: %v", err)
			}
			mismatch.Store(false)
			visibleAfter.Store(lists.Load() + 2)
			if err := restart(); err != nil || !removed.Load() {
				t.Fatalf("late container not reconciled: %v", err)
			}
			record, err = s.modules.backupStore.RestoreVerification(t.Context(), f.run.ID)
			if err != nil || record == nil || record.State != "failed" || !record.CleanupComplete || !record.Interrupted {
				t.Fatalf("interrupted check promoted or cleanup incomplete: %+v %v", record, err)
			}
			if _, err := os.Stat(workspace); !os.IsNotExist(err) {
				t.Fatalf("workspace left behind: %v", err)
			}
		})
	}
}
