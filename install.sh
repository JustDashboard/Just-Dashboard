#!/usr/bin/env bash
#
# One-command setup for Just Dashboard.
#
#   git clone --depth 1 --single-branch --branch main https://github.com/JustDashboard/Just-Dashboard.git
#   cd Just-Dashboard && sudo ./install.sh
#
# It asks a handful of questions, writes .env, builds the stack and leaves you
# with a dashboard you can actually reach. The questions that matter are about
# reachability: this thing is root-equivalent, so where it listens is the most
# consequential decision in the whole install, and the script will not make it
# quietly on your behalf.
#
# Flags (all optional; with none, it asks):
#
#   --profile P        essentials (default), full, or custom with --features
#   --features LIST    comma-separated features for a custom profile
#   --link             link this server to your just-dashboard.com account once it
#                      is running, without asking
#   --no-link          do not link it, and do not ask
#   --link-scope S     what the site may see and do once linked: observe (the
#                      default), operate or maintain
#
# Linking is optional, never blocks the install and never makes it fail: the
# last stage runs `manage.sh link` and carries on whether it is approved, declined
# or the site cannot be reached. JD_ACCOUNT_LINK=false in .env (or in this run's
# environment) removes the question and the flags. The installer handles no key
# or token: it prints what the dashboard prints, and that code is only a pointer.

set -euo pipefail

# ── output ──────────────────────────────────────────────────────────────────

if [ -t 1 ] && [ -z "${NO_COLOR+x}" ] && [ "${TERM:-dumb}" != "dumb" ] && [ "$(tput colors 2>/dev/null || echo 0)" -ge 8 ]; then
	BOLD=$(tput bold); DIM=$(tput dim); RESET=$(tput sgr0)
	BLUE=$(tput setaf 4); GREEN=$(tput setaf 2); YELLOW=$(tput setaf 3); RED=$(tput setaf 1)
else
	BOLD=""; DIM=""; RESET=""; BLUE=""; GREEN=""; YELLOW=""; RED=""
fi

say()  { printf '%s\n' "$*"; }
stage() { printf '\n%s%s[%s/4] %s%s\n' "$BLUE" "$BOLD" "$1" "$2" "$RESET"; }
step() { printf '\n  %s%s%s\n' "$BOLD" "$*" "$RESET"; }
ok()   { printf '  %s[ok]%s %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s[!]%s %s\n' "$YELLOW" "$RESET" "$*"; }
die()  { printf '\n%serror:%s %s\n' "$RED" "$RESET" "$*" >&2; exit 1; }

# Prompts read plain stdin rather than /dev/tty. This script requires a cloned
# repository to run in, so it is never piped from curl — and reading stdin is
# what lets the whole flow be exercised non-interactively in a test.
#
# ask <prompt> <default> -> echoes the answer
ask() {
	local prompt="$1" default="${2:-}" reply
	if [ -n "$default" ]; then
		read -r -p "  $prompt [$default]: " reply || true
		printf '%s' "${reply:-$default}"
	else
		read -r -p "  $prompt: " reply || true
		printf '%s' "$reply"
	fi
}

# yes_no <prompt> <default y|n>
yes_no() {
	local prompt="$1" default="$2" reply
	local hint="y/N"; [ "$default" = "y" ] && hint="Y/n"
	while true; do
		read -r -p "  $prompt [$hint]: " reply || true
		reply="${reply:-$default}"
		case "${reply,,}" in
			y|yes) return 0 ;;
			n|no)  return 1 ;;
			*) say "  please answer y or n" ;;
		esac
	done
}

# account_link_off is true when linking to a just-dashboard.com account is
# switched off for this install: JD_ACCOUNT_LINK=false in the environment of
# this run, or in the .env being kept. Only the values the backend itself reads
# as false count, so the installer and the dashboard cannot disagree.
account_link_off() {
	local v="${JD_ACCOUNT_LINK:-}"
	if [ -z "$v" ] && [ "${KEEP_ENV:-0}" -eq 1 ] && [ -f .env ]; then
		# Compose reads a ` #` after an unquoted value as a comment, so the
		# installer does too; `false # off` is false.
		v="$(grep -E '^JD_ACCOUNT_LINK=' .env | tail -1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//' | tr -d "[:space:]\"'" || true)"
	fi
	case "${v,,}" in 0|f|false) return 0 ;; esac
	return 1
}

# ── preflight ───────────────────────────────────────────────────────────────

# Read rather than repeated, so the installer cannot announce a version this
# checkout is not. Empty if the file moves — a nameless banner beats a wrong one.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd -- "$ROOT"
version="$(sed -n 's/^const Version = "\(.*\)"$/\1/p' backend/internal/version/version.go 2>/dev/null || true)"

# LINK_FLAG is 1 for --link, 0 for --no-link, empty when the question is to be asked.
LINK_FLAG=""
LINK_SCOPE="observe"
PROFILE=""
FEATURES=""
FEATURE_KEYS="deploy databases proxy backups git github network vms remote-desktop excalidraw map assistant"
while [ "$#" -gt 0 ]; do
	case "$1" in
	--help|-h)
		cat <<'EOF'
Just Dashboard · setup

Usage: sudo ./install.sh [--profile essentials|full|custom] [--features LIST]
                         [--link | --no-link] [--link-scope observe|operate|maintain]

Essentials keeps the host shell and skips extra tools. Full includes them.
Custom adds a comma-separated list to Essentials, e.g. --profile custom --features deploy,proxy
Choose from deploy, databases, proxy, backups, git, github, network, vms,
remote-desktop, excalidraw, map and assistant. Existing installs keep their profile.

  1. Prepare the host and required tools
  2. Configure private access and your administrator account
  3. Build and start the Docker Compose stack
  4. Verify startup and show sign-in and terminal commands

Linking this server to a just-dashboard.com account is optional. Without a flag
setup asks (default: no); --link and --no-link answer for unattended runs, and
--link-scope names what the site may see and do (default: observe). Setup
finishes whether or not the link is approved.

Re-running keeps existing configuration by default. Set NO_COLOR=1 for
plain output. Run ./scripts/manage.sh --help for terminal admin tools.
EOF
		exit 0
		;;
	--profile|--features|--profile=*|--features=*)
		option="${1%%=*}"
		if [[ "$1" == *=* ]]; then
			value="${1#*=}"
		else
			[ "$#" -ge 2 ] || die "$option needs a value."
			value="$2"
			shift
		fi
		[ -n "$value" ] || die "$option needs a value."
		if [ "$option" = --profile ]; then
			[ -z "$PROFILE" ] || die "Choose one --profile."
			PROFILE="$value"
		else
			[ -z "$FEATURES" ] || die "Pass --features once."
			FEATURES="$value"
		fi
		;;
	--link)
		[ "$LINK_FLAG" != "0" ] || die "--link and --no-link contradict each other."
		LINK_FLAG=1
		;;
	--no-link)
		[ "$LINK_FLAG" != "1" ] || die "--link and --no-link contradict each other."
		LINK_FLAG=0
		;;
	--link-scope)
		[ "$#" -ge 2 ] || die "--link-scope needs observe, operate or maintain."
		LINK_SCOPE="$2"
		shift
		;;
	--link-scope=*)
		LINK_SCOPE="${1#--link-scope=}"
		;;
	*) die "unknown option; use --help for usage." ;;
	esac
	shift
