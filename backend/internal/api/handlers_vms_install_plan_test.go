package api

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
)

type vmTestPackages struct {
	interrupted bool
	manager     string
}

func (p vmTestPackages) DpkgInterrupted() bool { return p.interrupted }

func (p vmTestPackages) InstallCommand(pkgs []string) (string, []string, []string, error) {
	return p.manager, append([]string{"install", "-y", "-o", "DPkg::Lock::Timeout=600"}, pkgs...),
		[]string{"DEBIAN_FRONTEND=noninteractive", "NEEDRESTART_MODE=a"}, nil
}

func vmTestHost() vmInstallHost {
	return vmInstallHost{
		BootID: "first-boot", Arch: "amd64", Distro: "debian", Release: "13",
		Systemd: true, Root: true, KVM: true, APT: true, Python: true, Snapd: true,
	}
}

const vmAptOutput = `[{"architecture":"amd64","automatic":false,"name":"qemu-utils","sha256":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","version":"1:9.2-1+deb13u1"}]`

func vmTestInstaller(s *Server, h vmInstallHost) vmInstaller {
	return vmInstaller{
		s: s, packages: vmTestPackages{manager: "apt-get"}, probes: make(chan struct{}, 1),
		inspect: func(string) (vmInstallHost, error) { return h, nil },
		probe: func(_ context.Context, name string, args ...string) (string, error) {
			switch {
			case name == "/usr/bin/python3" && len(args) > 5 && slices.Equal(args[:5], []string{"-I", "-B", "-c", vmAPTHelper, "--simulate"}):
				return strings.ReplaceAll(vmAptOutput, "amd64", h.Arch), nil
			case name == "/usr/bin/snap" && slices.Equal(args, []string{"list", "--all"}):
				return "Name  Version  Rev  Tracking  Publisher  Notes\ncore22  22  1  latest/stable  canonical  base\n", nil
			default:
				panic("unexpected setup command")
			}
		},
		run: func(context.Context, jobs.Emitter, vmInstallPlan) error { panic("unexpected installation") },
	}
}

func TestVMSetupRecipes(t *testing.T) {
	i := vmTestInstaller(&Server{}, vmTestHost())
	for _, tc := range []struct {
		id, tool, method, docs, step string
	}{
		{"libvirt", "virsh", "apt", "ubuntu.com", "qemu:///system"},
		{"incus", "incus", "apt", "linuxcontainers.org", "incus admin init"},
		{"lxd", "lxc", "snap", "canonical.com", "lxd init"},
		{"multipass", "multipass", "manual", "canonical.com", "multipass list"},
		{"proxmox", "qm", "manual", "www.proxmox.com", "qm list"},
		{"virtualbox", "VBoxManage", "manual", "docs.oracle.com", "vboxdrv"},
		{"xen", "xl", "manual", "handbook.xenproject.org", "xl list"},
		{"vmware", "vmrun", "manual", "www.vmware.com", "vmrun"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			p, err := i.plan(t.Context(), tc.id)
			if err != nil || p.Provider != tc.id || p.Method != tc.method || p.tool != tc.tool || p.Reason == "" ||
				!p.KVM || p.Packages == nil || len(p.Requirements) == 0 || !strings.Contains(strings.Join(p.NextSteps, " "), tc.step) {
				t.Fatalf("setup = %+v, %v", p, err)
			}
			u, err := url.Parse(p.DocsURL)
			if err != nil || u.Scheme != "https" || u.Host != tc.docs || u.User != nil {
				t.Fatalf("documentation = %q", p.DocsURL)
			}
			if tc.method == "manual" {
				wantCommand := ""
				if tc.id == "multipass" {
					wantCommand = "/usr/bin/snap install multipass"
					if !strings.Contains(p.Reason, "firewall") {
						t.Errorf("missing network impact: %s", p.Reason)
					}
				}
				if p.CanInstall || p.Command != wantCommand || p.Plan != "" || len(p.argv) != 0 {
					t.Fatalf("manual plan can run: %+v", p)
				}
				return
			}
			if !p.CanInstall || len(p.Plan) != 64 || !strings.Contains(strings.Join(p.Requirements, " "), "/dev/kvm") {
				t.Fatalf("incomplete offer: %+v", p)
			}
			same, err := i.reviewed(t.Context(), tc.id, p.Plan)
			if err != nil || same.Plan != p.Plan {
				t.Fatalf("unchanged review = %q, %v", same.Plan, err)
			}
			if tc.method == "snap" {
				if !slices.Equal(p.argv, []string{"/usr/bin/snap", "install", tc.id}) || !slices.Equal(p.Packages, []string{tc.id}) ||
					p.Command != strings.Join(p.argv, " ") || len(p.Additions) != 0 {
					t.Fatalf("snap offer = %+v", p)
				}
				return
			}
			digest := fmt.Sprintf("--apply=%x", sha256.Sum256([]byte(vmAptOutput)))
			if !slices.Equal(p.argv, vmAPTCommand(digest, p.Packages)) || !slices.Contains(p.env, "NEEDRESTART_MODE=l") ||
				!slices.Equal(p.Additions, []VMInstallAddition{{Name: "qemu-utils", Architecture: "amd64", Version: "1:9.2-1+deb13u1"}}) {
				t.Fatalf("APT offer = %+v", p)
			}
			manual := []string{"/usr/bin/apt-get", "--no-remove", "--no-upgrade", "--no-install-recommends", "install"}
			if !slices.Equal(strings.Fields(p.Command), append(manual, p.Packages...)) {
				t.Errorf("unexpected manual command %q", p.Command)
			}
			if !slices.Contains(p.Packages, "qemu-system-x86") || !slices.Contains(p.Packages, "ovmf") {
				t.Errorf("missing x86 support in %v", p.Packages)
			}
		})
	}
	i.inspect = func(string) (vmInstallHost, error) { panic("unknown provider touched the host") }
	for _, provider := range []string{"", "Libvirt", "../incus", "aws", "docker", "snap install x", "--help"} {
		if _, err := i.plan(t.Context(), provider); !errors.Is(err, httpx.ErrNotFound) {
			t.Errorf("%q = %v", provider, err)
		}
	}
}

