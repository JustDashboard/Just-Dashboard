package dockerx

import "testing"

// The list says whether a volume has driver options — which is what keeps it
// out of a prune — without carrying the options, whose `o=` can hold a CIFS
// share's password.
func TestOptionMountNamesOptionsWithoutCarryingThem(t *testing.T) {
	cases := []struct {
		options map[string]string
		want    string
	}{
		{nil, ""},
		{map[string]string{}, ""},
		{map[string]string{"type": "nfs", "o": "addr=10.0.0.2,rw", "device": ":/export"}, "nfs"},
		{map[string]string{"type": "cifs", "o": "username=u,password=p", "device": "//nas/share"}, "cifs"},
		{map[string]string{"type": "none", "o": "bind", "device": "/srv/data"}, "bind"},
		{map[string]string{"o": "rw,bind,noexec", "device": "/srv/data"}, "bind"},
		{map[string]string{"type": "none", "o": "rbind,ro", "device": "/srv/data"}, "bind"},
		{map[string]string{"type": "none", "o": "binding", "device": "/srv/data"}, "custom"},
		{map[string]string{"type": "tmpfs", "o": "size=64m,uid=1000", "device": "tmpfs"}, "tmpfs"},
		{map[string]string{"size": "10G"}, "custom"},
	}
	for _, c := range cases {
		if got := optionMount(c.options); got != c.want {
			t.Errorf("optionMount(%v) = %q, want %q", c.options, got, c.want)
		}
	}
}

// Where a volume's files are at every moment: a plain local volume's
// mountpoint, a bind volume's device folder (which Docker binds onto the
// mountpoint only while a container uses it), and nothing where the files
// are on this server only while something mounts the volume.
func TestVolumeDataPathIsWhereTheFilesAlwaysAre(t *testing.T) {
	const mountpoint = "/var/lib/docker/volumes/v/_data"
	cases := []struct {
		name    string
		driver  string
		options map[string]string
		want    string
	}{
		{"plain", "local", nil, mountpoint},
		{"a quota is no mount", "local", map[string]string{"size": "10G"}, mountpoint},
		{"mount options alone are no mount", "local", map[string]string{"o": "uid=1000"}, mountpoint},
		{"bind", "local", map[string]string{"type": "none", "o": "bind", "device": "/srv/data"}, "/srv/data"},
		{"bind among flags", "local", map[string]string{"o": "rw,bind", "device": "/srv/data/../shop/"}, "/srv/shop"},
		{"relative bind", "local", map[string]string{"type": "none", "o": "bind", "device": "data"}, ""},
		{"bind with no device", "local", map[string]string{"type": "none", "o": "bind"}, ""},
		{"nfs", "local", map[string]string{"type": "nfs", "o": "addr=192.0.2.5", "device": ":/export"}, ""},
		{"cifs", "local", map[string]string{"type": "cifs", "device": "//nas.example.com/share"}, ""},
		{"tmpfs", "local", map[string]string{"type": "tmpfs", "device": "tmpfs"}, ""},
		{"a block device", "local", map[string]string{"device": "/dev/sdb1"}, ""},
		{"another driver", "rclone", nil, ""},
		{"another driver's bind", "local-persist", map[string]string{"o": "bind", "device": "/srv/x"}, ""},
	}
	for _, c := range cases {
		if got := volumeDataPath(c.driver, mountpoint, c.options); got != c.want {
			t.Errorf("%s: volumeDataPath(%q, %v) = %q, want %q", c.name, c.driver, c.options, got, c.want)
		}
	}
}

// Where a volume's files are kept when no folder here holds them at every
// moment, which the backups coverage says instead of offering a backup of an
// empty mountpoint: a share, memory, another filesystem the local driver
// mounts, or another driver. A volume whose files are a folder here, and a
// plain one with no mountpoint at all, are none of these.
func TestVolumeFolderSaysWhereFilesAreKeptWhenNoFolderHoldsThem(t *testing.T) {
	const mountpoint = "/var/lib/docker/volumes/v/_data"
	cases := []struct {
		name       string
		driver     string
		mountpoint string
		options    map[string]string
		folder     string
		elsewhere  string
	}{
		{"plain", "local", mountpoint, nil, mountpoint, ""},
		{"a quota is no mount", "local", mountpoint, map[string]string{"size": "10G"}, mountpoint, ""},
		{"bind", "local", mountpoint, map[string]string{"type": "none", "o": "bind", "device": "/srv/media"}, "/srv/media", ""},
		{"nfs", "local", mountpoint, map[string]string{"type": "nfs", "o": "addr=192.0.2.5", "device": ":/export"}, "", KeptOnShare},
		{"nfs4", "local", mountpoint, map[string]string{"type": "nfs4", "device": ":/export"}, "", KeptOnShare},
		{"cifs", "local", mountpoint, map[string]string{"type": "cifs", "device": "//nas.example.com/share"}, "", KeptOnShare},
		{"smb3", "local", mountpoint, map[string]string{"type": "smb3", "device": "//nas.example.com/share"}, "", KeptOnShare},
		{"tmpfs", "local", mountpoint, map[string]string{"type": "tmpfs", "device": "tmpfs", "o": "size=64m"}, "", KeptInMemory},
		{"ramfs", "local", mountpoint, map[string]string{"type": "ramfs"}, "", KeptInMemory},
		{"a disk", "local", mountpoint, map[string]string{"type": "ext4", "device": "/dev/sdb1"}, "", KeptOnMount},
		{"a disk with no type", "local", mountpoint, map[string]string{"device": "/dev/sdb1"}, "", KeptOnMount},
		{"a relative bind", "local", mountpoint, map[string]string{"type": "none", "o": "bind", "device": "data"}, "", KeptOnMount},
		// What the gate and Back up… must not misread: an rbind is a bind,
		// a btrfs device is a disk, and Docker's own flag parsing is case
		// sensitive, so "BIND" binds nothing and the mount it asks for fails.
		{"an rbind among flags", "local", mountpoint, map[string]string{"type": "none", "o": "rbind,ro", "device": "/srv/media/"}, "/srv/media", ""},
		{"a bind after another flag", "local", mountpoint, map[string]string{"type": "none", "o": "ro,bind", "device": "/srv/media"}, "/srv/media", ""},
		// Docker hands "o" to mount(2) split on commas and unchanged, so a
		// flag with a space before it, or a word that only holds "bind",
		// binds nothing.
		{"a spaced bind", "local", mountpoint, map[string]string{"type": "none", "o": "ro, bind", "device": "/srv/media"}, "", KeptOnMount},
		{"nobind is no bind", "local", mountpoint, map[string]string{"type": "none", "o": "nobind", "device": "/srv/media"}, "", KeptOnMount},
		{"a btrfs subvolume", "local", mountpoint, map[string]string{"type": "btrfs", "o": "subvol=@data", "device": "/dev/sdb1"}, "", KeptOnMount},
		{"BIND in capitals", "local", mountpoint, map[string]string{"type": "none", "o": "BIND", "device": "/srv/media"}, "", KeptOnMount},
		{"another driver", "rclone", mountpoint, nil, "", KeptByDriver},
		{"another driver with no mountpoint", "example/plugin", "", nil, "", KeptByDriver},
		{"a plain volume with no mountpoint", "local", "", nil, "", ""},
	}
	for _, c := range cases {
		folder, elsewhere := VolumeFolder(c.driver, c.mountpoint, c.options)
		if folder != c.folder || elsewhere != c.elsewhere {
			t.Errorf("%s: VolumeFolder = (%q, %q), want (%q, %q)", c.name, folder, elsewhere, c.folder, c.elsewhere)
		}
	}
}
