<div align="center">

<picture><source media="(prefers-color-scheme: dark)" srcset="frontend/public/brand-logo/just-dashboard-horizontal-blue.svg"><img src="frontend/public/brand-logo/just-dashboard-horizontal.svg" width="420" alt="Just Dashboard"></picture>

### Your whole Linux server, in one private control panel.

Deploy apps, run Docker and VMs, manage databases, shape the network, open a shell and keep it all
backed up, behind one login that lives on your private network.

**Version 0.10.3** · Free and self-hosted · AGPL-3.0

[![Install](https://img.shields.io/badge/Install-CAE9FF?style=for-the-badge&logoColor=141414)](#install)
[![Features](https://img.shields.io/badge/Features-1f2328?style=for-the-badge)](FEATURES.md)
[![Docs](https://img.shields.io/badge/Docs-1f2328?style=for-the-badge)](#documentation)
[![Security](https://img.shields.io/badge/Security-1f2328?style=for-the-badge)](SECURITY.md)
[![Changelog](https://img.shields.io/badge/Changelog-1f2328?style=for-the-badge)](CHANGELOG.md)
[![Website](https://img.shields.io/badge/Website-1f2328?style=for-the-badge)](https://just-dashboard.com)

</div>

<a href="FEATURES.md"><img src="docs/readme/overview.png" alt="The server overview: the machine, shortcuts to what a visit starts, live resources, storage and the deployed projects"></a>

## What it does

Just Dashboard is one control panel for one Linux server. Deploy apps, run containers and databases,
manage [virtual machines](docs/features/vms.md), configure the network, proxy and certificates, and
work with a terminal, files and Git in the browser. It needs no fleet, no cloud account and no paid tier: **every feature is free and stays free.**
[See every feature →](FEATURES.md)

## Install

You need a Linux server you have root on:

- **x86_64 or arm64**, running **systemd**: one of the [supported distributions](#supported-distributions).
- Official releases can pull prebuilt images for both architectures from GitHub Container Registry.
  For a local build, allow **2 GB of memory with 2 GB of swap, or 3 GB of memory**.
- **10 GB of free disk** for the images.
- Docker, which the installer installs when it is missing.

The installer checks all of this before it changes anything.

```bash
git clone --depth 1 --single-branch --branch main https://github.com/JustDashboard/Just-Dashboard.git
cd Just-Dashboard && sudo ./install.sh
```

New installs start with **Essentials** for monitoring, Docker, files, terminal, security and
administration. Choose **Full** for all pages and extra host tools, or **Custom** for individual
features. You can change your workspace at any time in **Dashboard settings → Features**.
[Compare the setups](docs/guides/install.md#choose-a-setup).

Choose how you will reach the dashboard. Setup prints the address and sign-in instructions.

- **Tailscale (default):** the dashboard answers privately at an address like
  `https://your-box.tailnet-name.ts.net:8443` with a real certificate.
- **SSH tunnel:** the dashboard is served on loopback only.

Already running Compose projects or Nginx Proxy Manager? [Install alongside them](docs/guides/install.md#installing-alongside-existing-services)
and review **Found on this server** at first sign-in. Open
[Dashboard settings → Server migration](docs/guides/install.md#review-one-service-at-a-time) at any time
to plan recovery, manage an existing service and check it again.

Upgrade with **Update now** in the dashboard. [Everything about installing →](docs/guides/install.md)

## Supported distributions

Setup needs systemd and a 64-bit x86_64 or arm64 machine. The first list below has been run; the
second has not.

### Tested and working

On 24 and 25 December 2026, we tested Essentials at
[`6f41717e1`](https://github.com/JustDashboard/Just-Dashboard/commit/6f41717e1fa023a117a61de0a41990e16f8b8db3)
on a fresh x86_64 machine for each of the 24 releases below. The
[distribution test](scripts/verify-distros/run.sh) ran `sudo ./install.sh` with SSH-tunnel
access and local builds, signed in, ran a command in the web terminal and called all 341 read-only
API routes that take no ID. It repeated the checks after a restart. All 24 passed. Alpine and Devuan
stopped before setup because they lack systemd.

Bun rejected the first TypeScript download on openSUSE Leap 16.0 because it failed the integrity
check. A fresh install passed with the same lockfile.

| Distribution | Releases |
| --- | --- |
| **Ubuntu** | 22.04 LTS, 24.04 LTS, 26.04 LTS |
| **Debian** | 12, 13 |
| **Linux Mint** | 22.3 |
| **Kali Linux** | Rolling |
| **Parrot Security** | 7 |
| **deepin** | 25 |
| **Fedora** | 44, 45 |
| **CentOS Stream** | 9, 10 |
| **Rocky Linux** | 9, 10 |
| **AlmaLinux** | 9, 10 |
| **Oracle Linux** | 9, 10 |
| **Amazon Linux** | 2023 |
| **openSUSE** | Leap 16.0, Tumbleweed |
| **Arch Linux** | Rolling |
| **Manjaro** | Rolling |

- **Optional network tools.** On Fedora, CentOS Stream, Rocky Linux, AlmaLinux and Oracle Linux,
  traffic shaping reported that `tc` was missing on both releases tested. Choose Full or include
  Network in Custom to have setup try to install it. On an existing server, look for `iproute-tc`
  in Packages.
- **Login history.** On Fedora 45, setup warned that it could not install `last` because the
  repositories lacked `wtmpdb`. The failed sign-in history under Security → Logins was available
  on all 24 releases.
- **Scope.** The run used each release’s image with its own systemd and Docker, a local Docker Hub
  cache and a shared Linux 6.8 kernel. It covered the distributions’ packages, init systems and tools.
  It did not test their individual kernels, Tailscale access, deploying an app or creating a database.

### Should work, not tested

These are close to something in the list above, and setup has a way to install on them. They were not run
through it, so treat each as likely rather than proven, and
[report](https://github.com/JustDashboard/Just-Dashboard/issues) what you find.

| Distribution | Why it should work |
| --- | --- |
| **Newer releases** of the tested ones, such as Ubuntu 26.10 | Installed the same way. A release that has only just come out can be missing from Docker's repository for a while |
| **Desktop editions and flavours**, such as Kubuntu, Xubuntu or Fedora Workstation | The same packages as their release, with a desktop on top |
| **Pop!_OS, Zorin OS, elementary OS** | Built on Ubuntu, and setup installs on them as it does on Linux Mint |
| **LMDE** | Built on Debian, and setup takes the packages for that Debian release |
| **Red Hat Enterprise Linux** 9, 10 | Rocky, AlmaLinux and Oracle Linux are rebuilds of it. RHEL itself needs a subscription |
| **EndeavourOS, CachyOS** | Built on Arch, and installed as Manjaro is |
| **openSUSE Slowroll** | Installed as Leap and Tumbleweed are |
| **Raspberry Pi OS** (64-bit), and any distribution here **on arm64** | Setup accepts arm64 and the images have arm64 builds of their tools, but the dashboard was not built or run on arm64 |

Releases older than the tested ones, such as Ubuntu 20.04, Debian 11 or Rocky 8, are in neither list.

### Not supported

- **Without systemd**, such as Alpine, Devuan or Void: setup stops before it changes anything (checked on
  Alpine and Devuan).
- **32-bit machines:** setup stops the same way.
- **NixOS and Gentoo:** not expected to work, since setup does not use their package managers.

## Documentation

| Guide | What it covers |
| --- | --- |
| [**Features**](FEATURES.md) | Every area of the dashboard, with screenshots |
| [**Install and upgrade**](docs/guides/install.md) | What the installer does, first sign-in and upgrading |
| [**Virtual machines**](docs/guides/vms.md) | Set up a hypervisor, connect cloud accounts, create machines and open guest consoles |
| [**Configuration**](docs/guides/configuration.md) | Every environment variable, and running it by hand |
| [**The `jd` command line**](docs/guides/cli.md) | Deploy from a terminal, CI or an AI client |
| [**Administration**](docs/guides/administration.md) | Account scripts, API keys, outage alerts, updates, backups and uninstalling |
| [**Linking and the usage count**](docs/guides/linking-and-usage.md) | The two optional things that talk to just-dashboard.com, and connecting to a Just Hub on your tailnet |
| [**Connecting GitHub**](docs/guides/github.md) | The GitHub page: setting up its App, signing in from any address, cloning onto the server |
| [**Security**](SECURITY.md) | How the dashboard protects your server, and how to report a vulnerability |
| [**Contributing**](CONTRIBUTING.md) | How to work on the project |

## Who builds this

Just Dashboard is built by one person, [Wayy01](https://github.com/Wayy01), under the
[JustDashboard](https://github.com/JustDashboard) organisation.

If it has saved you an evening, you can buy me a coffee. It is entirely optional.

[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=000000)](https://buymeacoffee.com/ionmoisei72)

## Sponsors and investors

<a href="https://discover.vultr.com/open-source-credits">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/vultr-dark.svg">
    <img src="docs/readme/vultr.svg" width="152" alt="Vultr Open Source Credits program">
  </picture>
</a>

Vultr provides cloud credits for release testing. You host Just Dashboard on your own server.

[Sponsor development](https://github.com/sponsors/Wayy01) on GitHub or email
[ionmoisei755@gmail.com](mailto:ionmoisei755@gmail.com) about sponsorship or investment.

## Licence

[AGPL-3.0](LICENSE). Run it, change it and distribute it, but if you run a modified version as a network service,
publish your changes. The product logos bundled in `frontend/public/logos/` are their owners' trademarks and keep
their own licences, listed in that directory's `NOTICE`. The bundled fonts, Inter and Geist Mono, are under the SIL
Open Font License, and its text is beside them in `frontend/src/app/fonts/`.
