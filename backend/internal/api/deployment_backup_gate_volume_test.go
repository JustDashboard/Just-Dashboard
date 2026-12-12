package api

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
)

// The gate requires a backup of where a persistent volume's files are at
// every moment, as the coverage report reads it: a plain volume's mountpoint,
// the folder a bind volume binds. A share's or another mount's volume has an
// empty mountpoint whenever no container uses it, so the gate refuses it
// rather than passing on an archive of that empty folder; another driver's
// volume is refused as before, and says it is kept by its driver; a tmpfs or
// ramfs volume is memory, with nothing to cover.
func TestGateVolumeFolderIsWhereTheFilesAlwaysAre(t *testing.T) {
	const mountpoint = "/var/lib/docker/volumes/data/_data"
	cases := []struct {
		name      string
		driver    string
		options   map[string]string
		folder    string
		elsewhere bool
		memory    bool
	}{
		{"plain", "local", nil, mountpoint, false, false},
		{"bind", "local", map[string]string{"type": "none", "o": "bind", "device": "/srv/media"}, "/srv/media", false, false},
		{"nfs", "local", map[string]string{"type": "nfs", "o": "addr=192.0.2.10", "device": ":/export"}, "", true, false},
		{"cifs", "local", map[string]string{"type": "cifs", "device": "//nas.example.com/share"}, "", true, false},
		{"tmpfs", "local", map[string]string{"type": "tmpfs", "device": "tmpfs"}, "", false, true},
		{"ramfs", "local", map[string]string{"type": "ramfs", "device": "ramfs"}, "", false, true},
		{"a disk", "local", map[string]string{"type": "ext4", "device": "/dev/sdb1"}, "", true, false},
		{"another driver", "example/plugin", nil, "", true, false},
	}
	for _, c := range cases {
		folder, err := gateVolumeFolder(c.driver, mountpoint, c.options)
		if folder != c.folder {
			t.Errorf("%s: folder %q, want %q", c.name, folder, c.folder)
		}
		if got := errors.Is(err, errVolumeKeptElsewhere); got != c.elsewhere {
			t.Errorf("%s: kept elsewhere = %v (%v), want %v", c.name, got, err, c.elsewhere)
		}
		if got := errors.Is(err, errVolumeInMemory); got != c.memory {
			t.Errorf("%s: memory = %v (%v), want %v", c.name, got, err, c.memory)
		}
		if c.folder == "" && err == nil {
			t.Errorf("%s: no folder and no refusal", c.name)
		}
	}
}

