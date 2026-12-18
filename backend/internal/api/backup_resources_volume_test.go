package api

import (
	"slices"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
)

// coverageVolume is a volume as the Docker owner lists it, with its folder and
// where its files are kept read from its driver and options as the list reads
// them.
func coverageVolume(name, driver string, options map[string]string, users ...dockerx.VolumeUser) dockerx.VolumeDetail {
	mountpoint := "/var/lib/docker/volumes/" + name + "/_data"
	v := dockerx.VolumeDetail{
		Volume: dockerx.Volume{Name: name, Driver: driver, Mountpoint: mountpoint},
		UsedBy: users,
	}
	v.DataPath, v.Elsewhere = dockerx.VolumeFolder(driver, mountpoint, options)
	return v
}

// coveredByJob reads a volume's resource against one enabled job of these
// sources, as the report folds the jobs over it.
func coveredByJob(t *testing.T, v dockerx.VolumeDetail, sources ...string) backupResource {
	t.Helper()
	res, ok := volumeBackupResource(v)
	if !ok {
		t.Fatalf("%s: not listed", v.Name)
	}
	if res.CoveredBy == nil {
		res.CoveredBy = []backupCoverer{}
	}
	coverResource(&res, []*backups.Job{{ID: 7, Name: "Nightly", Sources: sources, Enabled: true}})
	return res
}

// A plain volume is backed up from its mountpoint, as before.
func TestCoverageBacksAPlainVolumeUpFromItsMountpoint(t *testing.T) {
	running := dockerx.VolumeUser{Name: "shop", State: "running"}
	v := coverageVolume("shop_uploads", "local", nil, running)
	res, ok := volumeBackupResource(v)
	if !ok {
		t.Fatal("a plain volume is not listed")
	}
	want := "/var/lib/docker/volumes/shop_uploads/_data"
	if !slices.Equal(res.Paths, []string{want}) || !slices.Equal(res.Suggest.Sources, []string{want}) {
		t.Fatalf("paths %v, suggested sources %v; want the mountpoint", res.Paths, res.Suggest.Sources)
	}
	if !slices.Equal(res.Suggest.PauseContainers, []string{"shop"}) || res.Suggest.Name != "Volume shop_uploads" {
		t.Fatalf("suggestion %+v", res.Suggest)
	}
	if res.Elsewhere != "" {
		t.Fatalf("a plain volume is kept %q", res.Elsewhere)
	}
	if got := coveredByJob(t, v, "/var/lib/docker/volumes"); !got.Configured {
		t.Fatal("a job of the volumes folder does not cover a plain volume")
	}
}

// A bind volume's files are the folder it binds, always there; its mountpoint
// is an empty folder until a container starts. So the suggestion is the bound
// folder, a job of that folder or a parent of it covers the volume, and a job
// of the mountpoint, which archives an empty folder while nothing runs, does
// not.
func TestCoverageBacksABindVolumeUpFromTheFolderItBinds(t *testing.T) {
	bind := map[string]string{"type": "none", "o": "bind", "device": "/srv/media"}
	v := coverageVolume("media", "local", bind)
	res, ok := volumeBackupResource(v)
	if !ok {
		t.Fatal("a bind volume is not listed")
	}
	if !slices.Equal(res.Paths, []string{"/srv/media"}) || !slices.Equal(res.Suggest.Sources, []string{"/srv/media"}) {
		t.Fatalf("paths %v, suggested sources %v; want the bound folder", res.Paths, res.Suggest.Sources)
	}
	if res.Elsewhere != "" {
		t.Fatalf("a bind volume is kept %q", res.Elsewhere)
	}
	for _, sources := range [][]string{{"/srv/media"}, {"/srv"}, {"/srv/media/"}} {
		if got := coveredByJob(t, v, sources...); !got.Configured || len(got.CoveredBy) != 1 {
			t.Errorf("a job of %v does not cover the bind volume: %+v", sources, got)
		}
	}
	for _, sources := range [][]string{{"/var/lib/docker/volumes/media/_data"}, {"/srv/media/films"}, {"/srv/medias"}} {
		if got := coveredByJob(t, v, sources...); got.Configured || len(got.CoveredBy) != 0 {
			t.Errorf("a job of %v covers the bind volume: %+v", sources, got)
		}
	}
}

