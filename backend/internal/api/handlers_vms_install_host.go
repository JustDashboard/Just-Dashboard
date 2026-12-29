package api

import (
	"context"
	"errors"
	"io"
	"io/fs"
	"os"
	"runtime"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostpower"
)

// Only the digest of these observations leaves the server. The boot ID
// invalidates a review after a restart or a switch to a different server.
type vmInstallHost struct {
	BootID, Arch, Distro, Release string
	Root, Systemd, Tool, Existing bool
	KVM, APT, Python, Snapd       bool
}

func inspectVMInstallHost(tool string) (vmInstallHost, error) {
	var h vmInstallHost
	var readErr error
	// Resolve absolute links (notably /snap/bin/*) in the same namespace
	// the VM drivers run in. A failed switch must never authorize a write
	// against what this container alone happens to have installed.
	err := hostexec.InHostMounts(func() {
		h, readErr = vmHostFiles(os.DirFS("/"), tool)
	})
	h.Arch, h.Root, h.BootID = runtime.GOARCH, os.Geteuid() == 0, hostpower.New().BootID()
	return h, errors.Join(err, readErr)
}

func vmHostFiles(root fs.FS, tool string) (vmInstallHost, error) {
	var readErr error
	stat := func(path string) fs.FileMode {
		info, err := fs.Stat(root, path)
		if err == nil {
			return info.Mode()
		}
		// An unreadable client or state directory is not evidence of absence.
		if !errors.Is(err, fs.ErrNotExist) {
			readErr = err
		}
		return 0
	}
	executable := func(path string) bool {
		mode := stat(path)
		return mode.IsRegular() && mode.Perm()&0111 != 0
	}
	h := vmInstallHost{
		Systemd: stat("run/systemd/system").IsDir(),
		KVM:     stat("dev/kvm")&fs.ModeCharDevice != 0,
		APT:     executable("usr/bin/apt-get"),
		Python:  executable("usr/bin/python3"),
		Snapd:   executable("usr/bin/snap") && stat("run/snapd.socket")&fs.ModeSocket != 0,
	}
	if f, err := root.Open("etc/os-release"); err == nil {
		defer f.Close()
		data, err := io.ReadAll(io.LimitReader(f, 64<<10))
		if err == nil && len(data) < 64<<10 {
			for line := range strings.SplitSeq(string(data), "\n") {
				key, value, _ := strings.Cut(line, "=")
				switch key {
				case "ID":
					h.Distro = strings.Trim(value, `"'`)
				case "VERSION_ID":
					h.Release = strings.Trim(value, `"'`)
				}
			}
		}
	}

	// Ubuntu's lxd-installer puts placeholders in /sbin. Calling one,
	// even to ask its version, could trigger an installation on a GET.
	// The installer helper is a non-executable script on Ubuntu 24.04.
	stub := tool == "lxc" && stat("usr/share/lxd-installer/lxd-installer-service").Perm() != 0
	for _, dir := range []string{"usr/local/sbin", "usr/local/bin", "snap/bin", "usr/sbin", "usr/bin", "sbin", "bin"} {
		if stub && (dir == "usr/sbin" || dir == "sbin") {
			continue
		}
		if executable(dir + "/" + tool) {
			h.Tool = true
			break
		}
	}
	// A missing client is not permission to install over a server with
	// existing data or to start a second daemon under a different manager.
	switch tool {
	case "virsh":
		h.Existing = stat("etc/libvirt/qemu").IsDir() || stat("var/lib/libvirt").IsDir() ||
			executable("usr/sbin/libvirtd") || executable("usr/sbin/virtqemud")
	case "incus":
		h.Existing = stat("var/lib/incus").IsDir() || executable("usr/sbin/incusd")
	case "lxc":
		h.Existing = stat("var/lib/lxd").IsDir() || stat("var/snap/lxd").IsDir() || executable("usr/bin/lxd")
	case "multipass":
		h.Existing = stat("var/snap/multipass").IsDir() || executable("usr/bin/multipassd")
	}
	return h, readErr
}

const vmInstallPath = "PATH=/usr/sbin:/usr/bin:/sbin:/bin"

type vmProbeOutput struct{ data strings.Builder }

func (b *vmProbeOutput) Write(p []byte) (int, error) {
	if b.data.Len()+len(p) > 1<<20 {
		return 0, errors.New("the package manager returned too much output")
	}
	return b.data.Write(p)
}

// APT simulation and the local snap list are the only command probes.
// Neither refreshes repositories or contacts a provider.
func vmInstallProbe(ctx context.Context, name string, args ...string) (string, error) {
	cmd := hostexec.CommandOnHost(ctx, name, args...)
	cmd.Env = []string{vmInstallPath, "HOME=/root", "LC_ALL=C"}
	var out vmProbeOutput
	cmd.Stdout = &out
	_, err := hostexec.RunGroup(ctx, cmd, time.Second)
	return out.data.String(), err
}