func TestVMSetupHostFiles(t *testing.T) {
	root := fstest.MapFS{
		"usr/bin/apt-get":    {Mode: 0755},
		"usr/bin/python3":    {Mode: 0755},
		"usr/bin/snap":       {Mode: 0755},
		"run/snapd.socket":   {Mode: fs.ModeSocket},
		"run/systemd/system": {Mode: fs.ModeDir},
		"dev/kvm":            {Mode: fs.ModeDevice | fs.ModeCharDevice},
		"sbin/lxc":           {Mode: 0755},
		"usr/share/lxd-installer/lxd-installer-service": {Mode: 0644},
	}
	h, err := vmHostFiles(root, "lxc")
	if err != nil {
		t.Fatal(err)
	}
	if !h.KVM || !h.APT || !h.Python || !h.Snapd || !h.Systemd || h.Tool || h.Existing {
		t.Fatalf("Ubuntu installer stub = %+v", h)
	}
	root["snap/bin/lxc"] = &fstest.MapFile{Mode: 0755}
	root["var/snap/lxd/common/lxd/unix.socket"] = &fstest.MapFile{Mode: fs.ModeSocket}
	root["run/snapd.socket"] = &fstest.MapFile{Mode: 0644}
	root["dev/kvm"] = &fstest.MapFile{Mode: 0644}
	h, err = vmHostFiles(root, "lxc")
	if err != nil {
		t.Fatal(err)
	}
	if !h.Tool || !h.Existing || h.Snapd || h.KVM {
		t.Fatalf("installed LXD with fake device and socket = %+v", h)
	}
	for tool, path := range map[string]string{
		"virsh":     "var/lib/libvirt/images/guest.qcow2",
		"incus":     "var/lib/incus/database/local.db",
		"lxc":       "var/snap/lxd/common/database/local.db",
		"multipass": "var/snap/multipass/common/data/guest.img",
	} {
		h, err := vmHostFiles(fstest.MapFS{path: {}}, tool)
		if err != nil || h.Tool || !h.Existing {
			t.Errorf("data left behind without %s = %+v, %v", tool, h, err)
		}
	}
}

