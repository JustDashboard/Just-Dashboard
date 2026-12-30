# Virtual machines

In **Dashboard settings → Features**, enable **Virtual machines**. Open **Virtual machines → Providers**
and pick a manager. You can use several at the same time. Enabling the page or choosing **Full** leaves
the host's virtualization software alone.

**Machines** brings together the local guests this server can see and the cloud instances you have
connected. An empty list from one provider tells you nothing about the others. Check **Unavailable**
before relying on a count. Search for a name, ID or address and open the machine to inspect its
resources. Use the provider page to refresh just that manager.

## Who can do what

| Dashboard access | Local machines |
| --- | --- |
| Read-only | View inventory, machine details and provider requirements |
| Limited | Also start, shut down, restart, pause and resume |
| Administrator | Also install, create, change resources or autostart, work with snapshots, remove machines and open consoles |

Changes and consoles require a signed-in session. Only a locally signed-in administrator can connect
a cloud account or use its machines. A hub sign-in, an API key or an assistant request cannot use a
saved cloud connection. Hiding a page is a workspace preference. Change the account's role to withdraw
access. Set `JD_TERMINAL_ENABLED=false` to disable interactive VM access across the dashboard.

## Set up a local provider

Check CPU virtualization support, available disk space, bridge addresses and any nested virtualization
restrictions first. On the provider page, review the proposed changes and prerequisites. Where
**Install** is available, an administrator can start a package job. Wait for it to finish, follow the
remaining setup steps and refresh. A detected command alone does not mean its service is ready.

- Installing a VM provider through the dashboard requires an x86-64 or ARM64 system with
  `/dev/kvm` and systemd. The Libvirt and Incus recipes use the host's existing APT sources on
  eligible Debian or Ubuntu releases.
  If the host reports a different distribution or its release cannot be identified, follow the manual
  setup instructions. The review needs current package lists and the distribution's `python3-apt`. It
  covers dependencies as well as the requested packages. A changed plan requires a fresh review.
  Resolve upgrades, broken packages or removals separately.
- LXD uses the Snap Store when the host already has a working snapd. Initialize storage and networking
  with the provider after installation. Check that the default profile can boot VMs.
- Incus and LXD can list existing machines even on a server that supports only containers. If VM
  creation is unavailable, check `/dev/kvm`, QEMU and UEFI firmware. Restart the service after
  correcting the host configuration and refresh the provider page.
- Multipass can change host networking and firewall rules. Review the command on its page and install
  it on the host yourself. Follow the linked vendor or distribution instructions for platforms that
  require kernel modules, licence acceptance, a different boot environment or a dedicated host.
- Install only the providers you intend to use. Two managers can compete for the same hardware or
  bridge. Finish any other dashboard package job before starting an installation.

| Provider | Where the dashboard looks | Available work on eligible guests |
| --- | --- | --- |
| Libvirt / KVM | `virsh` on `qemu:///system` | Clone with `virt-clone`, boot an ISO, control power, resize with `virt-xml`, autostart, snapshots, serial console and VNC display. Undefine keeps the disks. |
| Proxmox VE | `qm` and `pvesh` on this node, QEMU guests and templates | Full clone to a new VM ID, control power, resize, autostart, snapshots, serial console and removal. Check the node's storage before cloning. |
| VirtualBox | `VBoxManage`, root's registered VMs | Clone, control power, resize, autostart, snapshots and removal of machine files. Host autostart needs its own configuration. |
| Incus | Local member, VMs across projects | Launch an `images:` image in the default project, control power, resize, autostart, snapshots, shell and removal. |
| LXD | Local member, VMs across projects via `lxc` | Launch an `ubuntu:` image in the default project, control power, resize, autostart, snapshots, shell and removal. |
| Multipass | Local Multipass service | Launch an Ubuntu image, control power, resize, snapshots, shell and permanent removal. The primary instance has extra restrictions because it can share the host home. Unverified storage layouts are read-only. |
| Xen | `xl`, active guests other than domain 0 | Pause, resume, shut down, restart, force stop and serial console. Keep the host configuration needed to start a stopped domain again. |
| VMware Workstation | Root's library and running VMs via `vmrun` | Start, shut down, restart, force stop and snapshots. Management needs trusted VM files and a unique BIOS UUID. |

**Hypervisor processes** is a separate, read-only view of visible QEMU, Firecracker and Cloud
Hypervisor processes. It cannot recover a powered-off machine's configuration. A process may appear
there as well as in a manager when there is no reliable match. No process controls are attached.

### Install a guest from an ISO

1. Verify the Linux installer using the publisher's checksums and signatures. Put a regular file such
   as `debian-13-amd64.iso` in `/var/lib/libvirt/boot`. Use a lowercase name, owner root and
   mode `0444`. Use real, root-owned directories with no group or other write access.
