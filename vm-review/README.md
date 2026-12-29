# Virtual machines in Just Dashboard

[Live guest walkthrough](./virtual-machines.mp4) · [Simulated cloud workflow](./cloud-example.mp4) · [Provider installation](./install-provider.mp4) · [Reconnect after a snapshot](./reconnect.mp4) · [Provider setup and capabilities](../docs/guides/vms.md)

## Live guest walkthrough

The first video uses an isolated dashboard and real Libvirt guests on QEMU with software emulation.
The video combines short screen recordings, trimmed and sped up to show the sequence. The names,
accounts and networks belong to disposable test machines.

| Time | In the dashboard |
| --- | --- |
| 0:00 | Search the fleet and open Libvirt on this server. |
| 0:10 | Review a stopped source and clone it as `staging`. |
| 0:29 | Take a snapshot and start the new guest. |
| 0:44 | Use the serial console to set the guest hostname and inspect Linux, memory and uptime. |
| 0:57 | Choose a verified Debian ISO, a new disk and a graphical console. |
| 1:06 | Submit the creation job and check its result. |
| 1:11 | Open the guest display and select Graphical install with the keyboard. |
| 1:26 | Reach the Debian installer and leave the guest running. |
| 1:33 | Inspect Incus requirements and the AWS account form. |

## Screenshots

| Task | Full-resolution captures |
| --- | --- |
| Find a machine | [Fleet](./fleet.png) · [Providers](./providers.png) · [Libvirt](./desktop/libvirt.png) · [Guest](./guest.png) |
| Create and manage | [Review a clone](./clone.png) · [Snapshots](./snapshots.png) · [Review a fresh install](./install-review.png) |
| Work inside a guest | [Serial console](./console.png) · [SSH as an unprivileged user](./ssh.png) |
| Boot from an ISO | [Graphical boot menu](./display.png) · [Debian language selection](./debian-installer.png) |
| Connect a provider | [Incus prerequisites](./desktop/incus.png) · [AWS account setup](./desktop/aws.png) |
| Use a phone | [Fleet](./phone-fleet.png) · [Machine details](./phone-guest.png) |

Counts change as guests are created. The SSH capture uses a separate isolated network with a guest
agent, a private guest address and a pinned host key. The cloud form shows the state before saving
a credential. No cloud accounts were connected, billable resources provisioned or host virtualization
packages installed. The installer demonstration ends at language selection.

## Simulated cloud workflow

[Watch the cloud example](./cloud-example.mp4) · [Desktop inventory](./offline/connected.png) · [Phone inventory](./offline/phone.png)

The cloud video runs the dashboard, including sign-in, encrypted connection storage, the job
runner and the Hetzner adapter, in an offline test environment. A test transport supplies simulated
provider responses and checks the outgoing create request. The account, credentials, machines,
addresses and timestamps are examples. This exercise cannot establish vendor permissions, availability
or charges.

| Time | What to look for |
| --- | --- |
| 0:00 | Connect with a test project token and load the inventory. |
| 0:07 | [Choose the location, server type, image, SSH key and networking.](./offline/choices.png) |
| 0:19 | [Review the name, selections and billing warning.](./offline/review.png) |
| 0:24 | [Check the creation job and the updated inventory.](./offline/created.png) |
| 0:29 | [Inspect resources and distinguish public and private interfaces.](./offline/instance.png) |
| 0:35 | Request a snapshot and check its name on the guest. |
| 0:41 | [Review what disconnecting the account leaves behind.](./offline/disconnect.png) |

Additional API checks used a second administrator. Their account could see neither the machines
nor the job. After reconnecting as the owner, old links and confirmations were refused while the
simulated project retained the instance and snapshot.

## Cloud creation reviews

These examples show **simulated accounts**. The locations, sizes, example prices, public keys and
other identifiers come from test data. Always check current availability and pricing with your provider.

The checks used successful catalogues and creation requests from the Go driver tests. The frontend
reconstructed all 19 requests and rejected stale account selections. A separate browser pass opened
one example per provider at each size. It chose the published options, entered the name, verified
the billing notice and checked that the form sent one matching request after confirmation. Each
opened the resulting test job. No requests went to a live cloud.

