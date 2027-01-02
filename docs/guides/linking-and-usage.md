# Linking and the usage count

[← README](../../README.md) · [Features](../../FEATURES.md) · [Install](install.md) · [Configuration](configuration.md) · [Command line](cli.md) · [Administration](administration.md) · [Linking & usage count](linking-and-usage.md) · [GitHub](github.md) · [Security](../../SECURITY.md)

Two things that talk to just-dashboard.com, and one that talks to a Just Hub on your own tailnet. All are
optional, and none sends anything until an administrator says so.

## Linking to just-dashboard.com

Optional, and off until you do it. A linked server shows up on your [just-dashboard.com](https://just-dashboard.com)
account with its health, version and the way to reach it, so you can find your dashboards in one
place. Link it from **Dashboard settings → Connect**, from the question in `install.sh`, or over SSH
with `sudo ./scripts/manage.sh link`; all three run the same code. The server asks the site for a short
code, you enter it on the site while signed in, and the server learns it was approved. Nothing secret is
typed or printed: the code only points at the request, and completing the link needs the key this
server keeps sealed in its own store.

You choose the **scope** when you link, and can change it any time in Settings:

| Scope | The site sees | The site can also |
| --- | --- | --- |
| `observe` (default) | Version and update state, OS, kernel, architecture, uptime, the address you reach the dashboard at (tailnet name or SSH tunnel port), CPU, memory, disk, load and network readings, container and backup counts, alerts firing | Ask for a fresh reading |
| `operate` | All of that, plus the names of containers, stacks, backup jobs and the last-deployed project | Start, stop or restart a container, restart a compose stack, run a backup job |
| `maintain` | Same as `operate` | Also install a dashboard update, set an automatic-update policy (evaluated here, in your server's time zone), restart the dashboard |

Never sent, at any scope: `.env`, the allowlist, accounts, API keys, file paths beyond mount points,
logs, connection strings, deployment variables or backup credentials. The Settings page shows the exact
body of the last report.

Everything is outbound over HTTPS: the dashboard is not made reachable and the site never connects to it.
A command from the site runs only if its signature verifies against the site key pinned when you linked,
it has not expired or been seen before, and it fits the scope you chose here; every one, run or refused,
is written to the audit log as the site account. Choose **Dashboard settings → Connect → ⋯ → Unlink**, use
`sudo ./scripts/manage.sh unlink`, or remove the server on the site. `JD_ACCOUNT_LINK=false` switches
the feature off entirely: no page controls, no installer question, no command, and a link that exists
goes quiet. `JD_ACCOUNT_URL` names the site, an origin only (`http://` just for `localhost`).

## App domains

A linked server can hold one **handle** on just-dashboard.com, and every app it deploys can then have an
address like `shop.acme.just-dashboard.com`, with HTTPS, and no DNS record or certificate to make for each
one. The simplest way to get one is when you link: the approval page on just-dashboard.com offers an
**Address for this server's apps**, prefilled with a free handle from your account's name (clear it to skip),
and the server claims it by itself once the link is approved. A linked server's page on the site offers the
same later, or claim a handle under **Dashboard settings → Connect**. The site publishes `acme.just-dashboard.com`
and `*.acme.just-dashboard.com` at this server's public IPv4 address, and the server issues one wildcard
certificate for both through the site. **Claiming publishes this server's IP address in public DNS.**

- New deployments are offered `<app>.<handle>.just-dashboard.com` by default (switch that off on the same card);
  sslip.io and your own domains still work. An existing deployment gets it from **Settings → Domains**.
- A handle is 3 to 20 lowercase letters, digits or dashes. The site keeps a released handle for the same
  account for 30 days, and refuses reserved names.
- The address follows the server's IP within 15 minutes. Release it from the same card once no deployment
  uses it. Unlinking the server, or the site's administrators suspending the address, takes its records down;
  deployments using it say so and leave the name out of their next release. So does a rollback to a release
  from before you changed or released the handle: the old handle's names are never served or certified again
  unless you claim it back.
- The wildcard renews on certbot's own timer through `jd app-domain challenge`, which needs the server to stay
  linked. Your server's outbound and inbound IPv4 address must be the same (no NAT in between), and
  `JD_ALLOWED_CIDRS` must keep `127.0.0.1/32`. Downgrading the dashboard below 0.9.1 breaks the renewal.
- A deployment served through Cloudflare Tunnel is not offered one. `JD_APP_DOMAINS=false` switches the
  feature off, and the server then ignores an address chosen on the site. If claiming the chosen address
  fails, Settings says why and offers the Claim form; the server tries it again after an hour. The contract with the site is
  [`app-domains-protocol.md`](https://github.com/JustDashboard/frontend/blob/main/docs/app-domains-protocol.md).

## Connecting to Just Hub

A Just Hub is a separate app that runs on its own machine on your tailnet and shows many dashboards in one
place: their health and version, a switcher between them in each dashboard, updates across them. Connecting a
server is optional and off until you do it, and it is a separate thing from linking to just-dashboard.com: a
server can be linked to both, and the two never share a key, a counter, a setting or a log name. It talks to
the hub the same way: outbound only, except the hub sign-in ticket described below, signed, at a scope you
choose on this server.

In the hub, press **Connect** on a server it found; the server's **Dashboard settings → Hub** opens in a new tab (after you
sign in there, if that browser is signed out) with the hub's address filled in, says that it came from a link, and shows whose machine that address is ("hub.example.ts.net,
a machine of you@github") and exactly what the hub will see and be able to do at each scope. Check that the
address and the machine are the hub you meant: anyone on the tailnet can send you such a link, which is also why
no scope is chosen for you; pick one before **Connect**. An address the dashboard refuses (one that is not a
machine on this server's tailnet) is refused under the field, and **Connect** stays off until you correct it. You
can also type the address there yourself. After you press **Connect**, the page shows a code and this server's
key fingerprint; type that code into the hub's approval screen, where the fingerprint is shown too. Once
connected, **Shared data** shows the hub key's fingerprint to compare with the one on the hub's Settings page, and
reads *Connected, first report due* until this server's first report reaches the hub, usually within seconds. Notices and messages from the hub are always shown under
"Just Hub (name) says", never as the dashboard's own words. Over SSH:

```bash
sudo ./scripts/manage.sh hub connect hub.example.ts.net            # prints a code to type into the hub
sudo ./scripts/manage.sh hub connect hub.example.ts.net --scope operate
sudo ./scripts/manage.sh hub status
sudo ./scripts/manage.sh hub disconnect
```

`hub connect` prints the hub's machine and its owner (or "not checked" when Tailscale could not be asked), a code,
this server's key fingerprint and the address of the hub's screen for this request, and waits (15 minutes by
default, `--wait` up to an hour) while the hub's owner types that code into the hub. While it waits, another `hub
connect` is refused and names the code already waiting. Once connected it prints the hub's key fingerprint; compare it with the one on the
hub's Settings page. The hub's own installer and its "Add by command" screen give a one-time token instead, which
approves the request in advance. A token is only ever given on standard input, with `--token-stdin`: at a terminal
the command asks `Link token:` and does not echo what you paste, and from a pipe it reads one line, so the token
is in no process list and no shell history. There is no option that takes it as an argument. The command exits 0
once connected, 2 if the request was declined, not approved in time or interrupted, and 1 for anything else.

**Turn off key expiry for this server's machine, and the hub's.** Tailscale gives every new machine a key that
expires, 180 days later by default, and a machine whose key has expired drops off the tailnet: a server leaves the
hub, and the hub leaves every server. The Connect form says so beside its button, Network → VPN → Tailscale shows
it as a tip while this server's key still expires, and warns two weeks before it does. Turn it off in the Tailscale
admin console (Machines → … → Disable key expiry).

**The hub must be on this server's tailnet.** The address you give must be one machine directly under this
server's own MagicDNS name (`hub.example.ts.net` beside `server.example.ts.net`), never this server's own name,
and the dashboard reaches it only over the tailnet: it never dials a hub at an address outside Tailscale's
range. If tailscaled can be asked, the dashboard also checks that the address belongs to the machine of that
name, shows that machine and its owner before you connect, and remembers it: from then on it sends nothing to
another machine that takes the hub's name (a hub machine deleted and its name reused), and the connection goes
idle until you disconnect and connect again. If the server later moves to another tailnet, the connection
likewise stays stored but goes idle; disconnect and connect to a hub on the new tailnet. **Dashboard settings → Hub** then
reads *Idle* and says why at the top of the page ("The hub's machine changed: …"); it offers no **Sync now**,
and **Disconnect** clears the link here without telling the hub, which this server no longer contacts. While the
link is idle the dashboard offers no link to the hub's address anywhere (not **Open Just Hub**, not a notice's
**Open in Just Hub**): that address may now answer on a machine you did not connect to, so open the hub you trust
by typing its address yourself.

The scope works as for just-dashboard.com, with the table above ("the hub" for "the site"), except that the
default is `maintain`: a hub is yours and on your own network, and keeping servers updated is what it is for.
Change it any time in Settings. The hub also sees a few things just-dashboard.com never does, so it can say what
each server needs. At every scope it sees how many package updates are waiting (and how many are security
updates), whether the host wants a reboot, and how many sign-ins to this dashboard succeeded and failed in the
last day, with the time of the latest failure. These counts carry no names or addresses. Separately,
at every scope, the heartbeat includes the grants of accounts that [opt in to Hub sign-in](#signing-in-from-just-hub).
From `operate` up the hub also sees each certificate's name, days left and issuer, and the fixable critical
and high findings from each deployment's latest image scan. Every command from the hub, run or refused,
is written to the audit log as
`hub:<hub name>` (actions `hub.command.*`), and its destructive actions draw on their own budget. The hub never
opens a connection to the dashboard, with one exception before you connect: it may ask
`GET /api/v1/hub/hello` to find dashboards on the tailnet, which is behind your network allowlist and answers
only whether this server can be connected, never its version or name.

Once connected, the dashboard knows it is one of several:

- the logo at the top of the sidebar becomes this server's own host name, and opens a list of every server on the hub
  with its state (online, late, offline, updating) — pick one to open it in this tab, or Ctrl/Cmd-click for a
  new one — and **Open Just Hub**;
- **Ctrl K** gets a **Servers** scope (`server:`) that finds them and opens them the same way, in a new tab;
- the browser tab's title carries this server's host name, so several dashboard tabs can be told apart (the
  name the hub gives the server appears only in that list, as the hub's);
- the hub's notices appear above your account in the sidebar, as the hub's, and can be dismissed in this
  browser.

All of it comes from this server's own copy of the hub's last reply, so the browser never contacts the hub,
and when the hub is down every dashboard feature keeps working and the list says *Hub unreachable*.
If the browser cannot refresh Dashboard’s copy, the server list says *Not updating* and shows
unknown server states. On **Dashboard settings → Hub**, the last reading stays visible.
Use **Try again** to refresh the page and the server list.

Every account on a linked server can open **Dashboard settings → Hub** or search for **Hub**
with **Ctrl K**. **Activity** shows notices and, for administrators, reports and commands.
Use **My sign-in** to review your own grant or choose **Stop letting Just Hub sign me in**.
Administrators can change the scope and individual permissions under **Permissions**, and inspect
the last report, update policy and keys under **Shared data**. Only administrators see **Sync now**
and the **Disconnect** action in the menu beside the hub name.

**What the hub may do here.** Newer hubs can ask for more than a scope allows: installing system updates,
rebooting, adding and removing SSH keys of this server's users, keeping backups on another of your servers,
testing that backups restore, checking public sites, collecting deployment logs, or copying, moving and deploying apps.
Each is a switch under **What the hub may
do here** on **Dashboard settings → Hub → Permissions**, off until you turn it on, and only an administrator signed in to this dashboard
can turn it on: not an API key, not a session the hub signed you into, not the assistant. Under each switch is
what someone who took over the hub could do with it on; *Add and remove SSH keys of this server's users*
amounts to giving the hub a shell, and says so. With it on, the hub can put one of your public keys on `root` or
on any account people sign in to (never a system account, one without a login shell, or one the dashboard keeps
for itself), take one off, and see which keys each of those accounts has, by fingerprint only. It cannot take off
a key that is an account's last way in over SSH, and every key it adds or removes shows on **Users** and in that
account's activity, by the hub. The hub asks only for what is on, and the scope still applies.
Turning a switch off stops the next request and never undoes what was already done (keys it added stay), and
disconnecting the hub turns every switch off. The section lists only what this dashboard version supports,
and is not shown while it supports none. From `operate` up the hub also sees, for each backup job, where it
writes, whether it is encrypted, how big its newest backup is and how its last restore test went. A restore test
the hub asks for is the one **Verify restore** runs on the job's newest successful backup, and the run shows it
as *Started by Just Hub*. It needs a recovery check on the job, and while another restore test runs here the hub
is told the server is busy.

**Check public sites for the hub** is off by default. Turn it on at `operate` or `maintain` to let
Just Hub 1.4 check a site from this server after two failed checks from the hub. The hub can name
any public HTTP or HTTPS address. The server makes one GET and follows up to five redirects. It
sends no cookies or credentials and stops before connecting if any address is private, loopback,
on the tailnet or otherwise outside the public ranges. The hub sees the outcome, status, time,
redirect count, certificate expiry and whether a requested word appeared in the first MiB. It
can ask to ignore certificate errors. The page itself stays here. Use a public address and word
without secrets, since the audit log records command arguments under `hub.command.site.check`.
A blocked address gives the hub no verdict about the site.

**Sending deployment logs.** With a link at `operate` or higher, turn on *Send this server's deployment
logs to the hub* in **Dashboard settings → Hub → Permissions**. In the hub's Logs setup for this server, choose **Set it up for me**
when offered. This creates the *Just Hub* drain for every project, including future ones. The hub receives
application output and HTTP request records, which can include secrets an app prints. If a manual drain
already uses that name, rename it before setup and check whether it is already sending the same logs.

**Turning the switch off leaves the drain running.** It stops the hub from setting up or removing
the drain and stops the status report. To stop delivery, open **Deployments → Log drains** and pause
or remove the row marked *Managed by Hub*. New setup replaces that drain's token and resumes delivery.
**Disconnect drain** in the hub revokes the token and asks this server to remove the drain while the
switch is on. Disconnecting the hub itself removes its managed drain, even with the switch off.
A drain you added by hand stays until you remove it.

The managed drain sends new records only. It skips earlier logs and anything recorded while paused.
You can still send a test record while paused. Before rolling back to a version older than 0.9.23,
use **Disconnect drain** in Hub and remove any remaining managed row. Older versions cannot send
through it, but it can resume on a later upgrade.

With *Install system updates on this server* on, the hub starts the same upgrade as the **Packages** page.
Open **Package actions → Operations** to follow the job or review its result. The starter is
`hub:<hub name>`, and the upgrade carries on if the dashboard restarts. With *Reboot this server* on, the hub may restart the machine, usually only when an upgrade left a
reboot waiting; the dashboard asks the server's systemd to reboot a few seconds after telling the hub, and says
so in the hub once it is back. It does not reboot while packages are being upgraded, installed or removed, and turning the switch off
in those few seconds stops the reboot. Until the reboot has happened (or failed), the Packages page does not
start an upgrade, install or removal, and says the hub asked for a reboot. A server whose dashboard cannot ask systemd for a reboot tells the hub it
cannot.

**Backup partners.** With *Keep this server's backups on another server, and keep another server's here* on
for both servers, the hub can pair them. The keeper makes an account named `jdpeer-` and the first 8 characters
of the sender's id, which can only use SFTP inside its own folder under `/var/lib/just-dashboard/peers`, and
the sender gets a second copy of the job you chose, named "*job* on *keeper*", that writes there over the
tailnet. That copy is always encrypted and cannot be made otherwise; export this server's backup key from
**Backups** to read it anywhere else. The keeper's **Backups** page lists what it keeps for whom under *Kept
for other servers*, and **System users** shows the account as Just Dashboard's own and does not let it be
edited. Unpairing in the hub removes the copy on the sender, and the account and its SSH rule on the keeper,
with the folder too if you ask; if the hub is gone, **Remove partner** on the keeper's Backups page does the
keeper's half. The keeper's SSH server must read `/etc/ssh/sshd_config.d/*.conf` before its own settings, as
current Debian and Ubuntu do. When the keeper's disk has less than the larger of 2 GiB and 5% free, partners stop
being let in until there is room again, so their backups never fill the disk the dashboard's own data is on;
the keeper's Backups page says so while it lasts. On a server where SELinux enforces, a partner may not be able
to write its folder: pairing then stops at the sender with the error, and nothing is half made.

**Copying and deploying apps from the hub.**

*Copy or move apps between this server and others* lets the hub:

- copy a deployment's definition from one server to another, as **Save as template** would. The copy runs the
  images its definition names, and the definition comes through the hub;
- stop and start a project, stopping every environment that is not a preview. A start undoes only what the
  hub's stop stopped, never what you stopped yourself;
- move an app with its data to a server that keeps this one's backups (below). This gives that server this
  server's backup key, so with backup partners also on, someone who took over the hub and had a machine on your
  tailnet could make it a keeper and then read this server's backups. Which app's data the move restores, and the
  image it runs in, are the hub's to say, so with the switch on at both servers, someone who took over the hub
  could have any volume one backs up to the other restored there, in a container of their choosing. The
  switch says so. An app made from Compose is copied but not moved with its data.

*Deploy apps from the catalogue* lets the hub list the catalogue this version carries, with the templates saved
on this server's **Templates** page, and open a project from one. Blueprints that need host-equivalent access
(privileged, the host's network, the Docker socket, added capabilities, devices or GPUs) are never offered. The hub
never gives a project this dashboard's own address or a domain another project here uses: such a project waits for
you as an unfinished setup.

While either switch is on, each report to the hub lists this server's projects: their names, environments and
domains, whether each could be copied, what data it keeps and which backup jobs cover it. Never a variable or a
secret.

The hub leaves app secrets on their server.

- A copied definition leaves its secret values behind, and the hub cannot fill in an app's secrets.
- When something only a person can give is missing (a secret, a required value, or a check that needs your
  decision), the project is not deployed. It waits as an unfinished setup on this server's **New project**
  page, under its oldest administrator, and the hub links to it. You finish it here.
- A project the hub opens never gets host-equivalent access (a privileged container, the host's network, the
  Docker socket, added capabilities, devices or GPUs). Such a plan waits for you in the same way.

Everything the hub makes is in the audit log as `hub:<hub name>`: the template it kept, the draft, the project
and its runs.

**Checking recovery.** A Hub backup receipt identifies a finished job. It does not
prove that a second server restored the data or that the app passed its health check.
This release supports supervised moves. Verify the backup, check which server can still
write and test the restored app before redirecting traffic. If a move is interrupted,
check both servers before retrying or starting either copy.

**Moving an app with its data.** When this server already keeps another's backups (backup partners, above), the
hub can move one of that server's apps here with its data. This server puts a public key of its own in the
folder it keeps for the other server; the other server encrypts its backup key to it and leaves the result in that
same folder, over the link its backups already use. The hub never carries the key, not even encrypted. The hub
then stops the app on the other server and has it run its backup once more, so nothing the app writes is left
behind. This server keeps the other server's key under **Backups** as an imported key, next to its own (made
first if it had none), adopts that last backup with a copy of its own, opens the project from the app's
definition, writes each volume's backup into the new project's own volume, and deploys it. It writes only into volumes it made for this
move, never into one that was already here, and never under the other server's volume names. An app made from a
Compose file is not moved with its data: the hub still lists it as movable, and the move stops at its first step,
before the app is stopped on its own server. So does the move of a project renamed since its volumes were made,
whose volumes still carry its first name. A Compose app that keeps no data is moved as it is copied. A database the
other server's **Databases** page backs up is not moved: restore its dump from **Backups** into a database you
choose. A database app moved this way keeps the other server's accounts and passwords, which travel inside its
files, while this server generates a new password for it: set the account's password here to the one in the
project's variables before an app connects to it. An app that needs a secret waits as an unfinished setup with its data already in place. The app stays
stopped on the other server; if the move cannot finish, the hub starts it there again. Nothing holds it stopped
meanwhile: a push, a schedule or a person can run it again, and what it writes after the final backup is not
moved, so leave it alone until the move ends. If anyone ran it after the hub stopped it, the hub's undo leaves it
as they left it. The domain is yours to
point at the new server.

Choose **Dashboard settings → Hub → ⋯ → Disconnect**, run `sudo ./scripts/manage.sh hub disconnect`,
or remove the server in the hub.
Disconnecting clears the link here and tells the hub; if the hub cannot be reached the link is cleared anyway,
Settings says the hub was not told, and the hub lists the server until you remove it there. The server keeps its
key, so connecting again shows the same fingerprint. A server removed in the hub forgets its link at its next exchange with the hub, and
**Dashboard settings → Hub** says *Removed in Just Hub* once (as does `hub status`), with the form to connect again.
`JD_HUB_LINK=false` switches the feature off entirely: no discovery answer, no page controls, no command, and a
connection that exists goes quiet.

### Approving a local script for Just Hub

Use this for checks that can report their result with an exit code. Hub can repeat an approved check,
including on a schedule. Keep credentials out of the script and review every program and file it uses.
Approval covers the script and the execution settings. It cannot freeze the contents of other files.

1. On a systemd host, install a plain UTF-8 shell file as root under `/etc/just-dashboard/hub-scripts/`.
   For example, `weekly-check.sh` could contain `test -r /etc/os-release`. The name before `.sh` starts
   with a lowercase letter and uses up to 64 lowercase letters, digits, dots, underscores or dashes.
   Use Unix line endings. Root must own the file and directories and only root may write them.
   Links, empty scripts and files over 64 KiB are refused. Keep at most 32 scripts in the directory.
2. Sign in directly as the original Dashboard administrator. In **Dashboard settings → Hub → Permissions**, check the Hub
   address, select **Maintain** and turn on **Run scripts approved on this server**.
3. Open the file under **Local scripts**. Review the source, execution account, limits and full SHA-256
   digest. Choose **Save**, reopen it, then **Approve**. Repeat on each server. Hub receives only
   the ID and digest. A saved script needs that separate approval before it can run.
4. Select the approved revision in Just Hub. A zero exit code means success. Check the Dashboard
   audit log for the request and result. Output is discarded.

Dashboard runs one script at a time with `/bin/sh` as a temporary unprivileged systemd user. It sets
`PATH=/usr/bin:/bin`, uses a private network and temporary space, hides home directories and makes
the system read-only. A run gets at most 25 minutes, 32 tasks, 256 MiB and half a CPU. If the host
has no systemd manager, Dashboard refuses to launch the script. If Dashboard loses contact with
the manager during a run, it waits for confirmation that the unit has stopped before allowing
another run. It checks again after a restart.

**Revoke** prevents future runs, including queued requests, and leaves the file on disk. Editing or
replacing the file requires another review. Turning off the switch or disconnecting clears all saved
approvals. Dropping below Maintain suspends runs. These changes do not stop a run already started.
Removing the original account leaves no other account able to approve scripts.

### Signing in from Just Hub

Off by default. With `JD_HUB_SIGNIN=true` in this server's `.env`, and sign-in turned on in the hub, opening
this server from the hub can land you here already signed in. Each account decides for itself: in
**Dashboard settings → Hub → My sign-in**, **Let Just Hub sign me in** asks for your password (and your authenticator code, if you
have one) and the hub user who may sign you in. The hub asks for that hub user's own authenticator code first,
and the link it opens works once, for about a minute, from the device that asked.

What it costs: the hub's code stands in for this server's, so anyone who takes over the hub could open a
session as every account that opted in, from a device on your tailnet, with everything that account can do.
That includes the Files page, which reads every file on the server as root (`JD_FILE_ROOTS`, the whole server
unless you narrowed it), passwords and keys included, for every role; an account that may change files can
write any file, and an administrator has the terminal, so for those accounts such a session is as good as
root. A session opened this way says so in your session list and in the audit log (*through Just Hub as* the
hub user), lasts at most two hours, and the dashboard's own forms refuse it API keys, accounts, passwords,
authenticators, passkeys, Linux or database users, database passwords, secret variables, VPN peers, saved
credentials, links and this dashboard's own settings; sign in on the server itself for those.
It ends at once, with any terminal or other live connection it opened, when you turn the choice off, change your password or authenticator, when the hub stops offering your hub user, when the server is
disconnected, when the connection goes quiet (another machine took the hub's name, or its address no longer
passes), and when `JD_HUB_SIGNIN` is found off at a start. While the connection is quiet nobody can be signed
in from the hub, after a restart too, until it is disconnected and connected again. Ending it does not undo
what was done in it.
For each opt-in grant, the heartbeat sends your Dashboard user ID, username and the Hub user you chose.
Your password and authenticator code stay on this server.

## The usage count

An administrator is asked once, on the Overview, whether this server may be counted in the public install
numbers at [just-dashboard.com/stats](https://just-dashboard.com/stats). **Nothing is sent until somebody says
yes.** You can change the answer at any time under **Dashboard settings → Configuration**, which also prints the report
exactly as it is sent.

A server that says yes sends one request a day, and this is all of it:

```json
{"version":"0.8.2","usedToday":true,"usedThisWeek":true}
```

The two flags say whether anybody signed in during the last 24 hours and the last 7 days. There is no ID and no
hostname, so a server cannot be followed from one day to the next, and the number counts servers rather than
people. The site sees the address a request comes from, as any server does; it adds the report to that day's
totals and keeps no address.

`JD_USAGE_PING=false` means nobody is asked and nothing is ever sent, and silences an earlier yes.
`JD_ACCOUNT_LINK=false` does the same.
