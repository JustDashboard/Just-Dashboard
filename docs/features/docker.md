# Docker

Every container, stack, image, volume and network on the server, with what each one uses and what just happened to it.

<a href="../readme/stacks.png"><img src="../readme/stacks.png" alt="Every compose stack in one list, the failing ones first and what is wrong with each named, with its services' states, how many are up, its processor and memory, and its controls"></a>

<p align="center"><sub><b>Stacks</b> — what is failing, and why, before anything else</sub></p>

## What you get

- Overview of the containers that matter, the failing ones first, with what each is using, beside what just happened to them, the Compose projects and the cleanup
- Containers, stacks, images, volumes, networks and events, each a page. In the compact Containers, Stacks, Images and Volumes lists, use **Sort** to choose a column and select it again to reverse the order. Open **⋯** beside an item for its commands. Switching to compact rows clears any bulk selection.
- A link such as `/docker/containers?status=running` opens the matching state. The list remembers your filters when you return from a container. **Clear** removes them, including the state in the link.
- Open the **+** count beside a container's ports to see the remaining bindings, who can reach them and any available links or sharing controls.
- On a phone, tap **+** beside ports, proxy sites or a network member’s aliases to open the list
  full screen. **Back** returns you to the row. Container and image labels open the same way
  from **Configuration**.
- Create from a template, a pasted `docker run` or a form
- **Events** shows restart loops, failed exits, out-of-memory kills and unhealthy checks. Select a container to filter the feed. On a long compact timeline, **Jump to events** takes you to the search field and filters while keeping the selected container.
- On a phone, open a restart loop’s event count to read the full sequence. In a container’s
  **Logs → Events**, **Last lines** shows the minute of output before its last exit.
- Live resource limits and CPU use in cores, with the share of the container’s quota when one is set
- **Ports** pairs each host address and port with its container port. Administrators can **Trace** a unique TCP or UDP binding to inspect Docker, firewall and proxy evidence. The trace sends no packets. A proxy can still forward requests to a port bound to this server alone.
- **Networks** links to each network and shows the container’s addresses, gateway and aliases when available.
- **Networks** shows how many containers are attached. When Docker reports all their states, the phone view shows a warning such as **3 of 4 running** if any are not running.
- On the Networks page, open **⋯ → Remove unused** to review the networks Docker can remove. The command appears when there are unused networks and you have permission to remove them.
- Open a network to compare current and peak bridge traffic, check recent events and filter **Members** by container, address, alias or network. Tap a dual-stack address to see both IPs. In **Configuration**, copy a subnet or gateway, or expand **Docker inspect** to browse and share a link (`?tab=inspect`) to the raw document. Closing inspect or navigating hides revealed values again.
- **Environment** shows the variables you set first. Expand the count to see defaults inherited from the image. Filtering opens matching defaults and skips masked values.
- Structured settings and **Docker inspect** each start with credentials masked and reveal independently. For a standalone container, you can leave an edit, check another tab and use **Resume edit** to continue. The draft stays in memory in this browser tab. Reloading the page clears it.
- **Not kept** shows which files a replacement would lose. If Docker cannot check, open **Not kept** and choose **Try again**.
- **Open new shell** starts a fresh session after a disconnect.
- Every container in one list: named by the deployment or compose project it belongs to, filtered by state or project, grouped by project, and started, stopped, restarted or removed several at a time
- Every compose stack in one list: what is wrong with each named on its row, a deployment's stack named by its project, sorted by what it uses, filtered by state or kind, and deployed, restarted or stopped several at a time
  - Commands wait for the stack list and running jobs to refresh. The list and the stack page explain a slow or failed check. If a stack’s directory or Compose files change, choose it again. If only some stacks fail, those stay selected for a retry.
- Every image in one list: the containers made from each, whether its registry has a newer one, sorted by any column, and pulled or removed several at a time, with the space unused images and the build cache hold reclaimed in one decision that names what it gives back
  - Pulling several images waits for the current tags. Before you confirm removal, the dashboard checks both the images and their containers. If an image disappears or a container starts using it, choose it again once it is available.