done
case "$LINK_SCOPE" in
observe|operate|maintain) ;;
*) die "--link-scope must be observe, operate or maintain." ;;
esac

# LINK is whether the last stage links this server; LINK_SUMMARY is the line the
# summary ends on, set only when linking was on the table.
LINK=0
LINK_SUMMARY=""
LINK_LATER="Not linked. Later: sudo ./scripts/manage.sh link, or Settings → Connect"

say ""
say "${BLUE}${BOLD}Just Dashboard${RESET}${version:+  $version}"
say "Setup · private access to your Linux server"
say "${DIM}Prepare host  →  Configure  →  Start stack  →  Ready${RESET}"

[ "$(id -u)" -eq 0 ] || die "run this with sudo — the dashboard manages the host, so setup needs root."
[ -f docker-compose.yml ] || die "run this from inside the cloned repository (docker-compose.yml is not here)."

stage 1 "Prepare the host"

# Before anything is installed or written: can this machine build and run the
# dashboard at all. An architecture the images cannot be built for and a host
# without systemd stop here, in a sentence, instead of minutes into a build
# with an error that names neither. Too little memory or disk is a warning with
# the numbers, said again if the build then fails.
step "This server"
# shellcheck source=scripts/preflight.sh
source scripts/preflight.sh
PREFLIGHT_STOP=""
PREFLIGHT_WARNINGS=""
while IFS=$'\t' read -r kind found; do
	case "$kind" in
	ok) ok "$found" ;;
	warn)
		warn "$found"
		PREFLIGHT_WARNINGS="${PREFLIGHT_WARNINGS:+$PREFLIGHT_WARNINGS }$found"
		;;
	stop) PREFLIGHT_STOP="${PREFLIGHT_STOP:+$PREFLIGHT_STOP }$found" ;;
	esac
done < <(jd_preflight)
[ -z "$PREFLIGHT_STOP" ] || die "$PREFLIGHT_STOP Nothing was installed or changed. Requirements: docs/guides/install.md"

step "Required host tools"
source scripts/install-dependencies.sh
source scripts/dotenv.sh
# shellcheck source=scripts/password.sh
source scripts/password.sh
# shellcheck source=scripts/build-stamp.sh
source scripts/build-stamp.sh
# shellcheck source=scripts/prebuilt-images.sh
source scripts/prebuilt-images.sh
# A kept .env may be restored later. Read just the profile, without sourcing
# either file or moving the recovery questions ahead of their safeguards.
if [ -n "$FEATURES" ] && [ "$PROFILE" != custom ]; then
	die "--features requires --profile custom."
fi
profile_file=.env
if [ ! -f "$profile_file" ]; then
	profile_file=/var/lib/just-dashboard/install.env
fi
if [ -f "$profile_file" ]; then
	saved="$(sed -n 's/^JD_INSTALL_PROFILE=//p' "$profile_file" | tail -1)"
	saved="${saved:-full}"
	if [ -n "$PROFILE" ] && [ "$PROFILE${FEATURES:+:$FEATURES}" != "$saved" ]; then
		die "This install already has a profile. Omit --profile and use Settings → Features after signing in."
	fi
	PROFILE="${saved%%:*}"
	FEATURES=""
	if [[ "$saved" == *:* ]]; then FEATURES="${saved#*:}"; fi
elif [ -z "$PROFILE" ]; then
	if [ -s /var/lib/just-dashboard/vpsd.db ] || [ -s /var/lib/vps-dashboard/vpsd.db ]; then
		PROFILE=full
	elif [ -t 0 ]; then
		step "Choose a setup"
		say "  1  Essentials (recommended)  Server, Docker, files, terminal and security"
		say "  2  Full                      All pages, extra host tools and zsh"
		say "  3  Custom                    Essentials plus the features you choose"
		case "$(ask "Setup" 1)" in
			1|essentials) PROFILE=essentials ;;
			2|full) PROFILE=full ;;
			3|custom) PROFILE=custom ;;
			*) die "Choose 1, 2 or 3." ;;
		esac
	else
		# Keep the answer order of existing piped installations.
		PROFILE=essentials
	fi
fi

case "$PROFILE" in
	essentials|full) [ -z "$FEATURES" ] || die "--features requires --profile custom." ;;
	custom)
		if [ -z "$FEATURES" ] && [ -t 0 ]; then
			say "  Available features: $FEATURE_KEYS"
			FEATURES="$(ask "Add features (comma-separated)" "")"
		fi
		[[ "$FEATURES" =~ ^[a-z-]+(,[a-z-]+)*$ ]] || die "Custom needs --features with a comma-separated list."
		IFS=, read -ra choices <<< "$FEATURES"
		seen=","
		for choice in "${choices[@]}"; do
			[[ "$seen" != *",$choice,"* ]] || die "Pass each feature once."
			seen+="$choice,"
			[[ " $FEATURE_KEYS " == *" $choice "* ]] || die "Unknown feature. Choose from $FEATURE_KEYS."
		done
		;;
	*) die "--profile must be essentials, full or custom." ;;
esac
INSTALL_PROFILE="$PROFILE${FEATURES:+:$FEATURES}"
ok "Installation profile: $INSTALL_PROFILE"

jd_install_dependencies "$INSTALL_PROFILE" || die "Required host tools could not be provisioned. See the package-manager error above; re-run setup after resolving it."
step "Dashboard host tools"
if jd_install_host_tools "$INSTALL_PROFILE"; then
	ok "Host tools for $PROFILE are ready"
else
	warn "Some host tools could not be installed (named above). Re-run setup to try again."
fi

step "Docker and Compose"

need_docker=0
if command -v docker >/dev/null 2>&1; then
	ok "docker $(docker --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1)"
else
	warn "docker is not installed"
	need_docker=1
fi

if docker compose version >/dev/null 2>&1; then
	COMPOSE="docker compose"
	ok "docker compose plugin"
elif command -v docker-compose >/dev/null 2>&1; then
	COMPOSE="docker-compose"
	ok "docker-compose (v1)"
else
	[ "$need_docker" -eq 0 ] && warn "docker compose is not installed"
	need_docker=1
	COMPOSE="docker compose"
fi

ok "curl, openssl and certbot are ready"