func TestVMSetupHostRestrictions(t *testing.T) {
	for _, tc := range []struct {
		provider, why string
		change        func(*vmInstallHost)
	}{
		{"libvirt", "already present", func(h *vmInstallHost) { h.Tool = true }},
		{"incus", "existing installation", func(h *vmInstallHost) { h.Existing = true }},
		{"libvirt", "/dev/kvm", func(h *vmInstallHost) { h.KVM = false }},
		{"multipass", "/dev/kvm", func(h *vmInstallHost) { h.KVM = false }},
		{"incus", "architecture", func(h *vmInstallHost) { h.Arch = "s390x" }},
		{"lxd", "snapd", func(h *vmInstallHost) { h.Snapd = false }},
		{"multipass", "snapd", func(h *vmInstallHost) { h.Snapd = false }},
		{"multipass", "systemd", func(h *vmInstallHost) { h.Systemd = false }},
		{"incus", "root", func(h *vmInstallHost) { h.Root = false }},
		{"lxd", "boot ID", func(h *vmInstallHost) { h.BootID = "" }},
		{"incus", "APT", func(h *vmInstallHost) { h.Distro = "fedora" }},
		{"libvirt", "APT", func(h *vmInstallHost) { h.Distro = "" }},
		{"incus", "Debian 13", func(h *vmInstallHost) { h.Release = "" }},
		{"incus", "APT", func(h *vmInstallHost) { h.APT = false }},
		{"incus", "python3-apt", func(h *vmInstallHost) { h.Python = false }},
		{"incus", "Debian 13", func(h *vmInstallHost) { h.Release = "12" }},
		{"libvirt", "bridge", func(h *vmInstallHost) { h.Distro, h.Release = "ubuntu", "24.04" }},
	} {
		t.Run(tc.provider+"-"+tc.why, func(t *testing.T) {
			h := vmTestHost()
			tc.change(&h)
			i := vmTestInstaller(&Server{}, h)
			i.probe = func(context.Context, string, ...string) (string, error) { panic("probe on unsupported host") }
			p, err := i.plan(t.Context(), tc.provider)
			if err != nil || p.CanInstall || p.Plan != "" || p.Command != "" || !strings.Contains(p.Reason, tc.why) {
				t.Fatalf("setup = %+v, %v", p, err)
			}
		})
	}
}

func TestVMSetupAPTSimulationAndSnapReadiness(t *testing.T) {
	for _, tc := range []struct {
		name, provider, output string
		fail                   bool
	}{
		{"read failed", "libvirt", vmAptOutput, true},
		{"no candidate", "incus", "[]", false},
		{"bindings unavailable", "incus", "bindings", true},
		{"changes to installed packages", "libvirt", "changes", true},
		{"pending configuration", "incus", "interrupted", true},
		{"network autostart", "libvirt", strings.ReplaceAll(vmAptOutput, "qemu-utils", "libvirt-daemon-config-network"), false},
		{"foreign architecture", "libvirt", strings.ReplaceAll(vmAptOutput, "amd64", "i386"), false},
		{"missing archive hash", "libvirt", strings.ReplaceAll(vmAptOutput, "sha256", "absent"), false},
		{"missing package mark", "libvirt", strings.ReplaceAll(vmAptOutput, "automatic", "absent"), false},
		{"invalid archive hash", "incus", strings.ReplaceAll(vmAptOutput, "abcdef", "abcxyz"), false},
		{"invalid version", "incus", strings.ReplaceAll(vmAptOutput, "9.2", "9.2;echo"), false},
		{"invalid name", "libvirt", strings.ReplaceAll(vmAptOutput, "qemu-utils", "--help"), false},
		{"duplicate", "incus", strings.TrimSuffix(vmAptOutput, "]") + "," + vmAptOutput[1:], false},
		{"bad output", "libvirt", "Inst broken\n", false},
		{"disabled snap", "lxd", "lxd   5.21  1   latest/stable  canonical  disabled\n", false},
		{"snapd down", "multipass", "no snaps", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			i := vmTestInstaller(&Server{}, vmTestHost())
			i.probe = func(context.Context, string, ...string) (string, error) {
				if tc.fail {
					return tc.output, errors.New("private diagnostic")
				}
				return tc.output, nil
			}
			p, err := i.plan(t.Context(), tc.provider)
			if err != nil || p.CanInstall || p.Plan != "" || p.Command != "" || strings.Contains(p.Reason, "private diagnostic") {
				t.Errorf("unsafe offer: %+v, %v", p, err)
			}
		})
	}
	for _, packages := range []vmTestPackages{{manager: "dnf"}, {manager: "apt-get", interrupted: true}} {
		i := vmTestInstaller(&Server{}, vmTestHost())
		i.packages = packages
		p, err := i.plan(t.Context(), "incus")
		if err != nil || p.CanInstall || p.Plan != "" {
			t.Fatalf("unexpected package state: %+v, %v", p, err)
		}
	}
}

func TestVMSetupPinsHostAndResolution(t *testing.T) {
	h := vmTestHost()
	i := vmTestInstaller(&Server{}, h)
	initial, err := i.plan(t.Context(), "libvirt")
	if err != nil || !initial.CanInstall {
		t.Fatal(initial, err)
	}
	h.Arch = "arm64"
	arm, err := vmTestInstaller(&Server{}, h).plan(t.Context(), "libvirt")
	if err != nil || arm.Plan == initial.Plan || !slices.Contains(arm.Packages, "qemu-system-arm") || !slices.Contains(arm.Packages, "qemu-efi-aarch64") {
		t.Fatal(arm, err)
	}
	h = vmTestHost()
	h.BootID = "second-boot"
	if _, err := vmTestInstaller(&Server{}, h).reviewed(t.Context(), "libvirt", initial.Plan); err == nil {
		t.Fatal("review survived a host reboot")
	}
	for before, after := range map[string]string{"9.2": "9.3", "abcdef": "bcdef0", "false": "true", "amd64": "all"} {
		i.probe = func(context.Context, string, ...string) (string, error) {
			return strings.ReplaceAll(vmAptOutput, before, after), nil
		}
		if _, err := i.reviewed(t.Context(), "libvirt", initial.Plan); err == nil {
			t.Fatalf("review survived %s changing to %s", before, after)
		}
	}
}

