# Install

[← README](../../README.md) · [Features](../../FEATURES.md) · [Install](install.md) · [Configuration](configuration.md) · [Command line](cli.md) · [Administration](administration.md) · [Linking & usage count](linking-and-usage.md) · [GitHub](github.md) · [Security](../../SECURITY.md)

Everything `install.sh` does, what happens at first sign-in, and how to upgrade.

```bash
git clone --depth 1 --single-branch --branch main https://github.com/JustDashboard/Just-Dashboard.git
cd Just-Dashboard && sudo ./install.sh
```

The clone takes the one branch an install follows, without its history: about 150 MB to download where
a plain `git clone` takes about 470 MB, most of it screenshots from pull requests on branches of their
own and the evidence of past audits. Updates work from it as from a full clone, and fetch only that
branch and the release tag. To work on the code, clone without `--depth` and `--single-branch`: the
contributor checks compare a change with the branch it started from.

## Requirements

| | |
| --- | --- |
| Architecture | x86_64 (amd64) or arm64 (aarch64). Nothing else can build the images. |
| Init system | systemd. The dashboard manages services and timers through it and uses it to uninstall itself. |
| Distribution | One with systemd. [Supported distributions](../../README.md#supported-distributions) lists the releases tested end to end apart from those that should work but were not tested; see [Docker on each distribution](#docker-on-each-distribution) for how setup gets Docker on them. Without systemd (Alpine, Devuan, Void) setup stops before changing anything. |
| Memory | For local builds, 2 GB of memory with 2 GB of swap, or 3 GB of memory. |
| Disk | Allow 10 GB free where Docker keeps its images (`/var/lib/docker`). |
| Access | root, and outbound HTTPS to GitHub, ghcr.io, Docker Hub and your distribution's packages. |

On an unmodified signed release, setup checks the tag against the public keys in the checkout,
then pulls the backend and frontend images for your architecture. The tag pins both image digests.
Use a trusted checkout. This check cannot protect you from a compromised installer.
Host verification needs Git with SSH signature support and `ssh-keygen`. On minimal hosts, install
the OpenSSH client before setup. If it is absent, setup builds locally and terminal updates that
require a signature stop before changing the checkout.
If the main branch is ahead of the release, clone with `--branch v0.10.2` in place of `--branch main`
to select that signed version, or substitute a later published release.

If the registry is unavailable or the build inputs have changed, setup compiles the images locally.
You can also request that explicitly with `sudo JD_BUILD_FROM_SOURCE=1 ./install.sh`.
If you use a Compose override, keep it and any environment files inside the checkout.
The installer passes the selected Compose files and project to the startup container.
Use the [same settings for updates and rollback](administration.md#updating).

The local frontend build peaks between 2.5 and 3 GB. On a 2 GB machine, add swap before a local build.

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile
sudo mkswap /swapfile && sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

`install.sh` checks these before it installs or writes anything. It **stops** on an architecture it
cannot build for and on a server without systemd. It **warns**, with the numbers it measured, when memory
plus swap is under about 3 GB or less than 10 GB is free, and goes on; if the build then fails it says so
again, because that is almost always the reason.

## Choose a setup

After the system check, a fresh install offers three starting points. Press Enter for **Essentials**.

| Setup | Workspace for a new account | Extra host software |
| --- | --- | --- |
| Essentials | Overview, Monitoring, Docker, Terminal, Files, Server security, Host admin and Dashboard settings, subject to your role | Uses your existing shell. File search scans on demand. |
| Full | All permitted pages and tabs, including experimental networking | Certbot, Git LFS, GitHub CLI, network tools and, with the terminal enabled, zsh and its plugins. Background file indexing starts enabled. |
| Custom | Essentials plus the features you choose | Deployments or Proxy adds Certbot. Local Git or GitHub adds Git LFS and GitHub CLI. Network adds whois, traceroute, tc and tcpdump. |

To supply the setup choice on the command line, use one of these commands.

```bash
sudo ./install.sh --profile essentials
sudo ./install.sh --profile full
sudo ./install.sh --profile custom --features deploy,proxy,backups
```

Custom accepts a comma-separated list from `deploy`, `databases`, `proxy`, `backups`, `git`, `github`,
`network`, `vms`, `remote-desktop`, `excalidraw`, `map` and `assistant`.

Full includes **Apps & code → Virtual machines**. To add it to Essentials, use
`--profile custom --features vms`. This choice only adds the page to the starting workspace.
Open **Virtual machines → Providers** to [set up a hypervisor or connect a cloud account](vms.md).

Piped answers keep their old order. A fresh non-interactive run uses Essentials when no profile
is specified. The other questions, including how to connect, still apply. All profiles use the
same images. If setup builds locally, the same build requirements apply to each profile.

## What the installer does

Choose how to connect privately.

- **Tailscale (default):** the dashboard answers privately at an address like
  `https://your-box.tailnet-name.ts.net:8443` with a real certificate.
- **SSH tunnel (fallback):** the dashboard is served on loopback only.
- It generates the master key and a first password, prepares the images and prints how to get in.
  If reinstalling after a master key rotation, keep the matching `.env`. The database cannot
  open with a replacement key. Finish any interrupted rotation before reinstalling.
  The password is removed from `.env` once the dashboard has answered, so a password you generated
  is shown only that once.
- Every setup checks curl and OpenSSL and installs Docker where needed. It looks for git, ip,
  ss and last on the host and tries to install missing tools. Extra tools depend on your profile.

Use `./install.sh --help` to preview the steps, or `sudo NO_COLOR=1 ./install.sh` for plain output.
Connection and sign-in settings live under **Dashboard settings → Configuration**.

One of its questions is optional and defaults to **No**: whether to [link this server to your
just-dashboard.com account](linking-and-usage.md#linking-to-just-dashboardcom). For unattended runs, `--link` and
`--no-link` answer it and `--link-scope observe|operate|maintain` names what the site may do
(default `observe`). The install finishes whether or not the link is approved, and
`JD_ACCOUNT_LINK=false` removes the question altogether.

### Installing alongside existing services

You can install Just Dashboard on a server that already runs two Compose projects and Nginx
Proxy Manager ([issue #785](https://github.com/JustDashboard/Just-Dashboard/issues/785)).
Leave both projects running and keep Nginx Proxy Manager serving your sites on TCP 80 and 443.
Before running setup, check `docker compose ls --all` and use a separate checkout. Reserve
both `just-dashboard` and the legacy name `vps-dashboard`. If an unrelated project uses either
name, stop here. Setup treats `vps-dashboard` as an earlier install and can stop its containers
and remove orphans. Check your environment and the checkout's `.env` for an inherited
`COMPOSE_PROJECT_NAME` so setup cannot select another stack.

The dashboard’s private Caddy listens on `JD_PORT`. A fresh install tries **8443** and moves
up if it detects a listener there. Use the address or SSH tunnel command the installer prints.
The backend and frontend use separate loopback ports. Keep the dashboard off the public proxy.
Installing it does not move sites, certificates or DNS records.

**Public apps** are a separate decision. The automatic public Caddy for deployments needs
available TCP ports 80 and 443 or a compatible existing Docker Caddy. It cannot share those
bindings with Nginx Proxy Manager. Keep managing your existing routes there until you plan a
cutover. Check **Proxy & TLS → Ports** and review the Compose files first. Deploying a project
from those files starts a separate copy, so check fixed container names, port bindings and
writable volumes before starting one.

### Review one service at a time

Open **Dashboard settings → Server migration** whenever you need it. You can also choose **Server migration**
from **Found on this server** during first sign-in. This guide is available to operators with service
control, even when the destination is hidden from the sidebar.

1. **Select** a specific service. Search by name, engine or port. Check the reported bindings and
   who holds TCP 80 and 443 before planning another proxy. A published port can conflict with a
   second listener even if the firewall keeps it private.
2. **Review** the recovery plan. Keep known-good settings, make a consistent backup of any data
   you might change and test restoring it separately. Keep the previous route or service available.
3. **Manage** the selected service in its own tool. The guide itself only reads inventory. The
   destination applies its usual permissions and confirmations.
   - Inspect a running container or Compose project in Docker. Keep the original project name,
     directory and volumes. A project without an accessible Compose file is for inspection only.
   - In Databases an administrator can review a found instance and save a connection. Confirm
     port-only guesses independently. For a file or socket path, select the instance again in
     **Found**. The guide keeps the path out of the link. A connection leaves the data where it is.
   - Inspect an nginx site or Caddy configuration in Proxy & TLS. Routes owned by a deployment
     belong in its Domains settings. With host nginx, a locally signed-in administrator can preview
     a copy of Nginx Proxy Manager’s `database.sqlite` under **Sites → Import**. Check the imported sites
     before any traffic switch. Keep the dashboard private.
4. Return to **Dashboard settings → Server migration** in the same tab and press **Recheck**. Confirm the
   expected application response, data or TLS policy yourself. **Finish** closes your review.
   Opening a page never proves a migration succeeded. If something fails, restore the last
   working configuration or route and check again before proceeding.

The tab remembers one selection and its recovery acknowledgment. Selections with paths or other
complex identifiers stay in memory and need to be picked again after a reload. Changed identities also need a fresh
selection. Retry incomplete readings with **Try again**. A partial file scan can leave the
inventory incomplete while a running database found by Docker is ready to verify. Some inventories
are cached, so allow time for a recent change to appear.

### First sign-in and later changes

Press **Continue** to accept the starting workspace or choose individual extras. A project count,
saved connection count or nginx indicator is a suggestion. It never turns a feature on by itself.

On first sign-in, operators can also open **Found on this server** (or **Check existing services**
if no other containers have been found yet). Review containers, Compose projects, detected
databases including ones with no saved connection, proxy software and occupied ports. A partial
reading lists what could not be checked. Retry it or carry on. A port in use says nothing about
who can reach it.

Choose a page to open after setup. For example, choose **Compose projects** to inspect the
two projects in Docker, or **Occupied ports** to see which services hold the ports. **Back**
keeps your workspace choices. **Open** saves those choices and takes you to the selected page,
even if you left it out of your sidebar. The review never imports a stack, connects a database
or changes a service. Read-only accounts go straight through the workspace question.

**Dashboard settings → Features → My workspace** changes your sidebar, Overview and tabs. On a shorter sidebar
you can also use **Add features**. **More pages** and **More tabs** reveal secondary views.
On a narrow window, open the sidebar from the top bar. On a phone, tap **More** at the bottom. On a page with two or more views,
choose one from the list beside the content. For example, in **Packages** choose **Updates**
to see what can be upgraded. In a narrow window, open **View** above the content instead.
The MongoDB schema and aggregation tools and the Redis console keep **View** in their toolbar.
On Docker details, virtual machines and GitHub repositories, **Focus** gives the current tool more room.
**Exit focus** brings the list back when it fits. Search and saved links still open permitted
pages. **Account → Workspace** has individual switches for the core sections too. Your choices follow your account across browsers.

A locally signed-in administrator can change **Server defaults** for new accounts and control
background file indexing. Turning indexing off switches searches to a live disk walk. An index
build in progress can finish. Turning it on allows the next search or scheduled pass to build it.

Changing views never installs packages, starts third-party services, deletes data or stops scheduled
work. To add a missing tool, use the links to **Packages** and review the installation there. Use the
provider page under **Virtual machines** for hypervisors and the certificate setup in **Proxy & TLS**
when you need Certbot. Each tool still requires its normal
permissions and configuration.

For an upgrade, use **Update now** or `sudo ./scripts/manage.sh update` to verify the release
before installing it. A manual branch pull and local build bypass the signed update path.
Keep the existing `.env` when rerunning setup. Existing accounts keep their list of hidden
sections. New sections such as **Virtual machines** appear until you hide them in
**Dashboard settings → Features**. A retained installation with no profile keeps the Full tool
selection. The installer uses the saved install profile on reruns. Server defaults changed on
the dashboard stay in its database, so they survive updates without changing which host
packages setup provisions.

### Docker on each distribution

When Docker is missing, setup asks before installing it and names where it will come from:

| Distribution | Docker comes from |
| --- | --- |
| Ubuntu, Debian, Raspberry Pi OS, Fedora, CentOS Stream, RHEL, Rocky, AlmaLinux, Oracle Linux | Docker's own install script, get.docker.com |
| Linux Mint, Pop!_OS and other Ubuntu-based releases | Docker's repository for the Ubuntu release it is built on |
| Parrot, deepin and other Debian-based releases | Docker's repository for the Debian release it is built on, or the distribution's own packages when Docker publishes none |
| Kali | Kali's own `docker.io`, `docker-cli`, `docker-compose` and `docker-buildx` |
| Arch, Manjaro, openSUSE Leap and Tumbleweed | The distribution's own `docker`, `docker-compose` and `docker-buildx` |
| Amazon Linux 2023 | Amazon's `docker`, with Compose and Buildx from Docker's releases (checksums checked) |

Whichever way, setup needs `docker compose` and a `docker buildx` of 0.17 or later, and fetches either
from Docker's releases when the distribution's is missing or older. Where certbot is kept in EPEL
(Rocky, AlmaLinux, CentOS Stream, Oracle Linux, RHEL), setup turns EPEL on first; on openSUSE it adds
certbot's renewal timer, which openSUSE packages separately.