if [ "$need_docker" -eq 1 ]; then
	say ""
	if yes_no "Install Docker now from $(jd_docker_source)?" y; then
		step "Installing Docker"
		jd_install_docker || die "Docker could not be installed; the reason is above. Install Docker Engine with its Compose and Buildx plugins and run this again."
		COMPOSE="docker compose"
		ok "docker $(docker --version | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1) with compose $(docker compose version --short 2>/dev/null)"
	else
		die "Docker is required. Install it and re-run this script."
	fi
fi

# ── upgrading from VPS Dashboard ────────────────────────────────────────────

stage 2 "Configure the dashboard"

# The project was called VPS Dashboard, its settings were prefixed VPSD_ and it
# kept its state under /var/lib/vps-dashboard. Compose now names the new paths
# outright, so an install that predates the rename has to be moved across
# before the stack is rebuilt — otherwise it comes up against an empty database
# and bootstraps a second admin over a perfectly good one.

if [ -f .env ] && grep -q '^VPSD_' .env; then
	step "Migrating settings from the old VPSD_ prefix"
	install -m 600 .env ".env.backup.$(date +%s)"
	sed -i 's/^VPSD_/JD_/' .env
	sed -i 's|/var/lib/vps-dashboard|/var/lib/just-dashboard|g; s|/var/backups/vps-dashboard|/var/backups/just-dashboard|g' .env
	ok ".env now uses JD_* (a backup of the old one is alongside it)"
fi

for pair in "/var/lib/vps-dashboard /var/lib/just-dashboard" "/var/backups/vps-dashboard /var/backups/just-dashboard"; do
	set -- $pair
	if [ -d "$1" ] && [ ! -d "$2" ]; then
		step "Moving $1 to $2"
		mv "$1" "$2"
		ok "moved — this is your database and your archives, so it is a move, not a copy"
	fi
done

if docker compose ls --all 2>/dev/null | grep -q '^vps-dashboard'; then
	step "Retiring the old vps-dashboard compose project"
	# The project is named in docker-compose.yml, so a rename leaves the old
	# containers running and holding the ports the new ones want.
	docker compose -p vps-dashboard down --remove-orphans >/dev/null 2>&1 || true
	ok "old stack stopped"
fi

# ── a kept uninstall ────────────────────────────────────────────────────────

# Uninstalling from Configuration and keeping the data leaves a copy of the
# .env beside it, because the key in it is the only thing that can read the
# secrets that data holds — and a fresh clone has no .env at all. Restoring it
# is the whole difference between a reinstall that picks up where the last one
# left off and one that cannot open its own database's credentials.
KEPT_ENV=/var/lib/just-dashboard/install.env
RESTORED_ENV=0
if [ -e /var/lib/just-dashboard/master-key.pending ] || [ -L /var/lib/just-dashboard/master-key.pending ]; then
	die "Finish the interrupted key change with sudo ./scripts/manage.sh rotate-master-key before reinstalling."
fi
if [ ! -f .env ] && [ -f "$KEPT_ENV" ]; then
	step "Settings kept by an earlier uninstall"
	say "  $KEPT_ENV holds the key the kept data is sealed with."
	if yes_no "Restore them and pick up where that install left off?" y; then
		install -m 600 "$KEPT_ENV" .env
		RESTORED_ENV=1
		ok ".env restored; the dashboard removes the kept copy once it is running on it"
	else
		warn "A replacement key cannot open the stored secrets. A rotated store will refuse to start."
		warn "If you have rotated the key, restore the matching .env before continuing."
	fi
fi

# ── existing install ────────────────────────────────────────────────────────

if [ "$RESTORED_ENV" -eq 1 ]; then
	KEEP_ENV=1
elif [ -f .env ]; then
	step "An .env already exists"
	warn "It holds JD_MASTER_KEY, which encrypts your stored secrets."
	warn "Replacing it makes every stored TOTP seed, database password and"
	warn "backup credential unreadable. A store that has been through key rotation"
	warn "will refuse to start without its matching key."
	say ""
	if yes_no "Keep the existing .env and just rebuild?" y; then
		KEEP_ENV=1
	else
		yes_no "${RED}Really overwrite it?${RESET} Existing secrets become unrecoverable" n \
			|| die "nothing changed."
		install -m 600 .env ".env.backup.$(date +%s)"
		ok "old .env backed up alongside"
		KEEP_ENV=0
	fi
else
	KEEP_ENV=0
fi

# ── data an earlier install left without its key ────────────────────────────

# The data directory outlives a checkout: an install removed by hand, or a
# fresh clone after the old one was deleted, leaves the store behind with no
# .env and no kept copy of one. Writing a new key over it is what turned every
# saved connection into "cannot be opened". The old key is asked for here,
# while it can still be used; a run without it says what will and will not
# come back, so the red rows are not the first anybody hears of it.
EARLIER_KEY=""
if [ "$KEEP_ENV" -eq 0 ] && [ ! -f "$KEPT_ENV" ] && [ -s /var/lib/just-dashboard/vpsd.db ]; then
	step "Data from an earlier install"
	say "  /var/lib/just-dashboard holds that install's accounts, connections and settings."
	say "  Its stored secrets were sealed with that install's JD_MASTER_KEY, and there is"
	say "  no .env here with it."
	say ""
	if yes_no "Do you have the earlier JD_MASTER_KEY to paste?" n; then
		while true; do
			read -r -s -p "  JD_MASTER_KEY (64 hex characters, not echoed): " EARLIER_KEY || true
			say ""
			EARLIER_KEY="$(printf '%s' "$EARLIER_KEY" | tr -d '[:space:]')"
			EARLIER_KEY="${EARLIER_KEY#JD_MASTER_KEY=}"
			if [[ "$EARLIER_KEY" =~ ^[0-9a-fA-F]{64}$ ]]; then
				ok "the earlier key is used, so what it sealed opens again"
				break
			fi
			EARLIER_KEY=""
			warn "that is not 64 hex characters"
			yes_no "Try again?" y || break
		done
	fi
	if [ -z "$EARLIER_KEY" ]; then
		warn "A rotated store will refuse to start without its matching key. Restore that key first."
		warn "Continuing with a new key. With an unrotated store, databases found in containers and servers that need"
		warn "no password, reconnect by themselves. Other database passwords, deploy variables"
		warn "and backup credentials have to be entered again, and an account with two-factor"
		warn "signs in with one of its recovery codes and sets its authenticator up again."
	fi
fi

# ── reachability ────────────────────────────────────────────────────────────

if [ "$KEEP_ENV" -eq 0 ]; then

step "How will you reach the dashboard?"
say ""
say "  A signed-in administrator has root access to this server."
say "  Choose a private connection; both options keep it off the public internet."
say ""

# The proxy binds loopback in every configuration, so the allowlist has to
# admit it in every configuration too — otherwise the tunnel reaches Caddy and
# then dies at the backend's perimeter check.
LOOPBACK="127.0.0.1/32,::1/128"

