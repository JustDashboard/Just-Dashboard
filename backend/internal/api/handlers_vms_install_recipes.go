package api

// Each call owns a fresh recipe. No host observation or request can add a
// provider, executable, repository, download location or post-install action.
func vmInstallRecipe(provider string) (vmInstallPlan, bool) {
	p := vmInstallPlan{VMSetup: VMSetup{Provider: provider, Method: "manual", Packages: []string{}}}
	switch provider {
	case "libvirt":
		p.title, p.tool, p.Method = "Libvirt / KVM", "virsh", "apt"
		p.DocsURL = "https://ubuntu.com/server/docs/how-to/virtualisation/libvirt/"
		p.Requirements = []string{
			"QEMU needs access to /dev/kvm for hardware acceleration. A virtual server needs nested virtualization.",
			"The dashboard uses the system connection (qemu:///system). Cloning needs virt-clone. Installing from a Linux ISO needs virt-install. The serial installer uses xorriso. The graphical display needs python3-libvirt and a VNC graphics device.",
		}
		p.NextSteps = []string{
			"Check the system libvirt service or socket with virsh --connect qemu:///system list --all.",
			"For ISO installs, prepare an active directory pool named default at /var/lib/libvirt/images.",
			"Review the guest network and check for bridge or subnet conflicts. ISO installs start offline without an active default NAT network.",
		}
	case "incus":
		p.title, p.tool, p.Method = "Incus", "incus", "apt"
		p.DocsURL = "https://linuxcontainers.org/incus/docs/main/installing/"
		p.Requirements = []string{
			"Virtual machines need /dev/kvm, QEMU and UEFI firmware. A container-only installation is insufficient.",
			"A managed bridge uses dnsmasq-base. Guest shells need incus-agent on the host and an image that starts the agent inside the VM.",
			"The local Incus service must expose its Unix socket. Access to that socket gives control of this server.",
		}
		p.NextSteps = []string{
			"On a new server, run incus admin init interactively. Choose empty storage and review the proposed bridge and subnet before accepting them.",
			"Keep remote access off for local use. Verify the service with incus list local:.",
		}
	case "lxd":
		p.title, p.tool, p.Method = "LXD", "lxc", "snap"
		p.Packages = []string{"lxd"}
		p.DocsURL = "https://canonical.com/lxd/docs/latest/installing/"
		p.Requirements = []string{
			"Virtual machines need /dev/kvm. The snap requires a working snapd service and access to the Snap Store.",
			"The dashboard uses the local LXD Unix socket. Only trusted administrators should have access to it.",
		}
		p.NextSteps = []string{
			"On a new server, run lxd init interactively. Choose empty storage and check the proposed bridge and subnet for conflicts.",
			"Keep remote access off for local use. Verify the service with lxc list local:.",
		}
	case "multipass":
		p.title, p.tool, p.Method = "Multipass", "multipass", "snap"
		p.Packages = []string{"multipass"}
		p.DocsURL = "https://canonical.com/multipass/docs/latest/how-to-guides/install-multipass/"
		p.Requirements = []string{
			"Linux hosts need /dev/kvm for the QEMU driver, a working snapd service and access to the Snap Store.",
			"Multipass manages a private network for its guests. Review any firewall or subnet conflicts before use.",
		}
		p.NextSteps = []string{
			"Check that the local Multipass service is running with snap services multipass.",
			"Verify access with multipass list. The first launch needs space and network access to download an image.",
		}
	case "proxmox":
		p.title, p.tool = "Proxmox VE", "qm"
		p.DocsURL = "https://www.proxmox.com/en/products/proxmox-virtual-environment/get-started"
		p.Reason = "Proxmox VE is a host platform. Its installer can replace the operating system and erase selected disks."
		p.Requirements = []string{
			"Use a dedicated 64-bit x86 host with hardware virtualization for KVM, verified backups and console access.",
			"Plan management networking and storage before installation. The dashboard needs a local Proxmox VE node.",
		}
		p.NextSteps = []string{
			"On a new host, follow the Proxmox VE installation guide and verify the target disks before proceeding.",
			"Check the node’s bridge and storage, then verify qm list and pvesh on that node.",
		}
	case "virtualbox":
		p.title, p.tool = "VirtualBox", "VBoxManage"
		p.DocsURL = "https://docs.oracle.com/en/virtualization/virtualbox/7.2/user/installation.html"
		p.Reason = "VirtualBox needs kernel modules built for the running kernel. Secure Boot may require you to sign them."
		p.Requirements = []string{
			"Use a supported Linux host with matching kernel headers and build tools.",
			"Check hardware virtualization and conflicts with other active hypervisors before loading vboxdrv.",
			"The dashboard needs systemd-run and the host systemd socket to keep VirtualBox running through dashboard updates.",
		}
		p.NextSteps = []string{
			"Follow Oracle’s Linux host instructions. Install the matching package and verify that vboxdrv loads.",
			"Run VBoxManage list vms as root. This dashboard sees only machines registered to that account.",
		}
	case "xen":
		p.title, p.tool = "Xen", "xl"
		p.DocsURL = "https://handbook.xenproject.org/users/getting-started.html"
		p.Reason = "Xen boots before Linux. Installing it requires a bootloader review and a planned restart."
		p.Requirements = []string{
			"Use a supported host with a Linux control domain (dom0), console access, backups and a recovery boot entry.",
			"Reserve memory for dom0 and plan storage and guest networking.",
		}
		p.NextSteps = []string{
			"Follow the distribution’s Xen installation guide for the hypervisor and xl toolstack. Review the boot entry before restarting.",
			"Boot into Xen, then check xl info and xl list in dom0. Only active guest domains appear here.",
		}
	case "vmware":
		p.title, p.tool = "VMware Workstation", "vmrun"
		p.DocsURL = "https://www.vmware.com/products/desktop-hypervisor/workstation-and-fusion"
		p.Reason = "VMware Workstation needs the vendor installer, acceptance of its terms and Linux kernel modules."
		p.Requirements = []string{
			"Use a supported Linux host with matching kernel headers and build tools. Secure Boot may require signed modules.",
			"The dashboard uses vmrun with the root account’s inventory. VM files need trusted ownership and a unique BIOS UUID for management.",
			"The dashboard needs systemd-run and the host systemd socket to keep Workstation running through dashboard updates.",
		}
		p.NextSteps = []string{
			"Obtain Workstation Pro for Linux from Broadcom, verify the installer and review the license before installing.",
			"Check that vmmon and vmnet load, then run vmrun -T ws list as root to verify access.",
		}
	default:
		return vmInstallPlan{}, false
	}
	return p, true
}