// A deployment whose persistent volume is kept elsewhere is told so in the
// gate's evidence, not that the volume could not be inspected, and the gate
// stays closed even when a job names the volume's mountpoint.
func TestDeploymentBackupGateRefusesAVolumeKeptElsewhere(t *testing.T) {
	server := testServer(t)
	root := server.Cfg.FileRoots[0]
	// The share's mountpoint as it is while no container uses it: there, and empty.
	mountpoint := filepath.Join(root, "volumes", "media_share", "_data")
	if err := os.MkdirAll(mountpoint, 0o700); err != nil {
		t.Fatal(err)
	}
	job, err := server.modules.backupStore.Create(t.Context(), &backups.Job{
		Name: "share-coverage", Sources: []string{mountpoint}, TargetKind: backups.TargetLocal,
		Target: backups.TargetConfig{Path: filepath.Join(root, "archives")},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	gate := newDeploymentBackupGate(server.modules.backupStore, server.modules.backupRunner, nil)
	gate.volumePath = func(context.Context, string) (string, error) {
		return gateVolumeFolder("local", mountpoint, map[string]string{"type": "nfs", "device": ":/export/media"})
	}
	evidence, err := gate.Evaluate(t.Context(), deploy.BackupGateRequest{
		JobID: job.ID, RequiredBeforeDeploy: true, PersistentSources: []string{"media_share"},
	})
	if !errors.Is(err, errVolumeKeptElsewhere) {
		t.Fatalf("a volume kept on a share passed the gate: %#v, %v", evidence, err)
	}
	if !strings.Contains(evidence.Detail, "persistent volume media_share keeps its files on a network share") ||
		evidence.RunID != 0 {
		t.Fatalf("evidence %#v", evidence)
	}
}

// A tmpfs volume is memory, as Compose's own tmpfs mounts are, which the gate
// never asks a job to cover: it is passed over, so a deployment that keeps a
// cache in one is not refused by a gate no job could ever satisfy, and the
// rest of its storage is still held to the job.
func TestDeploymentBackupGatePassesOverAVolumeThatIsMemory(t *testing.T) {
	server := testServer(t)
	root := server.Cfg.FileRoots[0]
	data := filepath.Join(root, "srv", "app")
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	job, err := server.modules.backupStore.Create(t.Context(), &backups.Job{
		Name: "app-coverage", Sources: []string{data}, TargetKind: backups.TargetLocal,
		Target: backups.TargetConfig{Path: filepath.Join(root, "archives")},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	gate := newDeploymentBackupGate(server.modules.backupStore, server.modules.backupRunner, nil)
	gate.volumePath = func(_ context.Context, name string) (string, error) {
		mountpoint := filepath.Join(root, "volumes", name, "_data")
		if name == "render_cache" {
			return gateVolumeFolder("local", mountpoint, map[string]string{"type": "tmpfs", "device": "tmpfs"})
		}
		return gateVolumeFolder("local", mountpoint, map[string]string{"type": "none", "o": "bind", "device": data})
	}
	persistent, _, detail, err := gate.coverage(t.Context(), job, []string{"render_cache", "app_data"}, nil)
	if err != nil || detail != "" {
		t.Fatalf("a memory volume refused the gate: %q, %v", detail, err)
	}
	resolved, err := server.modules.backupStore.ResolveSource(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(persistent) != 1 || persistent[0] != resolved {
		t.Fatalf("persistent %v, want only the bind volume's folder %s", persistent, resolved)
	}
}

// A linked database whose data directory is a tmpfs or a share's volume is
// ephemeral or kept elsewhere, and the gate holds a database to a native dump
// there, as it does a database on a tmpfs mount: passing over it, as an
// application's own tmpfs volume is passed over, let any job at all satisfy
// the database's coverage with nothing in its archive.
func TestDeploymentBackupGateHoldsADatabaseOnAVolumeKeptElsewhereToItsDump(t *testing.T) {
	server := testServer(t)
	root := server.Cfg.FileRoots[0]
	data := filepath.Join(root, "srv", "app")
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	job, err := server.modules.backupStore.Create(t.Context(), &backups.Job{
		Name: "app-coverage", Sources: []string{data}, TargetKind: backups.TargetLocal,
		Target: backups.TargetConfig{Path: filepath.Join(root, "archives")},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for kind, options := range map[string]map[string]string{
		"memory": {"type": "tmpfs", "device": "tmpfs"},
		"share":  {"type": "nfs", "o": "addr=192.0.2.10", "device": ":/export/pg"},
	} {
		gate := newDeploymentBackupGate(server.modules.backupStore, server.modules.backupRunner, nil).
			WithDatabaseSources(func(context.Context, int64) ([]string, error) { return []string{"pg_data"}, nil })
		gate.volumePath = func(_ context.Context, name string) (string, error) {
			return gateVolumeFolder("local", filepath.Join(root, "volumes", name, "_data"), options)
		}
		_, _, detail, err := gate.coverage(t.Context(), job, nil, []int64{7})
		if err == nil {
			t.Fatalf("%s: a database whose data is in volume pg_data passed a job that holds none of it", kind)
		}
		if !strings.Contains(detail, "pg_data") || !strings.Contains(detail, "database dumps") {
			t.Fatalf("%s: detail %q does not name the volume and the dump that covers it", kind, detail)
		}
	}
}

// The refusal names the volume and where its files are, and what can be
// done, because no job here can ever satisfy it: the evidence is where the
// reader learns why their deployment stopped. Another driver's volume is
// such a volume too, not one that "could not be inspected".
func TestDeploymentBackupGateSaysWhichVolumeIsKeptWhere(t *testing.T) {
	server := testServer(t)
	root := server.Cfg.FileRoots[0]
	data := filepath.Join(root, "srv", "app")
	if err := os.MkdirAll(data, 0o700); err != nil {
		t.Fatal(err)
	}
	job, err := server.modules.backupStore.Create(t.Context(), &backups.Job{
		Name: "app-coverage", Sources: []string{data}, TargetKind: backups.TargetLocal,
		Target: backups.TargetConfig{Path: filepath.Join(root, "archives")},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		driver  string
		options map[string]string
		where   string
	}{
		{"local", map[string]string{"type": "cifs", "device": "//nas.example.com/media"}, "on a network share"},
		{"local", map[string]string{"type": "ext4", "device": "/dev/sdb1"}, "on a filesystem it mounts"},
		{"example/plugin", nil, "with its driver"},
	}
	for _, c := range cases {
		gate := newDeploymentBackupGate(server.modules.backupStore, server.modules.backupRunner, nil)
		gate.volumePath = func(_ context.Context, name string) (string, error) {
			return gateVolumeFolder(c.driver, filepath.Join(root, "volumes", name, "_data"), c.options)
		}
		_, _, detail, err := gate.coverage(t.Context(), job, []string{"media"}, nil)
		if !errors.Is(err, errVolumeKeptElsewhere) {
			t.Fatalf("%s: err %v, want a volume kept elsewhere", c.where, err)
		}
		if !strings.Contains(detail, "persistent volume media keeps its files "+c.where) ||
			!strings.Contains(detail, "backup policy") {
			t.Fatalf("%s: detail %q", c.where, detail)
		}
	}
}

// After the upgrade, a job of a bind volume's mountpoint (what Back up… made
// before it read the folder) no longer satisfies the gate, which fails closed
// until a job takes the folder the volume binds. The refusal is the only
// thing the reader sees of it, so it names the volume, the folder and the way
// out; a job of the folder then passes.
func TestDeploymentBackupGateNamesTheBindVolumeAMountpointJobMisses(t *testing.T) {
	server := testServer(t)
	root := server.Cfg.FileRoots[0]
	data := filepath.Join(root, "srv", "photos")
	mountpoint := filepath.Join(root, "volumes", "photos", "_data")
	for _, dir := range []string{data, mountpoint} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	gate := newDeploymentBackupGate(server.modules.backupStore, server.modules.backupRunner, nil)
	gate.volumePath = func(_ context.Context, name string) (string, error) {
		return gateVolumeFolder("local", filepath.Join(root, "volumes", name, "_data"),
			map[string]string{"type": "none", "o": "bind", "device": data})
	}
	folder, err := server.modules.backupStore.ResolveSource(data)
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		name    string
		sources []string
		covered bool
	}{
		{"its mountpoint", []string{mountpoint}, false},
		{"its folder", []string{data}, true},
	} {
		job, err := server.modules.backupStore.Create(t.Context(), &backups.Job{
			Name: "Volume photos " + c.name, Sources: c.sources, TargetKind: backups.TargetLocal,
			Target: backups.TargetConfig{Path: filepath.Join(root, "archives")},
		}, nil)
		if err != nil {
			t.Fatal(err)
		}
		_, _, detail, err := gate.coverage(t.Context(), job, []string{"photos"}, nil)
		if c.covered {
			if err != nil || detail != "" {
				t.Fatalf("%s: a job of the bound folder was refused: %q, %v", c.name, detail, err)
			}
			continue
		}
		want := "persistent volume photos keeps its files in " + folder + ", which the backup job does not take; add that folder to the job"
		if err == nil || detail != want {
			t.Fatalf("%s: detail %q (%v), want %q", c.name, detail, err, want)
		}
	}

	// A bind volume's folder outside the roots this dashboard reads is named
	// with the volume too, rather than as a path that could not be resolved.
	outside := newDeploymentBackupGate(server.modules.backupStore, server.modules.backupRunner, nil)
	outside.volumePath = func(_ context.Context, name string) (string, error) {
		return gateVolumeFolder("local", filepath.Join(root, "volumes", name, "_data"),
			map[string]string{"type": "none", "o": "bind", "device": filepath.Join(filepath.Dir(root), "elsewhere")})
	}
	job, err := server.modules.backupStore.Create(t.Context(), &backups.Job{
		Name: "Everything", Sources: []string{root}, Excludes: []string{filepath.Join(root, "archives")},
		TargetKind: backups.TargetLocal, Target: backups.TargetConfig{Path: filepath.Join(root, "archives")},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	_, _, detail, err := outside.coverage(t.Context(), job, []string{"photos"}, nil)
	if want := "persistent volume photos keeps its files outside the allowed roots"; err == nil || detail != want {
		t.Fatalf("outside the roots: detail %q (%v), want %q", detail, err, want)
	}
}