# tailscale_hostname prints this machine's MagicDNS name, or nothing.
#
# --json is the stable place to read it from; the same field taken from the
# human output would depend on column alignment. Self comes before Peer in that
# document, so the first DNSName is this machine's. The trailing dot is
# stripped because it is a DNS-correct FQDN and nobody types one into a browser.
tailscale_hostname() {
	tailscale status --json 2>/dev/null |
		sed -n 's/.*"DNSName": *"\([^"]*\)".*/\1/p' | head -1 | sed 's/\.$//' || true
}

TS_IP=""
TS_NAME=""
if command -v tailscale >/dev/null 2>&1; then
	TS_IP="$(tailscale ip -4 2>/dev/null | head -1 || true)"
	TS_NAME="$(tailscale_hostname)"
fi

say "  ${BOLD}1${RESET}) ${GREEN}Tailscale${RESET} ${BOLD}— recommended${RESET}${TS_IP:+  ${GREEN}already connected: $TS_IP${RESET}}"
say "     Connect from devices on your tailnet. Setup can install it for you."
say "     Enable tailnet HTTPS for a trusted browser certificate."
say ""
say "  ${BOLD}2${RESET}) SSH tunnel"
say "     Use your existing SSH connection. Keep the tunnel open while browsing."
say "     The dashboard listens on localhost; SSH encrypts the connection."
say ""

CHOICE="$(ask "Choose 1 or 2" 1)"

case "$CHOICE" in
1)
	if [ -z "$TS_IP" ]; then
		if command -v tailscale >/dev/null 2>&1; then
			warn "tailscale is installed but this machine is not on a tailnet."
		else
			warn "tailscale is not installed."
		fi
		if yes_no "Install and connect Tailscale now?" y; then
			command -v tailscale >/dev/null 2>&1 || curl -fsSL https://tailscale.com/install.sh | sh
			say ""
			say "  ${BOLD}Tailscale will print a URL. Open it to authorise this machine.${RESET}"
			say ""
			tailscale up || warn "tailscale up did not complete"
			TS_IP="$(tailscale ip -4 2>/dev/null | head -1 || true)"
			[ -n "$TS_IP" ] && ok "connected as $TS_IP"
		fi
	fi
	if [ -z "$TS_IP" ]; then
		warn "Tailscale is not available; falling back to an SSH tunnel."
		warn "You can switch later from the dashboard's own settings page."
		SITE="localhost"
		BIND=""
		TLS_MODE="off"
		CIDRS="$LOOPBACK"
		ACCESS_KIND="tunnel"
	else
		TS_NAME="$(tailscale_hostname)"
		BIND="$TS_IP"
		CIDRS="100.64.0.0/10,$LOOPBACK"
		ACCESS_KIND="tailscale"
		# A certificate is worth trying for before anything else is decided:
		# it is the difference between an address the browser trusts and one it
		# complains about every time, and the failure is entirely recoverable.
		if [ -n "$TS_NAME" ]; then
			step "Asking Tailscale for a certificate"
			say "  ${DIM}A real Let's Encrypt certificate for $TS_NAME, issued through your${RESET}"
			say "  ${DIM}tailnet. It needs HTTPS turned on for the tailnet — one switch in the${RESET}"
			say "  ${DIM}admin console, under DNS.${RESET}"
			say ""
			mkdir -p /var/lib/just-dashboard/certs
			if tailscale cert \
				--cert-file /var/lib/just-dashboard/certs/site.crt \
				--key-file /var/lib/just-dashboard/certs/site.key \
				"$TS_NAME" >/dev/null 2>&1; then
				chmod 0644 /var/lib/just-dashboard/certs/site.crt
				chmod 0640 /var/lib/just-dashboard/certs/site.key
				SITE="$TS_NAME"
				TLS_MODE="tailscale"
				ok "certificate issued — the browser will show a normal padlock"
			else
				SITE="$TS_NAME"
				TLS_MODE="internal"
				warn "Tailscale would not issue a certificate for $TS_NAME."
				warn "That is almost always HTTPS being off for the tailnet: turn it on at"
				warn "https://login.tailscale.com/admin/dns and re-run this, or switch it on"
				warn "later from the dashboard's own settings page."
				warn "Until then the dashboard uses its own CA and the browser warns once."
			fi
		else
			SITE="$TS_IP"
			TLS_MODE="internal"
			warn "This machine has no MagicDNS name, so a trusted certificate is not"
			warn "possible; using the tailnet address with the dashboard's own CA."
		fi
	fi
	;;
2)
	SITE="localhost"
	BIND=""
	# Plain HTTP on loopback, deliberately. The tunnel is already encrypted
	# and authenticated, and http://localhost is a secure context in every
	# browser — so this is the one configuration with no warning to click
	# through and no certificate to explain.
	TLS_MODE="off"
	CIDRS="$LOOPBACK"
	ACCESS_KIND="tunnel"
	;;
*)
	die "pick 1 or 2."
	;;
esac

# ── account and behaviour ───────────────────────────────────────────────────

step "First administrator account"

ADMIN_USER="$(ask "Username" admin)"

GENERATED_PW=0
if yes_no "Generate a strong password for it?" y; then
	# 24 characters from a mixed alphabet, then a guaranteed one of each class
	# so it always satisfies the server's own strength rule.
	ADMIN_PW="$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-20)Aa1!"
	GENERATED_PW=1
else
	while true; do
		read -r -s -p "  Password (min 12 chars, mixing 3 of upper/lower/digit/symbol): " ADMIN_PW; echo
		read -r -s -p "  Confirm: " ADMIN_PW2; echo
		[ "$ADMIN_PW" = "$ADMIN_PW2" ] || { warn "they do not match"; continue; }
		PW_PROBLEM="$(jd_password_problem "$ADMIN_PW")" || { warn "$PW_PROBLEM"; continue; }
		break
	done
fi

step "Behaviour"

TERMINAL=true
yes_no "Enable the web terminal? (a real shell with this process's privileges)" y || TERMINAL=false

# Two-factor is offered to every account and demanded of none by default.
#
# It used to be compulsory, and on a dashboard reachable only over a tailnet or
# an ssh tunnel that was a decision made on the operator's behalf rather than
# with them: the network is already authenticated, and the first ninety seconds
# of the product were an authenticator app you could not skip. Enrolment is one
# button on the account page whenever you want it, and an account that has
# enrolled is always asked for its code whatever this says.
REQUIRE_2FA=false
yes_no "Require an authenticator app for every account? (you can enrol later either way)" n && REQUIRE_2FA=true

# Linking to a just-dashboard.com account is optional, and the answer is No
# unless given. It only decides whether the last stage runs the link command:
# the install finishes whatever the site says. JD_ACCOUNT_LINK=false removes the
# question altogether, and is written into the new .env so the choice outlives
# this shell.
ACCOUNT_LINK_ENV=""
if account_link_off; then
	if [ "$LINK_FLAG" = "1" ]; then
		warn "--link ignored: JD_ACCOUNT_LINK=false switches linking off."
	fi
	ACCOUNT_LINK_ENV="# Whether this server may be linked to a just-dashboard.com account at all.