- In an image’s **Layers**, select a build step to inspect it. On a phone, use the back arrow or the phone’s Back gesture where supported to return to the same step.
- In **Images → Reclaim**, check each category’s full name, size and item count. Unused images and build cache start selected when available. Stopped containers start unchecked. If Docker removes only part of your selection, the review keeps the failed choices for retry.
- Every volume in one list: named by the deployment or compose project it belongs to, filtered by where it stands or who holds it, grouped by holder, with Reclaim showing what a prune would free and which volumes it would take before you press it, and the volumes nothing mounts deleted several at a time
- **Delete** leaves out volumes that disappeared, are now mounted or whose identity or mounts Docker could not check. If a name now belongs to another volume, review the new warning before confirming. The dashboard checks the volume again just before deletion.
- **Docker cleanup** and **Images → Reclaim** check the selected categories again when you confirm. If the preview changes, review the new selection. If Docker cannot check it, nothing is submitted. Volumes always need an explicit choice in cleanup.
- **Volumes → Reclaim** stops if the list of unused volumes changes before you confirm. Docker decides which volumes are unused when it prunes them. Removing stopped containers in the same cleanup can leave more volumes unused.
- On a phone, use **Volumes → Filters → No current backup** to find volumes without a current scheduled copy when coverage is available. At larger text sizes the name, holder, backup status and size wrap onto separate lines.
- **Create stack** writes a starter `compose.yaml`. Leave **Directory** empty to create a folder named after the stack under the first configured Compose directory. Nothing starts until you bring the stack up.
- On a stack's Overview, filter services by state, compare live processor and memory readings, and trace published ports through the proxy and firewall. Failed refreshes keep the last reading visible with a retry.
- For a service marked **Not created**, administrators with service control can use **Create** on a managed stack. The button waits until Docker confirms that the stack is idle.
- Edit, validate and compare a draft in a stack’s **Compose** tab. Expand **Deploy preview** below the editor to check the saved file or **Deployment history** to restore a past version for review. With unsaved edits, Deploy asks before using the file on disk and keeps the draft.
- On a phone, use **Back** from a deployment record to return to its row. When both panes fit after rotation, browser Back follows your browsing history.
- A Compose command keeps running when you leave the page or lose the connection. Administrators can reopen the stack to follow it, stop it or read recent output. If the dashboard restarts before it learns the result, check the stack before trying again. The dashboard never repeats the command on its own.
- Read a stack's logs together or by service, including replicas and replaced containers. The picker counts each service's errors in the last hour. Open output around an event to read a minute on either side.
- A stack is deployed the way it was started: the same project name, compose files and env files, never a second copy beside it, and an edit to its compose file is checked against those same files before it is saved
- Browse a stack's directory and allowed mounts in Files. See which services use each path, which paths Compose resolves at runtime and why a file is missing, restricted or still unchecked.
- Open a volume to see which containers mount it, check its backups and select its largest files and folders in Files. **Configuration** shows its Compose entry, storage path (with one-click copy), labels, and an expandable **Docker inspect** section.
- Work on a volume's files and a container's mounts with everything Files does, the container's beside what it keeps only in itself and the plan to move that onto a volume
- A port published on `127.0.0.1` shared on your tailnet in one press, so it opens from your other devices and stays off the internet; the share follows the container across restarts and redeploys
- Where Docker does not answer, the page says which fault it is and fixes it in place: Start Docker for a stopped daemon, Install Docker where there is none

<a href="../readme/docker.png"><img src="../readme/docker.png" alt="The Docker overview with the containers as cards, the failing ones first, beside their recent activity, then the Compose projects beside the disk and the volumes nothing mounts"></a>

<p align="center"><sub><b>Docker overview</b> — what is failing, what is busiest and what just happened</sub></p>

---

<p align="center"><a href="deployments.md">← Deployments</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="vms.md">Virtual machines →</a></p>