2. Prepare an active Libvirt directory pool named `default` at `/var/lib/libvirt/images`.
   Check that the host can read the ISO. Install `virt-install`. For the graphical installer use
   `python3-libvirt`. The serial installer needs `xorriso` and an ISO whose kernel and initrd
   `virt-install` can locate.
3. Choose **Libvirt / KVM → New VM**. Select the ISO and boot method. Check the network shown on the
   form. The dashboard uses the active `default` NAT network when available. Otherwise it creates
   the VM without an adapter. Use offline media or prepare the network first.
4. If `JD_TERMINAL_ENABLED=false`, arrange host access to the installer first. Use
   `virsh -c qemu:///system console NAME` for serial or a Libvirt graphics client that can open a
   display through the hypervisor. The graphical guest has no VNC port for a standalone viewer.
5. Give the guest a unique name and allocate CPUs, memory and a fresh qcow2 disk. Start the job.
   When the guest appears, open its console to complete the operating system installation. A successful
   job means the installer launched. If it fails, check for a partial domain or disk before retrying.

For a clone, check the source and target storage first. Libvirt clones need independent disk images.
Use Libvirt directly for clones or snapshots of images with separate data files.
Boot a clone on a safe network until you have checked static addresses, machine identity, login keys
and any services that must run on only one host.

## Follow a creation job

Use **View progress** to return to a running job. It keeps running if you leave the page.
On the provider page, **Stop** asks the dashboard to cancel that job after confirmation.
An operation the provider already accepted can continue. Check for a machine, partial disks and
ongoing charges before retrying. The job history and audit log record the dashboard outcome.

Before restoring or deleting a snapshot, check its creation time and ID when available.
Snapshots with the same name can belong to different points in time.

## Connect a cloud account

Open the provider as a local administrator. Use a dedicated credential scoped to the intended resources.
Start with inventory access. Grant the corresponding create, power, storage, backup, resize or delete
permissions only as needed. The provider tests inventory before saving, so a connection can succeed
even when individual operations lack permission. Use **New VM** on the provider page to see the inputs,
image, size and access choices for that connection.

Each dashboard administrator can save one connection per provider. Replacing a connection changes the
inventory and invalidates old machine links. Credentials are encrypted with the dashboard master key.
Protect both that key and your database backups. The server's shared audit log can identify the actor,
provider, affected resources and access attempts. Treat administrators with host access as trusted.

| Provider and scope | Setup and limits |
| --- | --- |
| AWS EC2, one commercial Region | Access key and secret, plus the session token for temporary credentials. Inventory uses `ec2:DescribeInstances`. Stop checks `ec2:DescribeInstanceTypes` for local storage. IPv6 SSH needs subnet reads. The dashboard disables SSH for [EC2 managed instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/amazon-ec2-managed-instances.html). Manage eligible on-demand instances, resize supported types and snapshot a single EBS root disk. Termination requires the primary network interface and verified volume and interface attachment policies. Check which disks will be deleted. |
| Microsoft Azure, one public-cloud resource group | Use a tenant, subscription and application credentials. Creation offers Dsv5 sizes and uses a generalized managed Linux image with only an OS disk, an unused NIC and an SSH public key. Power controls include restart and supported hibernation. Resize eligible deallocated guests within a compatible series and generation. Snapshots are crash-consistent VM restore points. Grant access to the restore point collection and its restore points. Recover in Azure. Shutdown alone leaves compute allocated and billable. |
| Google Compute Engine, one project across zones | Use service account JSON or an OAuth access token. Create from an instance template in a selected zone. Review the template's network, service account and metadata first. Power, suspend, resize and machine images depend on configuration. Machine images and deletion of attached disks need `compute.disks.get`. Managed workers can be read-only. |
| Oracle Cloud Infrastructure, one compartment and commercial region | Supply tenancy, user and compartment OCIDs, the registered fingerprint and its RSA API signing key. Use a separate guest SSH key. Start, force stop, resize or terminate eligible instances. Preemptible instances have no power, resize or delete controls. SSH needs VNIC reads. Termination keeps boot and block volumes. |
| DigitalOcean, one team | Grant Droplet and tag reads to distinguish managed workers. Kubernetes workers are read-only. Power controls, resizing, snapshots and restore depend on the Droplet. |
| Hetzner Cloud, one project | Use a project token. Power, resize, snapshot and rebuild are available where protection settings allow. A resize may start the server. Rebuild can rerun cloud-init. Deleting a server removes automatic backups. Independent snapshots and volumes can remain billable. |
| Linode (Akamai), all accessible regions | Allow instance reads and, for creation, account settings and profile key access. Review the account's automatic backup setting and charge. Resize, restore and delete require verified locks. A resize may start the Linode. Manual snapshots are unencrypted and need the backup service, an empty snapshot slot and no active backup. Restore replaces the disks and configuration profiles. Deletion also removes backups. |
| Scaleway, one project and zone | Review all project SSH keys before creating a stopped instance. Check the selected IP or private connectivity. Start, force stop and resize depend on storage. Snapshots require a fully stopped instance with one local SSD or Block Storage volume. Grant separate Block Storage access where needed. Only eligible Block Storage snapshots can be deleted here. Restore in Scaleway. Deletion can remove local and scratch volumes. |
| UpCloud, all accessible zones | Use credentials restricted to the intended servers and resources. Power controls, resize and single-disk backup operations depend on the server. Deleting a server can leave billable disks, backups and retained IPv4 addresses. |
| Vultr, all accessible Cloud Compute instances | Allow the outbound IP address of the dashboard server. SSH key selection requires key list and read access. Power, resize and manual snapshots are available on eligible instances. Restore uses the instance's own automatic backups. A manual snapshot cannot be reliably tied to that guest for restore. |

