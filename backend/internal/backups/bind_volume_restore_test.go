package backups

import (
	"os"
	"path/filepath"
	"testing"
)

// A bind volume's files are the folder it binds, which is what the coverage
// report hands a job (the volume's mountpoint is an empty folder until a
// container starts). That folder is a host path, not the volume's directory:
// the manifest does not call it a volume, and a restore in place on a host
// without it puts the folder back as a folder, with nothing asked of Docker.
// The bind volume, made again from its compose file, binds the folder as
// before.
func TestABindVolumesFolderIsArchivedAndRestoredAsAFolder(t *testing.T) {
	ctx := t.Context()
	a, b := newServer(t, "a9"), newServer(t, "b9")
	oldDocker := &fakeVolumes{root: t.TempDir(), volumes: map[string]map[string]string{
		"media": {"com.docker.compose.project": "media"},
	}}
	a.runner.WithVolumeProvisioner(oldDocker)
	bound := filepath.Join(t.TempDir(), "srv", "media")
	writeTree(t, bound, "films")
	destination := t.TempDir()
	run := a.run(t, a.job(t, "Volume media", []string{bound}, destination, false))
	source := run.Manifest.Sources[0]
	if source.Kind == SourceVolume || source.Volume != "" {
		t.Fatalf("the bound folder was recorded as a volume: %+v", source)
	}
	if name, ok := source.SourceVolume(); ok {
		t.Fatalf("the bound folder reads as volume %q", name)
	}

	newDocker := &fakeVolumes{root: t.TempDir(), volumes: map[string]map[string]string{}}
	b.runner.WithVolumeProvisioner(newDocker)
	result, err := b.runner.Import(ctx, ImportRequest{Destination: dirDestination(destination), Keys: []string{run.Artifact}})
	if err != nil || len(result.Runs) != 1 {
		t.Fatalf("import = %+v, %v", result, err)
	}
	if err := os.RemoveAll(filepath.Dir(bound)); err != nil {
		t.Fatal(err)
	}
	plan, err := b.runner.PlanRestoreInPlace(ctx, result.Runs[0].ID)
	if err != nil || len(plan) != 1 || plan[0].Kind != "path" || plan[0].Creates != "directory" || plan[0].Volume != "" {
		t.Fatalf("plan = %+v, %v", plan, err)
	}
	restored, err := b.runner.RestoreInPlace(ctx, result.Runs[0].ID)
	if err != nil || len(restored.Targets) != 1 || restored.Targets[0] != bound {
		t.Fatalf("restore = %+v, %v", restored, err)
	}
	if len(newDocker.created) != 0 {
		t.Fatalf("a restore of a bound folder made volumes %v", newDocker.created)
	}
	if note, err := os.ReadFile(filepath.Join(bound, "notes.txt")); err != nil || string(note) != "films" {
		t.Fatalf("restored = %q, %v", note, err)
	}
}