// A share's, memory's or another driver's volume has no folder here that
// holds its files at every moment: the report lists it with where they are
// kept and no suggestion, never protected, even by a job of its mountpoint,
// and it sorts with what needs nothing done rather than leading the list as
// "not backed up".
func TestCoverageSaysWhereAVolumeIsKeptWhenNoFolderHereHoldsIt(t *testing.T) {
	cases := []struct {
		name      string
		driver    string
		options   map[string]string
		elsewhere string
	}{
		{"media_share", "local", map[string]string{"type": "nfs", "o": "addr=192.0.2.10", "device": ":/export/media"}, dockerx.KeptOnShare},
		{"office_share", "local", map[string]string{"type": "cifs", "device": "//nas.example.com/office"}, dockerx.KeptOnShare},
		{"cache_tmp", "local", map[string]string{"type": "tmpfs", "device": "tmpfs", "o": "size=64m"}, dockerx.KeptInMemory},
		{"scratch_disk", "local", map[string]string{"type": "ext4", "device": "/dev/sdb1"}, dockerx.KeptOnMount},
		{"cloud_bucket", "example/s3fs", nil, dockerx.KeptByDriver},
	}
	for _, c := range cases {
		v := coverageVolume(c.name, c.driver, c.options, dockerx.VolumeUser{Name: "app", State: "running"})
		res, ok := volumeBackupResource(v)
		if !ok {
			t.Errorf("%s: not listed", c.name)
			continue
		}
		if res.Elsewhere != c.elsewhere {
			t.Errorf("%s: kept %q, want %q", c.name, res.Elsewhere, c.elsewhere)
		}
		if len(res.Paths) != 0 || len(res.Suggest.Sources) != 0 || len(res.Suggest.PauseContainers) != 0 {
			t.Errorf("%s: suggests a backup of %v / %+v", c.name, res.Paths, res.Suggest)
		}
		if got := coveredByJob(t, v, v.Mountpoint); got.Configured || len(got.CoveredBy) != 0 {
			t.Errorf("%s: a job of its mountpoint covers it: %+v", c.name, got)
		}
	}

	// A plain volume with no mountpoint has nothing to back up and nothing to say.
	if _, ok := volumeBackupResource(dockerx.VolumeDetail{Volume: dockerx.Volume{Name: "odd", Driver: "local"}}); ok {
		t.Error("a plain volume with no mountpoint is listed")
	}

	resources := []backupResource{
		{Kind: "volume", Name: "a_kept_elsewhere", Elsewhere: dockerx.KeptOnShare},
		{Kind: "volume", Name: "b_protected", Protected: true},
		{Kind: "volume", Name: "c_unprotected"},
		{Kind: "dashboard", Name: "Just Dashboard"},
	}
	sortBackupResources(resources)
	var order []string
	for _, res := range resources {
		order = append(order, res.Name)
	}
	want := []string{"Just Dashboard", "c_unprotected", "a_kept_elsewhere", "b_protected"}
	if !slices.Equal(order, want) {
		t.Errorf("order %v, want %v", order, want)
	}
}

// A job of a bind's or a share's volume's mountpoint (what Back up… made
// before it read the folder) takes an empty folder whenever no container uses
// the volume, so it covers nothing; the report names it beside the volume so
// the reader learns why a job made for the volume does not count, rather than
// seeing it drop silently. A job of the folder, and any job of a plain
// volume, is coverage and is not named so.
func TestCoverageNamesAJobThatTakesOnlyAVolumesEmptyMountpoint(t *testing.T) {
	bind := coverageVolume("media", "local", map[string]string{"type": "none", "o": "bind", "device": "/srv/media"})
	share := coverageVolume("nas", "local", map[string]string{"type": "cifs", "device": "//nas.example.com/share"})
	plain := coverageVolume("shop", "local", nil)
	cases := []struct {
		name    string
		volume  dockerx.VolumeDetail
		sources []string
		covered bool
		empty   bool
	}{
		{"bind, its mountpoint", bind, []string{"/var/lib/docker/volumes/media/_data"}, false, true},
		{"bind, every volume's folder", bind, []string{"/var/lib/docker/volumes"}, false, true},
		{"bind, its folder", bind, []string{"/srv/media"}, true, false},
		{"bind, both", bind, []string{"/srv/media", "/var/lib/docker/volumes"}, true, false},
		{"bind, elsewhere", bind, []string{"/srv/other"}, false, false},
		{"share, its mountpoint", share, []string{"/var/lib/docker/volumes/nas/_data"}, false, true},
		{"plain, its mountpoint", plain, []string{"/var/lib/docker/volumes/shop/_data"}, true, false},
		{"plain, elsewhere", plain, []string{"/srv"}, false, false},
	}
	for _, c := range cases {
		res := coveredByJob(t, c.volume, c.sources...)
		if res.Configured != c.covered {
			t.Errorf("%s: configured %v, want %v", c.name, res.Configured, c.covered)
		}
		named := len(res.EmptyBy) == 1 && res.EmptyBy[0].JobID == 7 && res.EmptyBy[0].JobName == "Nightly"
		if named != c.empty || (!c.empty && len(res.EmptyBy) > 0) {
			t.Errorf("%s: emptyBy %+v, want the job named %v", c.name, res.EmptyBy, c.empty)
		}
	}
}
