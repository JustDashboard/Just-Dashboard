package api

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

func (i vmInstaller) plan(ctx context.Context, provider string) (vmInstallPlan, error) {
	p, ok := vmInstallRecipe(provider)
	if !ok {
		return p, httpx.ErrNotFound
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	h, err := i.inspect(p.tool)
	if err != nil {
		p.Method, p.Reason = "manual", "The dashboard could not inspect the server’s filesystem. Check the installation on the host."
		return p, nil
	}
	p.KVM, p.ToolDetected = h.KVM, h.Tool
	switch {
	case p.Method == "manual":
		return p, nil
	case h.Tool:
		p.Reason = p.tool + " is already present. Check the local service and its configuration before reinstalling."
	case h.Existing:
		p.Reason = "This server already has service files or data for " + p.title + ". Check the existing installation before adding software."
	case !h.KVM:
		p.Reason = "This server has no /dev/kvm device. Enable hardware virtualization and KVM, or ask the host provider about nested virtualization."
	case h.Arch != "amd64" && h.Arch != "arm64":
		p.Reason = "Dashboard installation supports x86-64 and ARM64 hosts. Follow the provider’s instructions for this architecture."
	case !h.Root || !h.Systemd || h.BootID == "":
		p.Reason = "Installation needs a root dashboard with access to the host’s systemd and boot ID."
	case p.Method == "snap" && !h.Snapd:
		p.Reason = "The snap command or snapd socket is missing. Set up snapd on this server and check its service."
	case p.Method == "apt" && (!h.APT || (h.Distro != "debian" && h.Distro != "ubuntu")):
		p.Reason = "Dashboard installation uses APT on Debian or Ubuntu. Follow the provider’s instructions for this system."
	default:
		if err := i.prepare(ctx, h, &p); err != nil {
			return p, err
		}
	}
	if !p.CanInstall {
		p.Method = "manual"
	}
	return p, ctx.Err()
}

func (i vmInstaller) prepare(ctx context.Context, h vmInstallHost, p *vmInstallPlan) error {
	// A cold APT resolver may read hundreds of megabytes. A burst of
	// setup reads must not start one such process per open tab.
	select {
	case i.probes <- struct{}{}:
		defer func() { <-i.probes }()
	case <-ctx.Done():
		return ctx.Err()
	}
	if err := i.s.refuseWhileHubReboots(ctx); err != nil {
		return err
	}
	p.env = []string{vmInstallPath, "HOME=/root", "LC_ALL=C"}
	var resolution string
	switch p.Method {
	case "apt":
		if !p.aptPackages(h) {
			return nil
		}
		if !h.Python {
			p.Reason = vmAPTMissingBindings
			return nil
		}
		if i.packages.DpkgInterrupted() {
			p.Reason = "An earlier package transaction was interrupted. Finish it in Packages before reviewing this installation."
			return nil
		}
		name, _, env, err := i.packages.InstallCommand(p.Packages)
		if err != nil || name != "apt-get" {
			p.Reason = "APT could not prepare this installation. Check the host’s package manager and try again."
			return nil
		}
		var ok bool
		resolution, ok = i.prepareAPT(ctx, h, p, env)
		if !ok {
			return nil
		}
	case "snap":
		var err error
		resolution, err = i.probe(ctx, "/usr/bin/snap", "list", "--all")
		if err != nil {
			p.Reason = "snapd did not return the local snap list. Check snapd on this server before installing."
			return nil
		}
		for line := range strings.SplitSeq(resolution, "\n") {
			if fields := strings.Fields(line); len(fields) > 0 && fields[0] == p.Packages[0] {
				p.Reason = "This snap is already installed. Check its services and whether the snap is enabled."
				return nil
			}
		}
		// The Multipass snap starts multipassd at install time. Its Linux
		// QEMU backend immediately creates bridges and firewall rules.
		// snap install has no option to leave the service stopped.
		if p.Provider == "multipass" {
			p.Command = "/usr/bin/snap install multipass"
			p.Reason = "Multipass starts its own network bridges and configures firewall rules when installed. Review those changes, then run the command as root on the server."
			return nil
		}
		p.argv = []string{"/usr/bin/snap", "install", "lxd"}
		p.Reason = "Snap will install LXD from the Snap Store’s default channel and start its services."
	default:
		return nil
	}
	p.CanInstall = true
	if p.Command == "" {
		p.Command = strings.Join(p.argv, " ")
	}
	// Bind the exact reviewed recipe, host and package resolution together.
	// Neither raw host identifiers nor repository output belong in the API.
	data, err := json.Marshal([]any{p.VMSetup, h, p.argv, p.env, resolution})
	if err != nil {
		return err
	}
	p.Plan = fmt.Sprintf("%x", sha256.Sum256(data))
	return nil
}

func (p *vmInstallPlan) aptPackages(h vmInstallHost) bool {
	major, _, _ := strings.Cut(h.Release, ".")
	version, _ := strconv.Atoi(major)
	debian := h.Distro == "debian"
	switch p.Provider {
	case "libvirt":
		// Ubuntu's monolithic package enables a default bridge in postinst.
		// The split drivers can be installed without its network preset.
		// Debian 12 ships the inactive definition with the system daemon.
		switch {
		case debian && h.Release == "12":
			p.Packages = []string{"libvirt-daemon-system", "libvirt-daemon-driver-qemu", "dnsmasq-base"}
		case debian && version >= 13, !debian && (version >= 26 || h.Release == "25.10"):
			p.Packages = []string{"libvirt-daemon", "libvirt-daemon-driver-qemu", "libvirt-daemon-driver-storage", "libvirt-daemon-driver-network"}
		default:
			p.Reason = "This release needs a manual libvirt installation. Review the default network and bridge settings before the system package starts its services."
			return false
		}
		p.Packages = append(p.Packages, "libvirt-clients", "virtinst", "xorriso")
	case "incus":
		if (debian && version < 13) || (!debian && version < 24) {
			p.Reason = "Native Incus packages require Debian 13 or Ubuntu 24.04 or later. Review the provider’s other installation methods."
			return false
		}
		// On Ubuntu 24.04 the daemon only recommends both the bridge's
		// DHCP/DNS server and the guest agent. Split packages on Debian
		// 13 and newer Ubuntu still only recommend dnsmasq-base.
		p.Packages = []string{"incus", "incus-client", "dnsmasq-base", "incus-agent", "swtpm"}
		if !debian && version == 24 {
			// Later split packages pull in the VM file-sharing daemon.
			p.Packages = append(p.Packages, "virtiofsd")
		}
	default:
		return false
	}
	p.Packages = append(p.Packages, "qemu-utils")
	if h.Arch == "amd64" {
		p.Packages = append(p.Packages, "qemu-system-x86", "ovmf")
	} else {
		p.Packages = append(p.Packages, "qemu-system-arm", "qemu-efi-aarch64")
	}
	return true
}