**Check charges at the provider.** Starting, creating, copying and resizing can incur costs. Stopped
machines, reserved addresses, disks and backups may continue to cost money. Disconnecting forgets the
dashboard connection. It leaves all cloud resources and the provider credential in place. Revoke the
credential at its issuer when you no longer need it, including when removing a dashboard account.

## Open a console

Choose **Open console** on the machine. Available methods depend on its state and configuration.
**Sign out or lock the guest before leaving.** A serial or graphical login can remain open for the
next viewer after disconnection. Changing tabs can leave an active connection in the background.
If a refresh reports a different guest, conflicting identities or a change that removes the selected
method or address, the dashboard closes the affected connection. Verify the new details before
reconnecting. Taking a snapshot can leave a shell open. **Reconnect** uses the latest details for
the same guest. A private-key login always requires a new key submission.

- **Display** uses the Libvirt VNC graphics device through the authenticated dashboard. New graphical
  installs use no VNC listener. Existing displays keep their own authentication. Choose **Connect to
  display**, then focus the screen to send keys. Escape releases focus. Use the display controls for
  scaling, view-only access, typing on a phone or sending Ctrl+Alt+Delete.
- **Serial** needs a configured console and guest login prompt. A blank terminal may need Enter. A
  guest that only writes to a graphical screen needs serial output enabled in its boot and login setup.
- **Shell** uses the provider's guest tools. Incus and LXD need a working guest agent. Multipass can
  start a guest during connection, so review the prompt before continuing.
- **SSH** connects from this server on port 22. Choose a reported private guest address locally or a
  verified public address from a cloud provider. Check routing, the guest firewall and the login user.
  Private-only cloud networks do not offer direct SSH here.

Verify the host key independently, for example by running
`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub -E sha256` inside the guest from a trusted console.
For password login, compare the fingerprint in the SSH prompt each time. For private-key login, use a local dashboard session. Enter
the matching `SHA256:…` fingerprint, a dedicated guest key and, for an encrypted OpenSSH key, its passphrase.
PEM keys must be unencrypted.
The dashboard server handles this key for the connection without saving it as a provider credential.
Use a trusted dashboard connection. If the fingerprint changes unexpectedly, disconnect and investigate.

## When a control is unavailable

Refresh the guest and review its state, protection, pending operations, snapshots and storage. Some
changes require a stopped machine. The dashboard rechecks the guest and relevant resources before
acting. If they changed, review the new details before trying again. A provider can still change a
resource independently. After a timeout, inspect the provider's state and jobs before retrying.

For name-based snapshots, the dashboard checks the creation metadata reported by Proxmox, Incus,
LXD and Multipass before allowing removal or restore. Libvirt also requires a matching creation time
and domain. Some managers, including Libvirt and Multipass, can report times only to the second.
Avoid reusing a snapshot name within that interval. A disk reference can identify a volume without
detecting changes to its contents. Multipass may expose only the device label and size, so keep other
storage work separate from a restore. Workstation requires an
unambiguous, root-owned `.vmsd` file beside the guest. When metadata is missing, snapshot names
can remain visible without restore or deletion controls.

Take an independent backup before a restore, rebuild or removal. A provider snapshot can cover only
one disk, omit attached volumes or disappear when its parent is deleted. Check what the confirmation
names and whether recovery is possible. Use the native manager for operations the page does not offer.

[Virtual machines overview](../features/vms.md) · [Configuration](configuration.md) · [Security](../../SECURITY.md)
