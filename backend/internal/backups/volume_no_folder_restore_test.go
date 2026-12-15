package backups

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// sharedVolumes is Docker where a volume of a recorded name now keeps its
// files on a share: no folder here holds them, so it answers
// ErrVolumeHasNoFolder for it, as the API's provisioner does.
type sharedVolumes struct {
	*fakeVolumes
	shared string
}

func (s *sharedVolumes) refusal(name string) error {
	return fmt.Errorf("%w: volume %s keeps its files on a network share, not in a folder here; restore the archive into a directory instead", ErrVolumeHasNoFolder, name)
}

func (s *sharedVolumes) VolumeMountpoint(ctx context.Context, name string) (string, bool, error) {
	if name == s.shared {
		return "", false, s.refusal(name)
	}
	return s.fakeVolumes.VolumeMountpoint(ctx, name)
}

func (s *sharedVolumes) EnsureVolume(ctx context.Context, name string, labels map[string]string) (string, bool, error) {
	if name == s.shared {
		return "", false, s.refusal(name)
	}
	return s.fakeVolumes.EnsureVolume(ctx, name, labels)
}

// A volume of the recorded name whose files are on a share here has no
// folder a restore in place can write into. The plan says so against that
// source, in words the restore dialog shows before its confirmation, while
// the archive's other sources are still planned; failing the plan whole let
// the dialog fall back to the recorded mountpoint and offer the restore. The
// restore itself refuses before it writes or makes anything.
func TestARestorePlanRefusesAVolumeWithNoFolderHereAgainstItsSource(t *testing.T) {
	ctx := t.Context()
	a := newServer(t, "e1")
	docker := &fakeVolumes{root: t.TempDir(), volumes: map[string]map[string]string{"media": nil}}
	a.runner.WithVolumeProvisioner(docker)
	volume := docker.mountpoint("media")
	writeTree(t, volume, "films")
	folder := filepath.Join(t.TempDir(), "srv", "notes")
	writeTree(t, folder, "notes")
	run := a.run(t, a.job(t, "Media and notes", []string{volume, folder}, t.TempDir(), false))
	recorded := 0
	for _, source := range run.Manifest.Sources {
		if source.Kind == SourceVolume && source.Volume == "media" {
			recorded++
		}
	}
	if recorded != 1 {
		t.Fatalf("the volume was not recorded as one: %+v", run.Manifest.Sources)
	}

	// The volume is made again on a share; its old mountpoint is empty.
	if err := os.RemoveAll(volume); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(volume, 0o755); err != nil {
		t.Fatal(err)
	}
	a.runner.WithVolumeProvisioner(&sharedVolumes{fakeVolumes: docker, shared: "media"})
	plan, err := a.runner.PlanRestoreInPlace(ctx, run.ID)
	if err != nil || len(plan) != 2 {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	media, notes := plan[0], plan[1]
	if notes.Kind == SourceVolume {
		media, notes = notes, media
	}
	if media.Kind != SourceVolume || media.Volume != "media" ||
		!strings.Contains(media.Refused, "volume media keeps its files on a network share") ||
		!strings.Contains(media.Refused, "into a directory") || media.Exists || media.Creates != "" {
		t.Fatalf("the share's volume was planned as %+v", media)
	}
	if notes.Refused != "" || notes.Kind != "path" || !notes.Exists {
		t.Fatalf("the folder beside it was planned as %+v", notes)
	}

	_, err = a.runner.RestoreInPlace(ctx, run.ID)
	if err == nil || err.Error() != media.Refused {
		t.Fatalf("restore = %v, want the plan's refusal %q", err, media.Refused)
	}
	if entries, err := os.ReadDir(volume); err != nil || len(entries) != 0 {
		t.Fatalf("the share's empty mountpoint was written: %v, %v", entries, err)
	}
	if len(docker.created) != 0 {
		t.Fatalf("a refused restore made volumes %v", docker.created)
	}
}
