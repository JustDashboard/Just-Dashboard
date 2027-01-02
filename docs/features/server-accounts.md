# Server & accounts

The host itself and the people on it: packages, system users, roles, keys and the panel's own settings.

<a href="../readme/system-users.png"><img src="../readme/system-users.png" alt="System users: the host's line with who reaches root, what to change, and each account with how it signs in, how far it reaches and when it last did"></a>

<p align="center"><sub><b>System users</b> — who can get in, and how far they reach</sub></p>

## The server

- Browse installed packages, find software and review updates on apt, dnf, yum, zypper, pacman or apk. Security fixes appear first when the host identifies them. Select **Reboot required** to see which packages need a restart.
- Only one dashboard package job can make changes at a time. This includes system upgrades, Certbot and [VM provider installations](../guides/vms.md). Wait for a running job to finish before reviewing the next one.
- Compare the installed and proposed versions together, even on a phone. Long versions wrap so you can read the full distribution suffix. Open a package and read **Overview → About** while its installed files and manual load. If that lookup fails, retry it from **Files** or **Manual**.
- **Package actions → Operations** shows running and completed jobs, including upgrades requested by a connected Just Hub with permission to install updates.
- On a phone with recent operations, **Operations** opens a full screen. Choose a job to reopen its console or tap **Back** to return to **Package actions**.
- In **System users**, open an account and select an SSH key’s name or **No label** to inspect its fingerprint, file and restrictions. The key’s menu holds **Copy public key** and any changes you can make. **Label and restrictions** names the account it edits and asks before losing what you entered. **Give to other accounts** shows the fingerprint before you choose recipients. If some copies fail, only those accounts stay selected for retry.
- Under **Root access**, a change to the account or its sudo rule stops the save. Review the
  current rule before trying again. An empty command list allows every command when sudo is on.
- An audit log of every change and the panel's own settings
- On a phone, tap **Groups and defaults** in **System users** to choose **Groups** or
  **Account defaults** from a full-screen list.
- In **System users**, you can move between views of an account or group with edits in
  progress. If a link or **Search** would leave the page, **Keep editing** lets you stay.
  This also works in **Account defaults** and when you open **Terminal** or **Files** from
  an account.
- When you rename a system user, **Save** first applies changes to password rules and limits
  under the current username. The fields stay locked while the changes are saving. If either
  change fails, the account keeps its name and your unsaved edits stay open for another try.
- Limits belong to the **Account number**. Save a new number first, then review and edit
  its limits. If you edit both together, **Save** waits until you undo one of those edits.
- Address, certificate, allowlist and ports applied with automatic rollback
- One-click self-update with signed release tags, digest-pinned prebuilt images, release notes and automatic rollback if the new version fails to start. Version shows the path to the pre-update database copy or a warning if it failed

## Accounts

- Roles, two-factor, passkeys, sessions and API keys for every account
- Search and replace API keys, with explicit revocation and inactive-record cleanup
- [Essentials, Full and Custom](../guides/install.md#choose-a-setup) with personal choices for the sidebar, Overview and tabs
- [Server migration](../guides/install.md#review-one-service-at-a-time) in Settings lets operators revisit each service, review port conflicts and recovery options, then verify it after working in the owning tool
- [Found on this server](../guides/install.md#installing-alongside-existing-services) lets new operators inspect existing containers, Compose projects, databases, proxies and ports before choosing where to start
- **Dashboard settings → Features** lets a local administrator choose defaults for new accounts and turn background file indexing on or off
- With unsaved changes in **Profile**, **Workspace**, **Features** or the new password
  fields in **Security**, a link or **Search** asks before you leave. **Discard and go on**
  opens your destination without saving
- Optionally linked to your just-dashboard.com account, at a scope you choose, to see this server from the site ([what it sends](../guides/linking-and-usage.md))
- [Approve local scripts for Just Hub](../guides/linking-and-usage.md#approving-a-local-script-for-just-hub) by exact revision. The original administrator reviews the source and execution limits here. Hub can request an approved check and see how it ended.
- Optionally connected to a Just Hub on your own tailnet, at a scope you choose, beside or instead of that link: the sidebar then switches between your servers, Ctrl K finds them, and the tab names the server ([how](../guides/linking-and-usage.md#connecting-to-just-hub)); where the operator turns it on, each account can choose to be signed in from the hub ([what that costs](../guides/linking-and-usage.md#signing-in-from-just-hub)); anything a hub may ask beyond its scope, such as system updates or SSH keys, is a switch of its own on Dashboard settings → Hub, off until an administrator turns it on
- With *Check public sites for the hub* enabled on **Dashboard settings → Hub → Permissions** at `operate` or above, this server can check a public page from its own network and report the status, time, certificate expiry and an optional word match to [Just Hub](../guides/linking-and-usage.md#connecting-to-just-hub)

<table>
<tr>
<td width="50%" valign="top">
<a href="../readme/packages.png"><img src="../readme/packages.png" alt="Packages by software, with the updates waiting and the installed list"></a>
<p align="center"><b>Packages</b><br><sub>What is on disk, and which updates are waiting</sub></p>
</td>
<td width="50%" valign="top">
<a href="../readme/api-keys.png"><img src="../readme/api-keys.png" alt="API keys as rows: the tool that holds each, its role, when it was last used and when it expires"></a>
<p align="center"><b>API keys</b><br><sub>Who holds a key, and how far it reaches</sub></p>
</td>
</tr>
</table>

---

<p align="center"><a href="security-backups.md">← Security & backups</a> &nbsp;·&nbsp; <a href="../../FEATURES.md"><b>All features</b></a> &nbsp;·&nbsp; <a href="everywhere.md">Everywhere →</a></p>