The phone captures show the bottom of the review, where the cost notice and confirmation appear.
On all ten forms the last line of the notice remained reachable at 390 × 844, at 320 × 700 with
double-size text, and in landscape at 844 × 390.

| Provider | Desktop at 1440 × 900 | Phone at 390 × 844 |
| --- | --- | --- |
| AWS EC2 | [Review](./creation/aws-desktop.png) | [Review](./creation/aws-phone.png) |
| Microsoft Azure | [Review](./creation/azure-desktop.png) | [Review](./creation/azure-phone.png) |
| Google Compute Engine | [Review](./creation/gce-desktop.png) | [Review](./creation/gce-phone.png) |
| Oracle Cloud Infrastructure | [Review](./creation/oci-desktop.png) | [Review](./creation/oci-phone.png) |
| DigitalOcean | [Review](./creation/digitalocean-desktop.png) | [Review](./creation/digitalocean-phone.png) |
| Hetzner Cloud | [Review](./creation/hetzner-desktop.png) | [Review](./creation/hetzner-phone.png) |
| Linode | [Review](./creation/linode-desktop.png) | [Review](./creation/linode-phone.png) |
| Scaleway | [Review](./creation/scaleway-desktop.png) | [Review](./creation/scaleway-phone.png) |
| UpCloud | [Review](./creation/upcloud-desktop.png) | [Review](./creation/upcloud-phone.png) |
| Vultr | [Review](./creation/vultr-desktop.png) | [Review](./creation/vultr-phone.png) |

## Installing a provider on disposable Debian 13

[Watch the installation](./install-provider.mp4) · [Setup](./installer/setup.png) · [Review](./installer/review.png) · [Progress](./installer/progress.png) · [Job result](./installer/result.png) · [Service ready](./installer/ready.png) · [First VM](./installer/first-guest.png)

The installation video uses a clean test container with **simulated KVM and systemd eligibility**. The
physical host has no KVM device. The production build withheld installation on that host, as shown
in the provider gallery. In the test environment, APT used a local cache of verified Debian packages.
The package resolution, approval, installation and audit are real. The test uses the child-process
job path and leaves the host untouched. Container policy prevented automatic service startup.

| Time | What to look for |
| --- | --- |
| 0:00 | Review all 176 packages with their versions and architectures. |
| 0:07 | Submit the plan and watch the job verify the transaction under APT’s lock. |
| 0:14 | Follow the live package output. |
| 0:20 | Check the completed job. The service still needs to be started. |
| 0:25 | After starting Libvirt in the container, check the empty inventory. |
| 0:30 | With a directory pool and trusted ISO in place, open the two installer choices. |

A comparison with the package database confirmed all 176 additions and versions. An independent
Incus installation through the API added the 98 approved packages. Neither transaction removed or
changed any of the 105 packages on its original system. Both refused stale approvals and extra input.
A separate check verified that an ISO with the wrong owner stayed unavailable until the owner
and permissions met the documented requirements.

## Installed managers without VM support

| Real server | Provider setup | Phone |
| --- | --- | --- |
| Incus 6.0.4 | [Desktop](./no-qemu/incus.png) | [Phone](./no-qemu/phone-incus.png) |
| LXD 5.0.2 | [Desktop](./no-qemu/lxd.png) | [Phone](./no-qemu/phone-lxd.png) |

These captures use two isolated servers running the actual daemons. Neither can access KVM.
Each daemon reported support for containers only and refused a native VM request. Each served
one stopped container with a snapshot. Both dashboards show zero virtual machines, keep the
inventory readable and explain why **New VM** is unavailable.

Separate tests used these packaged clients with a simulated local daemon that reported QEMU
support. They checked the launch payload and 17 management requests per client, including
the target project, guest, resource settings, power modes and snapshot IDs. They did not boot
Incus or LXD guests.

## Reconnect after a live snapshot

[Watch the serial connection recover](./reconnect.mp4) on a running Libvirt guest. The recording
is trimmed and sped up. Only the host-side serial client was interrupted. The VM stayed running.