type vmUnreadableClient struct{ fs.FS }

func (u vmUnreadableClient) Stat(name string) (fs.FileInfo, error) {
	if name == "usr/bin/virsh" {
		return nil, fs.ErrPermission
	}
	return fs.Stat(u.FS, name)
}

func TestVMSetupUnreadableHost(t *testing.T) {
	i := vmTestInstaller(&Server{}, vmTestHost())
	i.inspect = func(tool string) (vmInstallHost, error) {
		return vmHostFiles(vmUnreadableClient{fstest.MapFS{}}, tool)
	}
	i.probe = func(context.Context, string, ...string) (string, error) { panic("probe on unreadable host") }
	p, err := i.plan(t.Context(), "libvirt")
	if err != nil || p.CanInstall || p.Plan != "" || !strings.Contains(p.Reason, "filesystem") {
		t.Fatalf("unreadable host = %+v, %v", p, err)
	}
}

func TestVMSetupLibvirtPackages(t *testing.T) {
	for _, tc := range []struct {
		distro, release string
		split           bool
	}{
		{"debian", "12", false},
		{"debian", "13", true},
		{"ubuntu", "25.10", true},
		{"ubuntu", "26.04", true},
	} {
		t.Run(tc.distro+tc.release, func(t *testing.T) {
			h := vmTestHost()
			h.Distro, h.Release = tc.distro, tc.release
			i := vmTestInstaller(&Server{}, h)
			var simulated []string
			i.probe = func(_ context.Context, name string, args ...string) (string, error) {
				simulated = append([]string{name}, args...)
				if !tc.split {
					return strings.ReplaceAll(vmAptOutput, "qemu-utils", "libvirt-daemon-config-network"), nil
				}
				return vmAptOutput, nil
			}
			p, err := i.plan(t.Context(), "libvirt")
			if err != nil || !p.CanInstall || !slices.Equal(simulated, vmAPTCommand("--simulate", p.Packages)) {
				t.Fatalf("simulated %v, offered %+v, %v", simulated, p, err)
			}
			for _, pkg := range []string{"libvirt-clients", "libvirt-daemon-driver-qemu", "virtinst", "xorriso"} {
				if !slices.Contains(p.Packages, pkg) {
					t.Errorf("%s missing from %v", pkg, p.Packages)
				}
			}
			if slices.Contains(p.Packages, "libvirt-daemon-system") == tc.split ||
				slices.Contains(p.Packages, "libvirt-daemon-driver-network") != tc.split {
				t.Fatalf("wrong network driver selection in %v", p.Packages)
			}
		})
	}
}

func TestVMSetupIncusMinimalPackages(t *testing.T) {
	for _, tc := range []struct {
		distro, release string
		split           bool
	}{
		{"ubuntu", "24.04", false},
		{"ubuntu", "25.10", true},
		{"ubuntu", "26.04", true},
		{"debian", "13", true},
	} {
		for _, arch := range []string{"amd64", "arm64"} {
			t.Run(tc.distro+tc.release+"/"+arch, func(t *testing.T) {
				h := vmTestHost()
				h.Distro, h.Release, h.Arch = tc.distro, tc.release, arch
				i := vmTestInstaller(&Server{}, h)
				p, err := i.plan(t.Context(), "incus")
				if err != nil || !p.CanInstall {
					t.Fatalf("no Incus offer: %s, %v", p.Reason, err)
				}
				// Nothing on a minimal installation can supply a recommendation
				// that the recipe did not request.
				want := []string{"incus", "incus-client", "dnsmasq-base", "incus-agent", "swtpm"}
				if !tc.split {
					want = append(want, "virtiofsd")
				}
				want = append(want, "qemu-utils")
				if arch == "arm64" {
					want = append(want, "qemu-system-arm", "qemu-efi-aarch64")
				} else {
					want = append(want, "qemu-system-x86", "ovmf")
				}
				if !slices.Equal(p.Packages, want) || !slices.Equal(p.argv[6:], want) {
					t.Errorf("requested %v, want %v", p.Packages, want)
				}
			})
		}
	}
}
