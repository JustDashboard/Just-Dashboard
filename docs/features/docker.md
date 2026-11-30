# Docker

Every container, stack, image, volume and network on the server, with what each one uses and what just happened to it.

<a href="../readme/stacks.png"><img src="../readme/stacks.png" alt="Compose stacks with processor, memory and recent events, each stack a card with its services' states, its state and what it uses"></a>

<p align="center"><sub><b>Stacks</b> — who uses what, and what just happened</sub></p>

## What you get

- Overview of what the containers use, what just happened to them, and the engine drawn with its stacks, networks and volumes, the failing ones lit
- Containers, stacks, images, volumes, networks and events, each a page
- Create from a template, a pasted `docker run` or a form
- Docker state, health checks and recorded lifecycle events
- Reviewed container configuration and live resource limits
- Every container in one list: named by the deployment or compose project it belongs to, filtered by state or project, grouped by project, and started, stopped, restarted or removed several at a time
- Browse a volume's or a container's files in place
- Where Docker does not answer, the page says which fault it is and fixes it in place: Start Docker for a stopped daemon, Install Docker where there is none

<a href="../readme/docker.png"><img src="../readme/docker.png" alt="The Docker overview with processor and memory by container, the engine drawn with its stacks, containers, networks and volumes, Compose projects and disk use"></a>

<p align="center"><sub><b>Docker overview</b> — what the engine holds, what is failing and what it is using</sub></p>

---

<p align="center"><a href="deployments.md">← Deployments</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="databases.md">Databases →</a></p>
