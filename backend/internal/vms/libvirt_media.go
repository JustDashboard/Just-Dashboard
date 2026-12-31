package vms

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

const (
	libvirtBoot      = "/var/lib/libvirt/boot"
	libvirtImages    = "/var/lib/libvirt/images"
	libvirtMediaHelp = "Place a trusted Linux installer such as debian-12-amd64.iso in /var/lib/libvirt/boot. Use a lowercase filename, root ownership and mode 0444."
	libvirtPoolHelp  = "Use an active directory pool named default at /var/lib/libvirt/images. The directories must be owned by root and writable only by root."
)

// The ISO filename becomes a virt-install option value. Keep its own comma
// and equals syntax, as well as path separators, outside this grammar.
var libvirtISOName = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,126}\.iso$`)

type libvirtISO struct {
	name     string
	identity string
}

// A privileged tool will open the path again after discovery. Check that
// another account cannot swap any component, including through a symlink.
// The caller provides a fixed directory or a verified registry entry.
func trustedVMDirectory(root, dir string, uid uint32) (string, error) {
	path := root
	for component := range strings.SplitSeq(strings.TrimPrefix(dir, "/"), "/") {
		path = filepath.Join(path, component)
		info, err := os.Lstat(path)
		if err != nil {
			return "", err
		}
		st, ok := info.Sys().(*syscall.Stat_t)
		if !ok || !info.IsDir() || st.Uid != uid || info.Mode().Perm()&0022 != 0 {
			return "", errUnavailable
		}
	}
	return path, nil
}

func libvirtHostMedia(ctx context.Context, name string) ([]libvirtISO, error) {
	var images []libvirtISO
	var err error
	if enter := hostexec.InHostMounts(func() {
		images, err = libvirtMediaFiles(ctx, "/", 0, name)
	}); enter != nil {
		return nil, errUnavailable
	}
	return images, err
}

func libvirtMediaFiles(ctx context.Context, root string, uid uint32, name string) ([]libvirtISO, error) {
	boot, err := trustedVMDirectory(root, libvirtBoot, uid)
	if err != nil {
		return nil, err
	}
	dir, err := os.Open(boot)
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	entries, err := dir.ReadDir(1025)
	if len(entries) > 1024 || err != nil && !errors.Is(err, io.EOF) {
		return nil, errUnavailable
	}
	var images []libvirtISO
	for _, entry := range entries {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !libvirtISOName.MatchString(entry.Name()) || !entry.Type().IsRegular() {
			continue
		}
		if id, ok := libvirtISOIdentity(filepath.Join(boot, entry.Name()), uid); ok {
			images = append(images, libvirtISO{name: entry.Name(), identity: id})
		}
	}
	if len(images) == 0 {
		return nil, nil
	}
	pool, err := trustedVMDirectory(root, libvirtImages, uid)
	if err != nil {
		return nil, fail(libvirtPoolHelp)
	}
	if name != "" {
		if !validName(name) {
			return nil, errInvalid
		}
		// A previous undefine can leave an unregistered image on disk.
		// Never silently adopt it or follow even a dangling symlink.
		if _, err := os.Lstat(filepath.Join(pool, name+".qcow2")); !errors.Is(err, os.ErrNotExist) {
			return nil, errConflict
		}
	}
	slices.SortFunc(images, func(a, b libvirtISO) int { return strings.Compare(a.name, b.name) })
	return images, nil
}

func libvirtISOIdentity(path string, uid uint32) (string, bool) {
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return "", false
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0222 != 0 {
		return "", false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || st.Uid != uid || st.Nlink != 1 {
		return "", false
	}
	// Check the ISO 9660 identifier without mounting or unpacking media.
	// The operator still needs to verify the distribution and its signature.
	var descriptor [2048]byte
	if _, err := file.ReadAt(descriptor[:], 16*2048); err != nil || string(descriptor[1:6]) != "CD001" {
		return "", false
	}
	return fmt.Sprintf("%s:%d:%d:%d:%d:%d:%x", filepath.Base(path), st.Dev, st.Ino,
		info.Size(), st.Ctim.Sec, st.Ctim.Nsec, sha256.Sum256(descriptor[:])), true
}

func libvirtActiveDefault(ctx context.Context, r runner, args ...string) bool {
	out, err := virsh(ctx, r, args...)
	if err != nil {
		return false
	}
	for line := range strings.SplitSeq(string(out), "\n") {
		if strings.TrimSpace(line) == "default" {
			return true
		}
	}
	return false
}

func libvirtInstallPool(ctx context.Context, r runner) string {
	if !libvirtActiveDefault(ctx, r, "pool-list", "--name", "--type", "dir") {
		return ""
	}
	var pool struct {
		XMLName xml.Name `xml:"pool"`
		Type    string   `xml:"type,attr"`
		Name    string   `xml:"name"`
		UUID    string   `xml:"uuid"`
		Path    string   `xml:"target>path"`
	}
	out, err := virsh(ctx, r, "pool-dumpxml", "default")
	if err != nil || xml.Unmarshal(out, &pool) != nil || pool.Type != "dir" || pool.Name != "default" ||
		!vmUUID.MatchString(pool.UUID) || pool.Path != libvirtImages {
		return ""
	}
	return pool.UUID
}

func libvirtInstallNetwork(ctx context.Context, r runner) string {
	if !libvirtActiveDefault(ctx, r, "net-list", "--name") {
		return ""
	}
	var network struct {
		XMLName xml.Name `xml:"network"`
		Name    string   `xml:"name"`
		UUID    string   `xml:"uuid"`
		Forward struct {
			Mode string `xml:"mode,attr"`
		} `xml:"forward"`
	}
	out, err := virsh(ctx, r, "net-dumpxml", "default")
	if err != nil || xml.Unmarshal(out, &network) != nil || network.Name != "default" ||
		!vmUUID.MatchString(network.UUID) || network.Forward.Mode != "nat" {
		return ""
	}
	return network.UUID
}

func (d libvirtDriver) media(ctx context.Context, r runner, name string) ([]InstallMedium, error) {
	if !r.available(ctx, "virt-install") {
		return nil, fail("Install virt-install on the server. Serial installs also need xorriso. Graphical installs need python3-libvirt.")
	}
	scan := d.mediaFiles
	if scan == nil {
		scan = libvirtHostMedia
	}
	files, err := scan(ctx, name)
	if errors.Is(err, errConflict) {
		return nil, fail("An image already exists for this machine name. Choose a new name to preserve the existing disk.")
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if errors.Is(err, fail(libvirtPoolHelp)) {
		return nil, err
	}
	if err != nil || len(files) == 0 {
		return nil, fail(libvirtMediaHelp)
	}
	pool := libvirtInstallPool(ctx, r)
	if pool == "" {
		return nil, fail(libvirtPoolHelp)
	}
	netID, network := libvirtInstallNetwork(ctx, r), "none"
	if netID != "" {
		network = "default"
	}
	var consoles []string
	if r.available(ctx, "xorriso") {
		consoles = append(consoles, "")
	}
	if libvirtDisplayAvailable(ctx, r) {
		consoles = append(consoles, "vnc")
	}
	if len(consoles) == 0 {
		return nil, fail("Serial installs need xorriso. Graphical installs need python3-libvirt on this server.")
	}
	media := make([]InstallMedium, 0, len(files)*len(consoles))
	for _, file := range files {
		// Boot method, optical media, pool and network all belong to
		// the reviewed selection. The request supplies none of their paths.
		for _, display := range consoles {
			hash := sha256.Sum256([]byte(file.identity + "\x00" + pool + "\x00" + netID + "\x00" + display))
			media = append(media, InstallMedium{ID: "iso-" + hex.EncodeToString(hash[:16]), Name: file.name, Network: network, Display: display})
		}
	}
	return media, nil
}

func (d libvirtDriver) installMedia(ctx context.Context, r runner) ([]InstallMedium, string) {
	media, err := d.media(ctx, r, "")
	if err != nil {
		return nil, publicError(err).Error()
	}
	return media, ""
}

func (d libvirtDriver) install(ctx context.Context, r runner, req CreateRequest) error {
	if !validName(req.Name) || !validResources(req.CPUs, req.MemoryMiB) || req.DiskGiB < 2 || req.DiskGiB > 4096 || !strings.HasPrefix(req.Source, "iso-") {
		return errInvalid
	}
	media, err := d.media(ctx, r, req.Name)
	if err != nil {
		return err
	}
	selected := slices.IndexFunc(media, func(m InstallMedium) bool { return m.ID == req.Source })
	if selected < 0 || !libvirtISOName.MatchString(media[selected].Name) {
		return errConflict
	}
	names, err := virsh(ctx, r, "list", "--all", "--name")
	if err != nil {
		return err
	}
	for name := range strings.SplitSeq(string(names), "\n") {
		if strings.TrimSpace(name) == req.Name {
			return fail("A libvirt machine already uses this name.")
		}
	}
	network := "none"
	if media[selected].Network == "default" {
		network = "network=default,model=virtio"
	}
	// A pool allocation asks libvirt for a fresh volume. Supplying a path
	// instead can reuse an existing disk. Both methods eject the ISO before
	// the next boot. New releases can precede the host's osinfo database.
	args := []string{"--connect", qemuSystem, "--name", req.Name,
		"--memory", strconv.Itoa(req.MemoryMiB), "--vcpus", strconv.Itoa(req.CPUs),
		"--disk", "pool=default,format=qcow2,bus=virtio,size=" + strconv.Itoa(req.DiskGiB),
		"--network", network}
	iso := filepath.Join(libvirtBoot, media[selected].Name)
	if media[selected].Display == "vnc" {
		// Only an authenticated libvirt client can supply a display socket.
		// Do not create a VNC listener, even on the loopback interface.
		args = append(args, "--cdrom", iso, "--graphics", "vnc,listen=none")
	} else {
		console := "ttyS0"
		if runtime.GOARCH == "arm64" {
			console = "ttyAMA0"
		}
		args = append(args, "--location", iso, "--extra-args=console="+console+",115200n8", "--graphics", "none")
	}
	args = append(args, "--console", "pty,target.type=serial", "--noautoconsole", "--osinfo", "detect=on,name=linux2020")
	_, err = r.run(ctx, "virt-install", args...)
	if errors.Is(err, errCommand) {
		if media[selected].Display == "vnc" {
			return fail("The graphical installer did not start. Check that Libvirt supports VNC without a listener and inspect the domain and disk before retrying.")
		}
		return fail("The Linux installer did not start. Check that virt-install recognizes the ISO and can read its kernel and initrd. Inspect libvirt for a partial installation before retrying.")
	}
	return err
}
