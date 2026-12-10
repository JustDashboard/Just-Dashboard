# Docker

Every container, stack, image, volume and network on the server, with what each one uses and what just happened to it.

<a href="../readme/stacks.png"><img src="../readme/stacks.png" alt="Every compose stack in one list, the failing ones first and what is wrong with each named, with its services' states, how many are up, its processor and memory, and its controls"></a>

<p align="center"><sub><b>Stacks</b> — what is failing, and why, before anything else</sub></p>

## What you get

- Overview of the containers that matter, the failing ones first, with what each is using, beside what just happened to them, the Compose projects and the cleanup
- Containers, stacks, images, volumes, networks and events, each a page
- Create from a template, a pasted `docker run` or a form
- Docker state, health checks and recorded lifecycle events
- Reviewed container configuration and live resource limits
- Every container in one list: named by the deployment or compose project it belongs to, filtered by state or project, grouped by project, and started, stopped, restarted or removed several at a time
- Every compose stack in one list: what is wrong with each named on its row, a deployment's stack named by its project, sorted by what it uses, filtered by state or kind, and deployed, restarted or stopped several at a time
- Every image in one list: the containers made from each, whether its registry has a newer one, sorted by any column, and pulled or removed several at a time, with the space unused images and the build cache hold reclaimed in one decision that names what it gives back
- Every volume in one list: named by the deployment or compose project it belongs to, filtered by where it stands or who holds it, grouped by holder, with Reclaim showing what a prune would free and which volumes it would take before you press it, and the volumes nothing mounts deleted several at a time
- Browse a volume's files in place, and work on a container's mounts with everything Files does, beside what it keeps only in itself and the plan to move that onto a volume
- A port published on `127.0.0.1` shared on your tailnet in one press, so it opens from your other devices and stays off the internet; the share follows the container across restarts and redeploys
- Where Docker does not answer, the page says which fault it is and fixes it in place: Start Docker for a stopped daemon, Install Docker where there is none

<a href="../readme/docker.png"><img src="../readme/docker.png" alt="The Docker overview with the containers as cards, the failing ones first, beside their recent activity, then the Compose projects beside the disk and the volumes nothing mounts"></a>

<p align="center"><sub><b>Docker overview</b> — what is failing, what is busiest and what just happened</sub></p>

---

<p align="center"><a href="deployments.md">← Deployments</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="databases.md">Databases →</a></p>
