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
// the folder a bind volume binds. A share's, memory's or another mount's
// volume has an empty mountpoint whenever no container uses it, so the gate
// refuses it rather than passing on an archive of that empty folder; another
// driver's volume is refused as before.
func TestGateVolumeFolderIsWhereTheFilesAlwaysAre(t *testing.T) {
	const mountpoint = "/var/lib/docker/volumes/data/_data"
	cases := []struct {
		name      string
		driver    string
		options   map[string]string
		folder    string
		elsewhere bool
	}{
		{"plain", "local", nil, mountpoint, false},
		{"bind", "local", map[string]string{"type": "none", "o": "bind", "device": "/srv/media"}, "/srv/media", false},
		{"nfs", "local", map[string]string{"type": "nfs", "o": "addr=192.0.2.10", "device": ":/export"}, "", true},
		{"cifs", "local", map[string]string{"type": "cifs", "device": "//nas.example.com/share"}, "", true},
		{"tmpfs", "local", map[string]string{"type": "tmpfs", "device": "tmpfs"}, "", true},
		{"a disk", "local", map[string]string{"type": "ext4", "device": "/dev/sdb1"}, "", true},
		{"another driver", "example/plugin", nil, "", false},
	}
	for _, c := range cases {
		folder, err := gateVolumeFolder(c.driver, mountpoint, c.options)
		if folder != c.folder {
			t.Errorf("%s: folder %q, want %q", c.name, folder, c.folder)
		}
		if got := errors.Is(err, errVolumeKeptElsewhere); got != c.elsewhere {
			t.Errorf("%s: kept elsewhere = %v (%v), want %v", c.name, got, err, c.elsewhere)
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
	if !strings.Contains(evidence.Detail, "not in a folder this server can archive") || evidence.RunID != 0 {
		t.Fatalf("evidence %#v", evidence)
	}
}
