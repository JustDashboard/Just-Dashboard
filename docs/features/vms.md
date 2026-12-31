# Virtual machines

Open **Virtual machines** to find a guest, check its power state or connect to it. **Providers** lists
the managers the dashboard can use, including the ones you can set up. Each has its own page with its
machines, setup requirements and available controls.

## Find a machine

- Search by name, ID, provider or address. Filter by state and sort by name or resources.
- Open a guest to check its CPUs, memory, disks, network interfaces and snapshots where the provider
  reports them. The same name can exist on two providers. Check the provider and ID before making a change.
- An unavailable provider can leave machines out of the count. Open its page to retry. **Hypervisor
  processes** lists other visible QEMU, Firecracker and Cloud Hypervisor processes separately. These
  are observations and can overlap a manager that could not be read.

## Work on a guest

- Start or shut down a guest, restart it, pause or resume it. A normal shutdown asks the guest to
  stop. Wait for the provider to confirm. Forcing power off can lose unsaved work.
- Create from an installer, a clone, an image or a cloud template. Check the network, storage and
  access keys before starting. You can leave the page and follow the creation job later.
- Change CPU and memory, set automatic startup or take a snapshot. The available actions depend on
  the provider, your role, the guest's state and its disks. Restore can replace the whole system disk.
- Open **Console** for a shell, serial port, graphical display or SSH. A connection starts only when
  you choose to connect. Closing the console leaves the machine running.

The [setup and provider guide](../guides/vms.md) covers local installation, cloud permissions, how to
verify a guest before signing in, and what happens to disks and charges when you remove a machine.

<p align="center"><a href="docker.md">← Docker</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="databases.md">Databases →</a></p>
