package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
)

type backupRecoveryChecker struct{ server *Server }

func (s *Server) databaseBackupSources(ctx context.Context, id int64) ([]string, error) {
	conn, dsn, err := s.dbConnRow(ctx, id)
	if err != nil {
		return nil, err
	}
	info, err := dbx.ParseDSN(conn.Driver, dsn)
	if err != nil {
		return nil, err
	}
	if conn.Driver == dbx.DriverSQLite {
		path, err := s.modules.files.Resolve(info.Database)
		return []string{path}, err
	}
	if !databaseLoopback(info.Host) {
		return nil, errors.New("external databases require a native backup adapter")
	}
	detail, _, err := s.databaseContainer(ctx, conn, info)
	if err != nil {
		return nil, err
	}
	var sources []string
	for _, mount := range detail.Mounts {
		if !mount.RW {
			continue
		}
		switch mount.Type {
		case "volume":
			if mount.Name == "" {
				return nil, errors.New("database volume identity is unavailable")
			}
			sources = append(sources, mount.Name)
		case "bind":
			sources = append(sources, mount.Source)
		default:
			return nil, errors.New("database storage needs a supported backup adapter")
		}
	}
	if len(sources) == 0 {
		return nil, errors.New("database has no observed persistent storage")
	}
	return sources, nil
}

func (o *backupRecoveryChecker) CheckRecovery(ctx context.Context, request backups.RecoveryCheckRequest) (backups.RecoveryCheckResult, error) {
	result := backups.RecoveryCheckResult{}
	if o.server.modules.docker == nil {
		return result, backups.ErrRecoveryUnavailable
	}
	if err := request.Plan.Validate(); err != nil {
		return result, err
	}
	expectedRoot := filepath.Join(o.server.Cfg.DataDir, "staging", "restore-check-"+request.OwnerKey)
	if request.Directory != filepath.Join(expectedRoot, "data") || len(request.OwnerKey) < 12 || strings.ContainsAny(request.OwnerKey, "/\\.\x00") {
		return result, errors.New("restore workspace ownership does not match")
	}
	directory, err := files.New([]string{expectedRoot}).Resolve(request.Directory)
	if err != nil {
		return result, err
	}
	image, err := o.server.modules.docker.InspectImage(ctx, request.Plan.Image)
	if err != nil {
		return result, errors.New("the pinned recovery image is unavailable locally; pull or retain it before verification")
	}
	result.ImageDigest = image.ID
	labels := []dockerx.LabelSpec{
		{Name: "io.just-dashboard.restore-check", Value: strconv.FormatInt(request.VerificationID, 10)},
		{Name: "io.just-dashboard.restore-owner", Value: request.OwnerKey},
	}
	spec := dockerx.ContainerSpec{
		Name:  moveContainerName(request.VerificationID, request.OwnerKey, true),
		Image: image.ID, Entrypoint: []string{request.Plan.Command[0]}, Command: request.Plan.Command[1:],
		NetworkMode: "none", Mounts: []dockerx.MountSpec{{Type: "bind", Source: directory, Target: "/restore"}},
		Env:    []dockerx.EnvVar{{Name: "JD_RESTORE_ROOT", Value: "/restore"}, {Name: "JD_RESTORE_SCHEMA_VERSION", Value: request.Plan.SchemaVersion}},
		Labels: labels, RestartPolicy: "no", Logging: dockerx.CappedLogging(),
		Limits: dockerx.ResourceLimits{MemoryMB: 512, MemorySwapMB: 512, CPUs: 1, PidsLimit: 128},
		Start:  true,
	}
	var id string
	if request.Move {
		spec.Mounts[0].ReadOnly = true
		spec.Health = &dockerx.HealthSpec{Disable: true}
		spec.NoNewPrivileges, spec.ReadOnly, spec.CapDrop = true, true, []string{"ALL"}
		id, err = o.server.modules.docker.StartTrackedMoveSpare(ctx, spec, true, moveCreateIntent{expectedRoot, spec.Name}.mark)
	} else {
		var created *dockerx.CreateResult
		created, err = o.server.modules.docker.Create(ctx, spec, nil)
		if err == nil {
			id = created.ID
		}
	}
	o.record(ctx, "backup.restore.check.start", request.VerificationID, err)
	if err != nil {
		return result, errors.New("the isolated recovery application could not start")
	}
	output, err := o.server.modules.docker.CompletedCommandOutput(ctx, id)
	if err != nil {
		return result, err
	}
	digest := sha256.Sum256([]byte(strings.TrimSpace(string(output))))
	result.OutputDigest = "sha256:" + hex.EncodeToString(digest[:])
	return result, nil
}