JD_ACCOUNT_LINK=false"
else
	LINK_SUMMARY="$LINK_LATER"
	if [ "$LINK_FLAG" = "1" ]; then
		LINK=1
	elif [ -z "$LINK_FLAG" ]; then
		if yes_no "Link this server to your just-dashboard.com account? (see its status and reach it from the site; optional)" n; then
			LINK=1
		fi
	fi
fi

# ── ports ───────────────────────────────────────────────────────────────────
#
# Only one of these three is ever typed by a person: JD_PORT, the one in the
# URL. The other two are internal — the frontend and the backend are bound to
# loopback and reached only by the proxy — and they used to default to 3000 and
# 8080, which are the two most contested numbers on a Linux server. 3000 in
# particular is every Node app ever started, so a machine that already uses it
# is the normal case rather than the exotic one.
#
# It mattered more than a collision usually does because of *how* it failed.
# Only the frontend and backend would refuse to bind; the proxy in front of
# them comes up perfectly clean and forwards to whatever already holds the
# port — so the operator opens the dashboard, gets somebody else's application
# over the dashboard's own certificate, and has nothing anywhere that says why.
#
# So the two internal ports are now picked at random from the high range, out
# of the way of anything an operator would deliberately run, and checked free
# before they are written. The one port a person has to remember keeps its
# memorable default and only moves if something is already there.

step "Ports"

port_taken() {
	if command -v ss >/dev/null 2>&1; then
		ss -lntH "sport = :$1" 2>/dev/null | grep -q . && return 0
	elif command -v lsof >/dev/null 2>&1; then
		lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1 && return 0
	fi
	return 1
}

# Reserve choices across the three services before any container is started.
PICKED=""
ALLOCATED_PORTS=" "
pick_port() {
 local want="$1" name="$2" p="$1" tries=0
 while port_taken "$p" || [[ "$ALLOCATED_PORTS" == *" $p "* ]]; do
  tries=$((tries + 1))
  [ "$tries" -ge 64512 ] && die "no available dashboard port remains for $name"
  p=$((1024 + (p - 1024 + 1) % 64512))
 done
 if [ "$p" != "$want" ]; then warn "$name: $want is in use; using $p instead"; else ok "$name: $p"; fi
 PICKED="$p"
 ALLOCATED_PORTS="$ALLOCATED_PORTS$p "
}
random_port() { pick_port "$((20000 + RANDOM % 40000))" "$1"; }

pick_port 8443 "dashboard (the port you connect to)"; JD_PORT="$PICKED"
random_port "backend API (internal)";                 JD_BACKEND_PORT="$PICKED"
random_port "frontend (internal)";                    JD_FRONTEND_PORT="$PICKED"

# ── write .env ──────────────────────────────────────────────────────────────

step "Writing configuration"

MASTER_KEY="${EARLIER_KEY:-$(openssl rand -hex 32)}"

umask 077
cat > .env <<EOF
# Written by install.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ).
# This file contains secrets. Keep it at mode 600 and never commit it.

# Initial workspace and host tool selection. Settings → Features can override
# the defaults for new accounts without changing existing workspaces.
JD_INSTALL_PROFILE=$INSTALL_PROFILE

# Encrypts TOTP seeds, database connection strings, deploy env vars and backup
# credentials at rest. Losing it loses every stored secret.
JD_MASTER_KEY=$MASTER_KEY

# The single address the stack answers on, and the name on its certificate.
JD_SITE=$SITE

# The interface it listens on, when that is not the same string as the address
# above. Blank in every configuration but Tailscale, where the certificate is
# issued to a MagicDNS name and the socket is opened on the tailnet IP behind
# it — the proxy container resolves names through Docker's resolver rather than
# the host's, so it must not be asked to resolve that name itself.
JD_BIND=$BIND

# How the connection is trusted:
#
#   tailscale  a real, publicly trusted certificate from your tailnet. No
#              browser warning. Renewed automatically by the dashboard.
#   internal   Caddy's own CA. Encrypted, but the browser says "not secure"
#              because nothing off this machine has heard of the issuer.
#   off        plain HTTP, loopback only. The ssh tunnel is already the
#              encryption, and browsers treat http://localhost as secure, so
#              this is the configuration with nothing to click through.
JD_TLS=$TLS_MODE

# The port you connect to, and the two behind it. The dashboard port keeps a
# memorable default and moves only if something already holds it. The other two
# are internal, reached only by the proxy over loopback, and are picked at
# random from the high range: their old defaults (3000 and 8080) collide on a
# great many servers, and the collision used to surface as the dashboard
# proxying you to somebody else's application.
JD_PORT=$JD_PORT
JD_BACKEND_PORT=$JD_BACKEND_PORT
JD_FRONTEND_PORT=$JD_FRONTEND_PORT

# Checked before authentication: an address outside this list cannot even
# reach the login handler.
JD_ALLOWED_CIDRS=$CIDRS
JD_TRUSTED_PROXIES=127.0.0.1/32
JD_ALLOWED_ORIGINS=

JD_TERMINAL_ENABLED=$TERMINAL

# Whether an account with no authenticator may sign in. An account that has
# enrolled one is always asked for its code, whatever this says.
JD_REQUIRE_2FA=$REQUIRE_2FA
$ACCOUNT_LINK_ENV

# Used once, to create the first account. The installer removes the password
# from this file as soon as the dashboard has answered.
JD_BOOTSTRAP_USER=$(jd_dotenv_literal "$ADMIN_USER")
JD_BOOTSTRAP_PASSWORD=$(jd_dotenv_literal "$ADMIN_PW")

JD_COMPOSE_ROOTS=/opt,/srv,/home
JD_GIT_ROOTS=/opt,/srv,/home,/root
JD_DEPLOY_ROOTS=/opt,/srv,/home,/root
JD_LOG_ROOTS=/var/log
JD_FILE_ROOTS=/
JD_BACKUP_DIR=/var/backups/just-dashboard
JD_LOG_LEVEL=info
EOF
chmod 600 .env
ok ".env written (mode 600)"

fi  # KEEP_ENV