| Time | What to check |
| --- | --- |
| 0:00 | [Write a file in the guest and read it back](./resume/connected.png) alongside its name and uptime. |
| 0:07 | [Create the online snapshot](./resume/snapshot.png) with the serial session still open. |
| 0:15 | Return to the same terminal and see its history. |
| 0:18 | [The connection closes](./resume/lost.png) when the test terminates the serial client inside the disposable server. |
| 0:22 | Select **Reconnect** to start a new connection. |
| 0:26 | [Read the original file again](./resume/reconnected.png) and check that uptime increased. |

Libvirt reported a running snapshot. The API returned a new action token and the same console
identity. QEMU kept the same process ID throughout. The audit recorded two console opens, two
closes and one snapshot. After **Disconnect**, no serial client remained.

## VirtualBox command checks

A separate test used the packaged VirtualBox CLI as an unprivileged account in a network-isolated
container with no kernel driver. The test invoked the dashboard provider through a test runner
that called the real CLI directly. It did not exercise systemd, boot a VM or install host modules.

Across 84 calls the test inspected a stopped source and its virtual disk and network, cloned it
with a new MAC address, created a snapshot, rejected a stale deletion request, resized the clone,
restored the original CPU and memory, then removed the snapshot and clone. The original VM
was the only one left, with the same configuration. In a separate user-level systemd check,
VBoxSVC stayed in a dedicated scope after the CLI exited.

## Every provider

The production build opened every provider from the directory at desktop and phone widths.
The captures show the available controls and setup requirements on this host. The last row
opens the separate list of hypervisor processes.

| Provider | Inventory | 1440 × 900 | 390 × 844 |
| --- | --- | --- | --- |
| Libvirt / KVM | Local | [Desktop](./desktop/libvirt.png) | [Phone](./phone/libvirt.png) |
| Proxmox VE | Local | [Desktop](./desktop/proxmox.png) | [Phone](./phone/proxmox.png) |
| VirtualBox | Local | [Desktop](./desktop/virtualbox.png) | [Phone](./phone/virtualbox.png) |
| Incus | Local | [Desktop](./desktop/incus.png) | [Phone](./phone/incus.png) |
| LXD | Local | [Desktop](./desktop/lxd.png) | [Phone](./phone/lxd.png) |
| Multipass | Local | [Desktop](./desktop/multipass.png) | [Phone](./phone/multipass.png) |
| Xen | Local | [Desktop](./desktop/xen.png) | [Phone](./phone/xen.png) |
| VMware Workstation | Local | [Desktop](./desktop/vmware.png) | [Phone](./phone/vmware.png) |
| AWS EC2 | Cloud | [Desktop](./desktop/aws.png) | [Phone](./phone/aws.png) |
| Microsoft Azure Virtual Machines | Cloud | [Desktop](./desktop/azure.png) | [Phone](./phone/azure.png) |
| Google Compute Engine | Cloud | [Desktop](./desktop/gce.png) | [Phone](./phone/gce.png) |
| Oracle Cloud Infrastructure | Cloud | [Desktop](./desktop/oci.png) | [Phone](./phone/oci.png) |
| DigitalOcean Droplets | Cloud | [Desktop](./desktop/digitalocean.png) | [Phone](./phone/digitalocean.png) |
| Hetzner Cloud | Cloud | [Desktop](./desktop/hetzner.png) | [Phone](./phone/hetzner.png) |
| Linode (Akamai) | Cloud | [Desktop](./desktop/linode.png) | [Phone](./phone/linode.png) |
| Scaleway Instances | Cloud | [Desktop](./desktop/scaleway.png) | [Phone](./phone/scaleway.png) |
| UpCloud | Cloud | [Desktop](./desktop/upcloud.png) | [Phone](./phone/upcloud.png) |
| Vultr | Cloud | [Desktop](./desktop/vultr.png) | [Phone](./phone/vultr.png) |
| Hypervisor processes | Process observation | [Desktop](./desktop/standalone.png) | [Phone](./phone/standalone.png) |