// RecoveryReachable is whether the Docker daemon the recovery image runs on
// answers now. Without Docker configured it has nothing to say: CheckRecovery
// answers ErrRecoveryUnavailable for that.
func (o *backupRecoveryChecker) RecoveryReachable(ctx context.Context) error {
	if o.server.modules.docker == nil {
		return nil
	}
	return o.server.modules.docker.Answers(ctx)
}

func moveContainerName(id int64, key string, checker bool) string {
	suffix := strings.ToLower(key[:12])
	// The Docker page also recognises the checker by its name when
	// labels are missing. Keep both name formats explicit.
	if checker {
		return fmt.Sprintf("jd-restore-%d-%s", id, suffix)
	}
	return fmt.Sprintf("jd-spare-%d-%s", id, suffix)
}

// The marker is an empty directory beside the private archive, outside
// every mount. The existing running/cleanup_failed row retains this workspace
// across restarts. Only server-generated names ever reach these operations.
type moveCreateIntent struct{ workspace, name string }

func (i moveCreateIntent) mark(pending bool) error {
	dir, err := os.OpenFile(i.workspace, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if !pending && os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	defer dir.Close()
	marker := ".creating-" + i.name
	if pending {
		err = unix.Mkdirat(int(dir.Fd()), marker, 0o700)
	} else {
		err = unix.Unlinkat(int(dir.Fd()), marker, unix.AT_REMOVEDIR)
		if os.IsNotExist(err) {
			return nil
		}
	}
	if err != nil {
		return err
	}
	if err := dir.Sync(); err != nil {
		// We have not dispatched a create if its intent cannot be persisted.
		if pending {
			err = errors.Join(err, unix.Unlinkat(int(dir.Fd()), marker, unix.AT_REMOVEDIR))
		}
		return err
	}
	return nil
}

func (o *backupRecoveryChecker) CleanupRecovery(ctx context.Context, id int64, ownerKey string) error {
	if o.server.modules.docker == nil {
		return backups.ErrRecoveryUnavailable
	}
	if len(ownerKey) < 12 || strings.ContainsAny(ownerKey, "/\\.\x00") {
		return errors.New("invalid restore cleanup owner")
	}
	workspace := filepath.Join(o.server.Cfg.DataDir, "staging", "restore-check-"+ownerKey)
	intents := []moveCreateIntent{
		{workspace, moveContainerName(id, ownerKey, true)},
		{workspace, moveContainerName(id, ownerKey, false)},
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// Catch a late create during this cleanup when possible. An empty list,
	// even after the grace period, never retires an unresolved request.
	until := time.Now().Add(2 * time.Second)
	labels := map[string]string{"io.just-dashboard.restore-check": strconv.FormatInt(id, 10), "io.just-dashboard.restore-owner": ownerKey}
	for {
		if err := o.removeRecoveryContainers(ctx, id, labels, intents); err != nil {
			return err
		}
		pending := false
		for _, intent := range intents {
			_, err := os.Lstat(filepath.Join(workspace, ".creating-"+intent.name))
			if err == nil {
				pending = true
			} else if !os.IsNotExist(err) {
				return err
			}
		}
		if !pending {
			remaining, err := o.server.modules.docker.ListContainersWithLabels(ctx, labels)
			if err != nil || len(remaining) != 0 {
				return errors.New("unable to prove recovery container cleanup")
			}
			return nil
		}
		if time.Now().After(until) {
			return errors.New("Docker has not confirmed the recovery container creation outcome")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
	}
}

func (o *backupRecoveryChecker) removeRecoveryContainers(ctx context.Context, id int64, labels map[string]string, intents []moveCreateIntent) error {
	containers, err := o.server.modules.docker.ListContainersWithLabels(ctx, labels)
	if err != nil {
		return err
	}
	for _, item := range containers {
		detail, err := o.server.modules.docker.Inspect(ctx, item.ID)
		if err != nil {
			return err
		}
		for name, value := range labels {
			if detail.Labels[name] != value {
				return errors.New("restore container ownership changed")
			}
		}
		// Once we have observed this exact name with both ownership labels,
		// its create is no longer in flight. Resolve before removal so a crash
		// leaves either a listed container or a completed removal to recover.
		for _, intent := range intents {
			if detail.Name == intent.name {
				if err := intent.mark(false); err != nil {
					return err
				}
			}
		}
		err = o.server.modules.docker.RemoveContainer(ctx, item.ID, true, true)
		o.record(ctx, "backup.restore.check.remove", id, err)
		if err != nil {
			return err
		}
	}
	return nil
}

func (o *backupRecoveryChecker) record(ctx context.Context, action string, id int64, err error) {
	detail, _ := json.Marshal(map[string]any{"verificationId": id})
	o.server.Audit.Record(ctx, audit.Entry{Actor: "system", Action: action, Target: strconv.FormatInt(id, 10), Success: err == nil, Detail: string(detail)})
}

// CheckSpare starts the actual application, after its read-only checker.
// No deployment engine, proxy, public addresses, or production mounts are
// involved. Only the private copies under this test's workspace are writable.
func (o *backupRecoveryChecker) CheckSpare(ctx context.Context, r backups.RecoveryCheckRequest, spare backups.MoveSpare, imageID string) (time.Time, error) {
	docker := o.server.modules.docker
	root := filepath.Join(o.server.Cfg.DataDir, "staging", "restore-check-"+r.OwnerKey, "data")
	if docker == nil || !r.Move || len(r.OwnerKey) < 12 || strings.ContainsAny(r.OwnerKey, "/\\.\x00") ||
		r.Directory != root || spare.Image != r.Plan.Image || len(spare.Targets) == 0 {
		return time.Time{}, backups.ErrRecoveryUnavailable
	}
	spec := dockerx.ContainerSpec{
		Name:  moveContainerName(r.VerificationID, r.OwnerKey, false),
		Image: imageID, Command: spare.Command, NetworkMode: "none", NoNewPrivileges: true, CapDrop: []string{"ALL"},
		Labels: []dockerx.LabelSpec{{Name: "io.just-dashboard.restore-check", Value: strconv.FormatInt(r.VerificationID, 10)},
			{Name: "io.just-dashboard.restore-owner", Value: r.OwnerKey}},
		RestartPolicy: "no", Logging: dockerx.LogConfig{Driver: "none"},
		Limits: dockerx.ResourceLimits{MemoryMB: 512, MemorySwapMB: 512, CPUs: 1, PidsLimit: 128},
	}
	resolver := files.New([]string{root})
	for key, target := range spare.Targets {
		want := filepath.Join(root, key)
		dir, err := resolver.Resolve(want)
		if err != nil || dir != want || filepath.Dir(dir) != root {
			return time.Time{}, errors.New("invalid recovery volume")
		}
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() {
			return time.Time{}, errors.New("missing recovery volume")
		}
		spec.Mounts = append(spec.Mounts, dockerx.MountSpec{Type: "bind", Source: dir, Target: target})
	}
	id, err := docker.StartTrackedMoveSpare(ctx, spec, false, moveCreateIntent{filepath.Dir(root), spec.Name}.mark)
	o.record(ctx, "backup.restore.spare.start", r.VerificationID, err)
	if err != nil {
		return time.Time{}, err
	}
	return docker.WaitMoveHealth(ctx, id)
}