# ── settings an older .env has never heard of ───────────────────────────────
#
# A re-run that keeps an existing .env skipped the port checks entirely, which
# left the one case that most needs them unserved: an install made before the
# ports were settings at all, on a machine that has since started using 3000
# for something else. That operator had to be told to hand-edit .env, which is
# not a fix, it is a workaround with a person in the middle of it.
#
# So the same checks run here, and the file is amended rather than rewritten:
# a variable missing from an older .env is appended, and one whose port is now
# held by something else is rewritten to a free one. A port that is merely
# non-default is left exactly as it is — it was a deliberate choice, and this
# is not the place to second-guess it.
if [ "$KEEP_ENV" -eq 1 ]; then
	# The freshly built backend fills missing port values and reconciles
	# existing owners immediately before startup below.

	# Settings that did not exist when this .env was written.
	#
	# Two of them are filled in with the behaviour the install already had, so a
	# re-run never changes how a working dashboard behaves: JD_TLS=internal is
	# what every install before this one did, and an empty JD_BIND means the
	# proxy binds exactly what it bound yesterday.
	#
	# The third is not that kind of setting. Two-factor used to be compulsory
	# and is now a policy whose default is *optional*, so an upgrade changes it
	# unless somebody decides otherwise — and a security setting that changes
	# under an operator without being mentioned is the thing this whole block
	# exists to avoid. It is asked rather than assumed, and the answer is
	# written down, so this install and one upgraded by `docker compose up`
	# differ only where the operator said they should.
	step "Settings this .env predates"

	fill_env() {
		local var="$1" value="$2" note="$3"
		if grep -qE "^$var=" .env; then
			return
		fi
		printf '%s=%s\n' "$var" "$value" >> .env
		ok "$var=$value  ${DIM}($note)${RESET}"
	}

	fill_env JD_TLS internal "how the connection is trusted; the settings page can change it"
	fill_env JD_BIND "" "the interface to listen on, when it differs from JD_SITE"

	if ! grep -qE '^JD_REQUIRE_2FA=' .env; then
		say ""
		say "  ${BOLD}Two-factor is no longer compulsory by default.${RESET}"
		say "  ${DIM}An account that has enrolled an authenticator is still asked for its${RESET}"
		say "  ${DIM}code at every sign-in — that does not change. What changes is whether${RESET}"
		say "  ${DIM}an account with no authenticator can sign in at all. Your install has${RESET}"
		say "  ${DIM}required one until now.${RESET}"
		say ""
		KEEP_REQUIRE_2FA=false
		yes_no "Keep requiring an authenticator for every account?" n && KEEP_REQUIRE_2FA=true
		printf 'JD_REQUIRE_2FA=%s\n' "$KEEP_REQUIRE_2FA" >> .env
		ok "JD_REQUIRE_2FA=$KEEP_REQUIRE_2FA"
	fi
fi

# ── linking, on a re-run ────────────────────────────────────────────────────
#
# The question is for a new install: one that has been running may be linked
# already, and asking again would suggest it is not. --link is the way to link
# on a re-run from here; otherwise a line says how to later.
if [ "$KEEP_ENV" -eq 1 ]; then
	if account_link_off; then
		if [ "$LINK_FLAG" = "1" ]; then
			warn "--link ignored: JD_ACCOUNT_LINK=false switches linking off."
		fi
	elif [ "$LINK_FLAG" = "1" ]; then
		LINK=1
		LINK_SUMMARY="$LINK_LATER"
	elif [ -z "$LINK_FLAG" ]; then
		say ""
		say "  ${DIM}Linking this server to a just-dashboard.com account is optional:${RESET}"
		say "  ${DIM}sudo ./scripts/manage.sh link, or Settings → Connect.${RESET}"
	fi
fi

# ── web terminal shell ──────────────────────────────────────────────────────
#
# The terminal runs a real shell on the host, so whatever it can do at the
# prompt is whatever the host's shell can do. Out of the box that is bash with
# Tab completion. What people miss from a fresh server is the grey ghost text
# that finishes a command from history, and that is zsh with two packaged
# plugins — so they are installed here, and the dashboard is pointed at zsh
# for its terminal only. ssh keeps the account's login shell exactly as chsh
# left it: JD_TERMINAL_SHELL overrides the shell the *dashboard* opens, and
# blanking it in .env goes back to honouring chsh.
#
# On a re-run this is an upgrade to how a working terminal behaves, so it is
# asked rather than assumed, and a .env that already names a shell — even an
# empty one — is a decision that stands.
TERMINAL_ON="$(grep -E '^JD_TERMINAL_ENABLED=' .env 2>/dev/null | cut -d= -f2- | tr -d '[:space:]' || true)"
if [ "$PROFILE" = full ] && [ "${TERMINAL_ON:-true}" != "false" ]; then
	WANT_ZSH=1
	if [ "$KEEP_ENV" -eq 1 ]; then
		if grep -qE '^JD_TERMINAL_SHELL=' .env; then
			WANT_ZSH=0
		else
			step "Web terminal"
			say "  ${DIM}The terminal can open zsh with inline history suggestions and command${RESET}"
			say "  ${DIM}colouring. ssh keeps using the account's own shell either way.${RESET}"
			say ""
			yes_no "Use zsh with history suggestions in the web terminal?" y || WANT_ZSH=0
		fi
	fi
	if [ "$WANT_ZSH" -eq 1 ]; then
		step "Setting up the web terminal's shell"
		if jd_install_terminal_extras; then
			ZSH_BIN="$(command -v zsh)"
			printf '\n# The shell the web terminal opens. ssh still uses the account'"'"'s own login\n# shell; leave this empty to honour chsh in the terminal as well.\nJD_TERMINAL_SHELL=%s\n' "$ZSH_BIN" >> .env
			ok "zsh with history suggestions and command colouring ($ZSH_BIN)"
		else
			warn "zsh and its plugins could not be installed; the terminal opens the account's own shell."
			warn "Install zsh, zsh-autosuggestions and zsh-syntax-highlighting by hand and set"
			warn "JD_TERMINAL_SHELL in .env to the zsh path to get suggestions later."
		fi
	fi
fi

# ── build and start ─────────────────────────────────────────────────────────

stage 3 "Build and start"

# Clipboard images cross from the backend container into a host-side shell.
# The shared root therefore has to be owned by the root-running backend: it
# deliberately refuses a directory a local account could replace underneath
# it. Compose normally creates a missing bind source as root, but an existing
# directory keeps its old owner, which left image paste returning HTTP 500 on
# installs where the operator had created this path first.
CLIPBOARD_ROOT=/tmp/just-dashboard
if [ ! -e "$CLIPBOARD_ROOT" ] && [ ! -L "$CLIPBOARD_ROOT" ]; then
	mkdir --mode=0711 "$CLIPBOARD_ROOT"
fi
if [ ! -d "$CLIPBOARD_ROOT" ] || [ -L "$CLIPBOARD_ROOT" ]; then
	die "$CLIPBOARD_ROOT must be a real directory, not a file or symlink."
fi
# Do not follow an object swapped in by the current owner. Once the real
# directory is root-owned, /tmp's sticky bit prevents that owner replacing it.
chown --no-dereference root:root "$CLIPBOARD_ROOT"
if [ ! -d "$CLIPBOARD_ROOT" ] || [ -L "$CLIPBOARD_ROOT" ]; then
	die "$CLIPBOARD_ROOT changed while its ownership was being secured."
fi
chmod 0711 "$CLIPBOARD_ROOT"

# A half-configured dpkg state — almost always an interrupted docker-ce
# upgrade, whose postinst restarts the daemon — breaks everything after it in
# a confusing way: every apt invocation fails with "dpkg was interrupted",
# and finishing it later restarts dockerd mid-build, which surfaces as
# `failed to receive status: ... EOF` from BuildKit, or drops the running
# dashboard for a minute. Fail fast here instead of 100s into the build.
if command -v dpkg >/dev/null 2>&1 && dpkg --audit 2>/dev/null | grep -q .; then
	step "Package manager needs attention"
	dpkg --audit 2>/dev/null | sed 's/^/  /'
	die "dpkg reports half-configured packages. Finish them first with 'sudo dpkg --configure -a' (it restarts Docker, so the dashboard drops for a couple of minutes — run it from SSH, not the web terminal), then re-run this script."
fi

step "Preparing and starting the stack"
if jd_prebuilt_images; then
	ok "Using the signed release's images."
else
	say "  ${DIM}Prebuilt images are unavailable or disabled for this checkout. Compiling locally may take a few minutes.${RESET}"

	# One image at a time. Compose builds every service at once, so the two
	# compilers peak together: between 2.5 and 3 GB for the frontend and more than
	# 1 GB for the backend. In turn they need only the larger of the two, which is
	# what decides how small a server can install this. If the services cannot be
	# listed, the single build below fails exactly as it always did.
	#
	# A checkout that is not on a release's own commit (a patch branch, a fork, a
	# clone with commits of its own) is built with that commit stamped in, so the
	# Version page and `jd version` say 0.8.5+98c9349 where a release says 0.8.5.
	build_args=()
	build_commit="$(jd_build_commit .)"
	if [ -n "$build_commit" ]; then
		build_args=(--build-arg "JD_COMMIT=$build_commit")
		say "  ${DIM}This checkout is not a release: the build is stamped with commit $build_commit.${RESET}"
	fi
	build_failed() {
		[ -z "$PREFLIGHT_WARNINGS" ] ||
			die "The build failed, and this server is below what building needs: $PREFLIGHT_WARNINGS Fix that and run this again; nothing has been started."
		die "The build failed; the reason is above. Fix it and run this again; nothing has been started."
	}
	if services=$($COMPOSE config --services) && [ -n "$services" ]; then
		for service in $services; do
			$COMPOSE build ${build_args[@]+"${build_args[@]}"} "$service" || build_failed
		done
	else
		$COMPOSE build ${build_args[@]+"${build_args[@]}"} || build_failed
	fi
fi
# Use the new backend so installs and in-app lifecycle operations
# share port ownership detection and update every consumer through .env.
# Carry the same Compose selectors as the host build into the startup helper.
docker run --rm --network host --pid host \
  -e COMPOSE_FILE -e COMPOSE_PROJECT_NAME -e COMPOSE_ENV_FILES \
  -e COMPOSE_PATH_SEPARATOR -e COMPOSE_PROFILES -e COMPOSE_DISABLE_ENV_FILE \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -v "$PWD:$PWD" \
  just-dashboard-backend:latest -prepare-ports "$PWD" -start-stack

# The jd command line was built into the backend's image beside the dashboard.
# It goes where a shell finds it, so deploying from this server is `jd deploy`;
# the dashboard keeps it current after an update. A failure here leaves the
# dashboard as installed and says how to try again.
step "Installing the jd command"
CLI_TMP="$(mktemp)"
if docker run --rm --entrypoint cat just-dashboard-backend:latest /usr/local/bin/jd >"$CLI_TMP" 2>/dev/null &&
	[ -s "$CLI_TMP" ] && install -D -m 0755 "$CLI_TMP" /usr/local/bin/jd; then
	ok "jd is at /usr/local/bin/jd"
else
	warn "jd was not installed; sudo ./scripts/manage.sh install-cli tries again"
fi
rm -f "$CLI_TMP"

stage 4 "Verify startup"
step "Waiting for the dashboard to answer"

# Read back rather than reused from above: a re-run that keeps an existing
# .env never entered the block that chose them, and printing the defaults at
# an install that is not using the defaults is how somebody ends up tunnelling
# to the wrong port and concluding the dashboard is broken.
# The `|| true` is load-bearing under `set -euo pipefail`: grep exits non-zero
# when the variable is absent, pipefail promotes that to the pipeline's status,
# and a bare assignment consuming it aborts the script. Absent is the normal
# case on an .env written before these variables existed — which is precisely
# the install being re-run.
env_port() { grep -E "^$1=" .env 2>/dev/null | cut -d= -f2- | tr -d '[:space:]' || true; }
JD_PORT="$(env_port JD_PORT)";                   JD_PORT="${JD_PORT:-8443}"
JD_BACKEND_PORT="$(env_port JD_BACKEND_PORT)";   JD_BACKEND_PORT="${JD_BACKEND_PORT:-8080}"
# The same default docker-compose.yml gives a .env with no JD_SITE.
SITE_ADDR="$(env_port JD_SITE)";                 SITE_ADDR="${SITE_ADDR:-localhost}"

wait_for_backend() {
	local attempt
	for attempt in $(seq 1 60); do
		if curl -fsS --max-time 3 "http://127.0.0.1:$JD_BACKEND_PORT/healthz" >/dev/null 2>&1; then
			ok "backend is healthy"
			return 0
		fi
		sleep 2
	done
	warn "the backend did not answer within two minutes"
	say ""
	say "  Check what it is saying:"
	say "    ${BOLD}$COMPOSE logs backend${RESET}"
	exit 1
}

wait_for_backend

# ── the first password ──────────────────────────────────────────────────────
#
# A healthy backend has already created the first account, since it creates it
# before it listens, so the password has done its job and only this install
# wrote it. A kept .env is the operator's file and is left as they have it.
#
# The copies matter as much as the file: a port conflict during startup leaves
# a .env.jd-port-previous-* backup holding the same line, and the container
# keeps the value it was created with until it is created again.
if [ "${KEEP_ENV:-0}" -eq 0 ]; then
	step "Removing the first password from .env"
	for env_copy in .env .env.jd-port-previous-*; do
		[ -f "$env_copy" ] || continue
		jd_dotenv_drop JD_BOOTSTRAP_PASSWORD "$env_copy" ||
			warn "could not edit $env_copy; remove its JD_BOOTSTRAP_PASSWORD line by hand"
	done
	if $COMPOSE up -d --no-deps --no-build backend; then
		wait_for_backend
	else
		warn "the backend was not recreated; sudo ./scripts/manage.sh restart clears the password from its environment"
	fi
fi
# ── end of the first password ───────────────────────────────────────────────

# ── linking ─────────────────────────────────────────────────────────────────
#
# The dashboard does all of it: it prints a code, waits for the person to
# approve it on just-dashboard.com, and says how it went. This relays that
# output and nothing more, and a decline, a timeout or a site that cannot be
# reached only changes the last line of the summary: the install is already
# done, and is never failed from here.
if [ "$LINK" -eq 1 ]; then
	step "Linking to just-dashboard.com"
	LINK_OUT="$(mktemp)"
	LINK_RC=0
	$COMPOSE run --rm --no-deps -T backend --admin link --scope "$LINK_SCOPE" --wait 15m </dev/null 2>&1 | tee "$LINK_OUT" || LINK_RC=$?
	LINKED_LINE="$(grep -m1 '^Linked to ' "$LINK_OUT" || true)"
	# A re-run with --link on a server that is already linked is not a failure
	# to link: the dashboard says who it is linked to, and so does the summary.
	ALREADY_LINE="$(grep -m1 -o 'already linked to [^;]*' "$LINK_OUT" || true)"
	rm -f "$LINK_OUT"
	if [ "$LINK_RC" -eq 0 ] && [ -n "$LINKED_LINE" ]; then
		LINK_SUMMARY="$LINKED_LINE"
	elif [ -n "$ALREADY_LINE" ]; then
		ok "this server is $ALREADY_LINE"
		LINK_SUMMARY="This server is $ALREADY_LINE. To link a different account: sudo ./scripts/manage.sh unlink, then link again."
	else
		warn "This server was not linked (the install itself is finished). You can try again with"
		warn "  sudo ./scripts/manage.sh link"
		LINK_SUMMARY="$LINK_LATER"
	fi
fi

# ── how to get in ───────────────────────────────────────────────────────────

say ""
say "${GREEN}${BOLD}Setup complete · the dashboard is running${RESET}"
say ""

PUBLIC_HOST="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"

# Printed after every route except the loopback-only one, where it would just
# be repeating the instructions above it.
tunnel_fallback() {
	say ""
	say "  ${DIM}If that is ever unreachable, an SSH tunnel still works:${RESET}"
	say "    ${DIM}ssh -N -L $JD_PORT:localhost:$JD_PORT $(logname 2>/dev/null || echo root)@${PUBLIC_HOST:-YOUR_SERVER}${RESET}"
	say "    ${DIM}then open $SCHEME://localhost:$JD_PORT${RESET}"
}

# A re-run that kept its .env never entered the block that chose these, so they
# are read back from the file rather than defaulted — printing tunnel
# instructions to somebody whose dashboard is on a tailnet is how an operator
# concludes the installer has reconfigured something behind their back.
if [ "${KEEP_ENV:-0}" -eq 1 ]; then
	TLS_MODE="$(env_port JD_TLS)"; TLS_MODE="${TLS_MODE:-internal}"
	if [ "$SITE_ADDR" = "localhost" ] || [ "$SITE_ADDR" = "127.0.0.1" ]; then
		ACCESS_KIND="tunnel"
	else
		ACCESS_KIND="tailscale"
	fi
fi

# The scheme follows the certificate: the tunnel configuration is deliberately
# plain HTTP on loopback, and printing an https:// URL for it would send the
# operator to a port that answers nothing.
SCHEME="https"
[ "${TLS_MODE:-internal}" = "off" ] && SCHEME="http"

case "${ACCESS_KIND:-tunnel}" in
tunnel)
	say "  ${BOLD}Reach it over an SSH tunnel.${RESET} From your laptop:"
	say ""
	say "    ${BLUE}ssh -N -L $JD_PORT:localhost:$JD_PORT $(logname 2>/dev/null || echo root)@${PUBLIC_HOST:-YOUR_SERVER}${RESET}"
	say ""
	say "  Then open ${BOLD}$SCHEME://localhost:$JD_PORT${RESET} while that stays open."
	;;
tailscale)
	say "  ${BOLD}Reach it from any device on your tailnet:${RESET}"
	say ""
	say "    ${BLUE}$SCHEME://$SITE_ADDR:$JD_PORT${RESET}"
	tunnel_fallback
	;;
esac

say ""
case "${TLS_MODE:-internal}" in
tailscale)
	say "  ${GREEN}The certificate is a real one${RESET}, issued to $SITE_ADDR through your tailnet."
	say "  ${DIM}No browser warning, and the dashboard renews it before it expires.${RESET}"
	;;
off)
	say "  SSH encrypts the connection. Localhost uses HTTP without a browser warning."
	;;
*)
	say "  Your browser may warn because Caddy signs this certificate."
	say "  For trusted HTTPS, enable tailnet HTTPS and switch in dashboard Configuration."
	;;
esac

if [ "${KEEP_ENV:-0}" -eq 0 ]; then
	say ""
	say "  ${BOLD}Sign in with${RESET}"
	say "    username  ${BOLD}$ADMIN_USER${RESET}"
	if [ "${GENERATED_PW:-0}" -eq 1 ]; then
		say "    password  ${BOLD}$ADMIN_PW${RESET}"
		say ""
		warn "Save that password now — it is shown once."
		say "  Change it from Account → Security whenever you like."
	else
		say "    password  ${DIM}(the one you chose)${RESET}"
	fi
	say ""
	if [ "${REQUIRE_2FA:-false}" = "true" ]; then
		say "  You will be asked to enrol an authenticator app before anything else works."
	else
		say "  ${DIM}Two-factor is off by default. Turn it on for your account from${RESET}"
		say "  ${DIM}Account → Two-factor authentication whenever you want it.${RESET}"
	fi
fi

if [ -n "$LINK_SUMMARY" ]; then
	say ""
	say "  $LINK_SUMMARY"
fi

say ""
say "  ${BOLD}Terminal tools${RESET} · run on this server"
printf '    cd %q\n' "$ROOT"
say ""
say "    sudo ./scripts/reset-password.sh USER        # recover a dashboard account"
say "    sudo ./scripts/create-user.sh USER limited   # create a dashboard account"
say "    sudo ./scripts/manage.sh users               # list accounts and roles"
say "    sudo ./scripts/manage.sh revoke-sessions USER # sign out an account"
if ! account_link_off; then
	say "    sudo ./scripts/manage.sh link [scope]        # link to your just-dashboard.com account"
	say "    sudo ./scripts/manage.sh unlink              # unlink it"
	say "    sudo ./scripts/manage.sh link-status         # is it linked?"
fi
say "    sudo ./scripts/manage.sh status              # containers and health"
say "    sudo ./scripts/manage.sh logs                # follow backend logs"
say "    sudo ./scripts/manage.sh restart             # apply .env edits; use SSH"
say "    ./scripts/manage.sh --help                   # all commands and options"
say ""
say "  ${BOLD}Deploying from a shell or CI${RESET} · make a deploy key under Account → API keys"
say "    jd login $SCHEME://<dashboard address> --key vpsd_…   # then: jd deployments, jd deploy APP --wait"
say ""
say "  Password prompts are hidden. The password you set is the one you sign in with;"
say "  a reset keeps two-factor enrollment and revokes sessions and API tokens."
say ""
say "  Change access, ports and two-factor under Settings → Configuration."
say "  Configuration changes there automatically roll back if startup fails."
say ""
