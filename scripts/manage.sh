#!/usr/bin/env bash
# Run from any directory; Compose reads configuration without executing .env.
set -euo pipefail

root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

usage() {
	cat <<'EOF'
Just Dashboard · terminal tools

Usage: sudo ./scripts/manage.sh COMMAND [ARGUMENTS]

Accounts (dashboard accounts, not Linux users)
  users                              List accounts, roles and two-factor status
  create-user USER [ROLE]             Create an account (default: readonly)
  reset-password USER                Set a new password and clear lockout
  revoke-sessions USER                Sign out every browser session for USER

Linking to just-dashboard.com (optional)
  link [SCOPE]                       Link this server to your just-dashboard.com account.
                                     Prints a code to enter there, then waits for you to
                                     approve it. SCOPE is observe (default), operate or
                                     maintain; widen it later in Settings. Exits 0 once
                                     linked, 2 if it was declined or not approved in time
  unlink                             Unlink it
  link-status                        Say whether it is linked

Connecting to Just Hub on your tailnet (optional)
  hub connect URL [OPTIONS]          Connect this server to a Just Hub. URL is the hub's
                                     tailnet name, for example hub.example.ts.net. Prints a
                                     code and this server's fingerprint, then waits for the
                                     hub's owner to approve it there. Options:
                                       --scope observe|operate|maintain (default maintain)
                                       --token-stdin  a one-time token from the hub: asked
                                                      for with echo off at a terminal, or
                                                      read as one line from a pipe
                                       --wait 15m     how long to wait, at most 1h
                                     Exits 0 once connected, 2 if it was declined, not
                                     approved in time or interrupted
  hub disconnect                     Disconnect it
  hub status                         Say whether it is connected

Offline maintenance (stop the backend first)
  rotate-master-key [--dry-run|--yes] Verify on a copy, or change JD_MASTER_KEY and reseal
                                     the store. Save the old key separately first. Read
                                     docs/guides/administration.md before proceeding.

Stack
  status                             Show containers and their health
  logs [backend|frontend|proxy]       Follow logs (default: backend; Ctrl+C exits)
  restart                            Recreate the stack with current .env settings
  install-cli                        Install the jd command line to /usr/local/bin/jd from
                                     the built backend image (install.sh does this too)

Version, and updating over SSH
  version                            Say what is installed: the checkout's version and
                                     commit, what the built images call themselves, and
                                     the last update the dashboard recorded
  update [VERSION] [--yes]           Fast-forward the checkout to the newest release tag on
                                     origin (or to VERSION), keep the running images as
                                     :previous, rebuild and restart
  rollback [COMMIT] [--yes]          Go back to what ran before the last update: the
                                     :previous images, and the checkout at COMMIT (default:
                                     the commit the dashboard's last update started from)

Roles: readonly, limited, admin
Password commands prompt twice with hidden input. For automation, append
--password-stdin and pipe one password line from a trusted source. Passwords
never belong in command arguments. The password you set is the one you sign
in with; it is not asked for again. Resetting preserves two-factor and disabled
state, and revokes browser sessions and API tokens. Account changes are
audited as local root.

Linking is optional and refused when JD_ACCOUNT_LINK=false. The code link prints
is only a pointer to the request; the key it is signed with never leaves the
dashboard. See docs/guides/linking-and-usage.md.

Connecting to a hub is optional and refused when JD_HUB_LINK=false. The hub must
be another machine on this server's own tailnet, and is only reached over it.

The Version page updates the dashboard while it is up, and that is the update to
prefer: it copies the database first and goes back by itself when the new
version does not answer. update and rollback are for when the dashboard is not
there to do it. Both say what they will do and ask before changing anything
(--yes answers for you); update copies no database and installs only a release
tag. See "If an update fails" in docs/guides/administration.md.

Examples:
  sudo ./scripts/create-user.sh alice limited
  sudo ./scripts/reset-password.sh admin
  sudo ./scripts/manage.sh status

Account commands work with a stopped backend, using the already-built image.
Run this from SSH when restarting the stack; the web terminal disconnects.
EOF
}

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

command="${1:---help}"
shift "$(( $# > 0 ? 1 : 0 ))"
case "$command" in --help|-h|help) usage; exit 0 ;; esac

password_stdin=0
token_stdin=0
assume_yes=0
case "$command" in
	create-user|reset-password)
		if [ "${!#:-}" = "--password-stdin" ]; then
			password_stdin=1
			set -- "${@:1:$#-1}"
		fi
		[ "$#" -ge 1 ] && [ -n "$1" ] || die "$command needs a username. See --help."
		if [ "$command" = "create-user" ]; then
			[ "$#" -le 2 ] || die "create-user accepts USER [ROLE]. See --help."
			case "${2:-readonly}" in readonly|limited|admin) ;; *) die "Role must be readonly, limited or admin." ;; esac
		else
			[ "$#" -eq 1 ] || die "reset-password accepts one username. See --help."
		fi
		;;
	users|status|restart|unlink|link-status|install-cli|version) [ "$#" -eq 0 ] || die "$command does not accept arguments. See --help." ;;
	rotate-master-key)
		[ "$#" -le 1 ] || die "rotate-master-key takes only --dry-run or --yes."
		case "${1:-}" in
			--dry-run) ;;
			--yes) assume_yes=1; shift ;;
			"") [ "$#" -eq 0 ] || die "Invalid argument." ;;
			*) die "rotate-master-key takes only --dry-run or --yes." ;;
		esac
		;;
	update|rollback)
		if [ "${!#:-}" = "--yes" ]; then
			assume_yes=1
			set -- "${@:1:$#-1}"
		fi
		[ "$#" -le 1 ] || die "$command accepts one argument. See --help."
		if [ "$command" = "update" ]; then
			[ "$#" -eq 0 ] || [[ "$1" =~ ^v?[0-9]+\.[0-9]+(\.[0-9]+)?$ ]] || die "update takes a version such as 0.8.6. See --help."
		else
			[ "$#" -eq 0 ] || [[ "$1" =~ ^[0-9a-f]{7,40}$ ]] || die "rollback takes a commit such as 98c9349. See --help."
		fi
		;;
	link)
		[ "$#" -le 1 ] || die "link accepts one scope. See --help."
		case "${1:-observe}" in observe|operate|maintain) ;; *) die "Scope must be observe, operate or maintain." ;; esac
		;;
	revoke-sessions) [ "$#" -eq 1 ] && [ -n "$1" ] || die "revoke-sessions needs one username. See --help." ;;
	hub)
		case "${1:-}" in
			connect)
				[ "$#" -ge 2 ] && [ -n "$2" ] && [ "${2#-}" = "$2" ] || die "hub connect needs the hub's address, for example hub.example.ts.net. See --help."
				i=3
				while [ "$i" -le "$#" ]; do
					arg="${!i}"
					case "$arg" in
						--token-stdin) token_stdin=1 ;;
						# A token on the command line is in the process list and the
						# shell history; it only ever travels on standard input.
						--token|--token=*) die "pass the token on standard input with --token-stdin" ;;
						--scope=*|--wait=*) value="${arg#*=}" ;;
						--scope|--wait)
							i=$((i + 1))
							[ "$i" -le "$#" ] || die "$arg needs a value. See --help."
							value="${!i}"
							;;
						*) die "hub connect does not take $arg. See --help." ;;
					esac
					case "$arg" in
						--scope|--scope=*)
							case "$value" in observe|operate|maintain) ;; *) die "Scope must be observe, operate or maintain." ;; esac
							;;
					esac
					i=$((i + 1))
				done
				;;
			disconnect|status) [ "$#" -eq 1 ] || die "hub $1 does not accept arguments. See --help." ;;
			*) die "hub takes connect, disconnect or status. See --help." ;;
		esac
		;;
	logs)
		[ "$#" -le 1 ] || die "logs accepts one service. See --help."
		case "${1:-backend}" in backend|frontend|proxy) ;; *) die "Service must be backend, frontend or proxy." ;; esac
		;;
	*) die "Unknown command. See --help." ;;
esac

[ "$(id -u)" -eq 0 ] || die "Run with sudo; these tools administer the dashboard on this host."
[ -f "$root/.env" ] || die "No .env in $root. Complete installation first."
command -v docker >/dev/null 2>&1 || die "Docker is not installed."
if docker compose version >/dev/null 2>&1; then
	compose=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
	compose=(docker-compose)
else
	die "Docker Compose is not installed."
fi
cd -- "$root"

# The host-side update records. Compose can mount the backend's store from
# somewhere else, so these paths cannot establish whether rotation is safe.
data="${JD_HOST_DATA_DIR:-/var/lib/just-dashboard}"
images=(just-dashboard-backend just-dashboard-frontend)
updater=just-dashboard-updater
signers=backend/internal/selfupdate/allowed_signers

# git in the checkout, as whoever owns it. This script runs as root, and a
# fetch or a reset made as root leaves files in .git its owner cannot write.
checkout_git() {
	local owner home
	owner="$(stat -c %U -- "$root" 2>/dev/null || echo root)"
	if [ "$owner" != root ] && [ "$owner" != UNKNOWN ] && command -v runuser >/dev/null 2>&1; then
		home="$(getent passwd "$owner" 2>/dev/null | cut -d: -f6 || true)"
		runuser -u "$owner" -- env HOME="${home:-/}" git --no-replace-objects -C "$root" "$@"
	else
		git --no-replace-objects -c "safe.directory=$root" -C "$root" "$@"
	fi
}

confirm() {
	[ "$assume_yes" -eq 1 ] && return 0
	[ -t 0 ] || die "$command changes the running dashboard. Run it at a terminal, or append --yes."
	local answer=""
	read -r -p "$1 [y/N] " answer || true
	case "$answer" in y|Y|yes|Yes|YES) ;; *) die "Nothing was changed." ;; esac
}

updater_running() { [ -n "$(docker ps --quiet --filter "name=^${updater}\$" 2>/dev/null)" ]; }
image_exists() { docker image inspect "$1" >/dev/null 2>&1; }

# Read only the service image fields of Compose's canonical output. Both
# Compose generations render this mapping, and --images can include a
# dependency's image. Never print the rendered environment or source .env.
check_managed_images() {
	"${compose[@]}" config 2>/dev/null | awk -v backend="${images[0]}" -v frontend="${images[1]}" '
		/^[^ ]/ { services = ($0 == "services:"); next }
		!services || !NF { next }
		{
			indent = match($0, /[^ ]/) - 1
			if (!step) step = indent
			if (indent == step) service = $1
			if (indent == 2 * step && $1 == "image:" && NF == 2) image[service] = $2
		}
		function matches(service, name) {
			return image[service] == name || image[service] == name ":latest"
		}
		END { exit !(matches("backend:", backend) && matches("frontend:", frontend)) }
	' || die "Cannot verify the managed images. Check the selected Compose files and use ${images[0]}:latest for backend and ${images[1]}:latest for frontend. Nothing was changed."
}

# Use the service's own mounts, even with a stopped backend or an override
# selected by Compose itself. A shell is available even in images that
# predate --admin check-key-downgrade. Require a positive answer from it.
check_rollback_store() {
	local state
	# Compose run can build a missing image, even before confirmation.
	image_exists just-dashboard-backend:latest ||
		die "Missing just-dashboard-backend:latest. Restore the current backend image to check the store before rollback. Nothing was changed."
	state="$("${compose[@]}" run --rm --no-deps -T --entrypoint /bin/sh backend -ec '
		dir=${JD_DATA_DIR:-${VPSD_DATA_DIR:-/var/lib/just-dashboard}}
		case "$dir" in /*[![:space:]]) ;; *) exit 1 ;; esac
		if [ -e "$dir/master-key.pending" ] || [ -L "$dir/master-key.pending" ]; then
			echo pending
		elif [ -f "$dir/vpsd.db" ] && [ -s "$dir/vpsd.db" ]; then
			echo ready
		fi
	')" || state=""
	case "$state" in
		ready) ;;
		pending) die "Finish the pending master key rotation before rollback. Nothing was changed." ;;
		*) die "Could not verify the backend database. Check the selected Compose files and the backend data mount before rollback. Nothing was changed." ;;
	esac
}

# Which images the :previous tags name now, as one word. A record of an update
# says which commit those images ran at, and that is true only until something
# keeps the images again; this is what rollback compares to find out.
previous_ids() {
	local name id ids=""
	for name in "${images[@]}"; do
		id="$(docker image inspect --format '{{.Id}}' "$name:previous" 2>/dev/null || true)"
		ids="${ids:+$ids,}${id:-none}"
	done
	printf '%s' "$ids"
}

# One field of the record the dashboard keeps of its last update.
recorded() {
	[ -r "$data/self-update.json" ] || return 0
	sed -n "s/^  \"$1\": \"\([^\"]*\)\".*/\1/p" "$data/self-update.json" 2>/dev/null | head -n 1 || true
}

# The commit a build of the checkout is stamped with; nothing for a release.
build_commit() {
	[ -f scripts/build-stamp.sh ] || return 0
	# shellcheck source=scripts/build-stamp.sh
	source scripts/build-stamp.sh
	jd_build_commit "$root"
}

# One image at a time, as install.sh builds them: together the two compilers
# need more memory than a small server has.
build_stack() {
	local args=() commit services service
	commit="$(build_commit)"
	[ -z "$commit" ] || args=(--build-arg "JD_COMMIT=$commit")
	if services="$("${compose[@]}" config --services 2>/dev/null)" && [ -n "$services" ]; then
		for service in $services; do
			"${compose[@]}" build ${args[@]+"${args[@]}"} "$service" || return 1
		done
	else
		"${compose[@]}" build ${args[@]+"${args[@]}"} || return 1
	fi
}

# The SSH half of going back (--ssh-downgrade in backend/cmd/server). 0.9.21
# and earlier read only sshd_config.d/99-just-dashboard.conf and cannot settle
# an SSH change this version left open, so before their images come back this
# version, with the image running now, refuses while one is open and moves the
# lines of 00-just-dashboard.conf back into 99-. The command decides from the
# version gone back to whether any of it applies. What it printed is left in
# ssh_said and ssh_error.
ssh_downgrade() {
	local errors status=0
	# A failure here is returned, not died on: after the backend stops, the
	# caller starts it again before it stops.
	if ! errors="$(mktemp)"; then
		ssh_error="Could not make a temporary file for the SSH step. Nothing was changed."
		return 1
	fi
	ssh_said="$("${compose[@]}" run --rm --no-deps -T backend --ssh-downgrade "$@" 2>"$errors")" || status=$?
	ssh_error="$(cat "$errors")"
	rm -f "$errors"
	# The command's errors end without a stop, and the rollback goes on with
	# sentences of its own after them.
	case "$ssh_error" in
	'' | *.) ;;
	*) ssh_error+="." ;;
	esac
	return "$status"
}

# A release key in the checkout means this version installs only a release
# signed with it, and so does this command. The same three checks as the
# dashboard's updater (verifyReleaseTag in backend/internal/selfupdate): a tag
# object, named for this release, with a good signature by a key in the file as
# the checkout has it committed. Every setting that decides the verdict is
# given here, so the checkout's own git configuration cannot vouch for a tag.
verify_release_tag() {
	local tag="$1" object="$2" keys named
	keys="$(mktemp)" || die "Could not write the release keys to check the signature against."
	chmod 0644 "$keys"
	if ! checkout_git show "HEAD:$signers" >"$keys" 2>/dev/null; then
		rm -f "$keys"
		die "Could not read the current release keys. Nothing was changed."
	fi
	if ! grep -qEv '^[[:space:]]*(#|$)' "$keys"; then
		rm -f "$keys"
		return 0
	fi
	if ! command -v ssh-keygen >/dev/null 2>&1; then
		rm -f "$keys"
		die "Install the OpenSSH client (ssh-keygen) to verify signed releases. Nothing was changed."
	fi
	refuse() { rm -f "$keys"; die "The tag $tag $1, so it was not installed; nothing was changed. This version installs only a release signed with one of the keys it carries."; }
	[ "$(checkout_git cat-file -t "$object" 2>/dev/null)" = tag ] || refuse "is a lightweight tag, which carries no signature"
	named="$(checkout_git cat-file tag "$object" | sed -n '/^$/q; s/^tag //p' | head -n 1)"
	[ "$named" = "$tag" ] || refuse "is a signed tag made for \"$named\", not for this release"
	checkout_git -c "gpg.ssh.allowedSignersFile=$keys" -c gpg.ssh.program=ssh-keygen -c gpg.minTrustLevel=fully \
		-c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false \
		verify-tag "$object" || refuse "is not signed by a Just Dashboard release key"
	rm -f "$keys"
}

case "$command" in
	status) exec "${compose[@]}" ps --all ;;
	version)
		release="$(sed -n 's/^const Version = "\(.*\)"$/\1/p' backend/internal/version/version.go 2>/dev/null || true)"
		printf 'Just Dashboard %s\n' "${release:-(version unknown)}"
		if head="$(git -c "safe.directory=$root" -C "$root" rev-parse --short HEAD 2>/dev/null)"; then
			branch="$(git -c "safe.directory=$root" -C "$root" symbolic-ref --quiet --short HEAD 2>/dev/null || echo "no branch")"
			if [ -n "$(build_commit)" ]; then note="not the $release release"; else note="the $release release"; fi
			printf '  Checkout     %s at %s on %s (%s)\n' "$root" "$head" "$branch" "$note"
		else
			printf '  Checkout     %s (git cannot read it)\n' "$root"
		fi
		for tag in latest previous; do
			image_exists "just-dashboard-backend:$tag" || continue
			said="$(docker run --rm --entrypoint /usr/local/bin/jd "just-dashboard-backend:$tag" version 2>/dev/null || true)"
			if [ "$tag" = latest ]; then label="Built"; else label="Kept"; fi
			printf '  %-12s just-dashboard-backend:%s calls itself %s\n' "$label" "$tag" "${said:-nothing (it carries no jd)}"
		done
		if [ -r "$data/self-update.json" ]; then
			printf '  Last update  %s to %s, %s\n' "$(recorded fromVersion)" "$(recorded toVersion)" "$(recorded status)"
			printf '  Transcript   %s\n' "$data/self-update.log"
			copy="$(recorded databaseCopy)"
			if [ -n "$copy" ] && [ -f "$data/pre-update/${copy##*/}" ] && [ ! -L "$data/pre-update/${copy##*/}" ]; then
				printf '  Database copy taken before it: %s\n' "$copy"
			fi
		else
			printf '  Last update  none recorded by the dashboard\n'
		fi
		if updater_running; then
			printf '  An update is running now. Follow it with: docker logs -f %s\n' "$updater"
		fi
		;;
	update)
		updater_running && die "An update started from the dashboard is still running. Follow it with: docker logs -f $updater"
		check_managed_images
		# Keep the command usable even when the operator selected overrides
		# for this invocation alone. Never print the rendered environment.
		prefix=sudo
		for selector in COMPOSE_FILE COMPOSE_PROJECT_NAME COMPOSE_ENV_FILES COMPOSE_PATH_SEPARATOR COMPOSE_PROFILES COMPOSE_DISABLE_ENV_FILE; do
			if [[ -v $selector ]]; then
				if [ "$prefix" = sudo ]; then prefix="sudo env"; fi
				printf -v prefix '%s %s=%q' "$prefix" "$selector" "${!selector}"
			fi
		done
		command -v git >/dev/null 2>&1 || die "git is not installed."
		from="$(checkout_git rev-parse HEAD 2>/dev/null)" || die "$root is not a git checkout this can read."
		# Origin is asked which tags it has, and only the one being installed
		# is fetched. `git fetch --tags origin` also brought every branch
		# origin has, and the project's repository keeps the screenshots of its
		# pull requests on branches of their own; and into a checkout cloned at
		# depth one, each older tag brings the whole history below it.
		printf 'Asking origin for its release tags...\n'
		listed="$(checkout_git ls-remote --tags --refs origin 'refs/tags/v*')" || die "Could not ask origin for its tags. Nothing was changed."
		if [ -n "${1:-}" ]; then
			tag="v${1#v}"
		else
			tag="$(printf '%s\n' "$listed" | awk '{ sub("^refs/tags/", "", $2); print $2 }' | grep -E '^v[0-9]+\.[0-9]+(\.[0-9]+)?$' | sort -V | tail -n 1 || true)"
			[ -n "$tag" ] || die "origin has no release tag, and this installs nothing else. Nothing was changed."
		fi
		printf '%s\n' "$listed" | awk -v ref="refs/tags/$tag" '$2 == ref { found = 1 } END { exit !found }' ||
			die "There is no release tag $tag. Nothing was changed."
		checkout_git fetch origin "refs/tags/$tag:refs/tags/$tag" || die "Could not fetch $tag from origin. Nothing was changed."
		# Verify the same immutable object we resolve, even if a concurrent
		# fetch moves the ref during the history check.
		object="$(checkout_git rev-parse --verify --quiet "refs/tags/$tag")" || die "The tag $tag could not be read. Nothing was changed."
		target="$(checkout_git rev-parse --verify --quiet "$object^{commit}")" || die "There is no release tag $tag. Nothing was changed."
		# A checkout cloned with --depth has nothing below the commit it was
		# cloned at, so git cannot tell a tag that is behind HEAD from one on
		# another line. The history is fetched once, when the answer needs it.
		if ! checkout_git merge-base --is-ancestor HEAD "$target" &&
			[ "$(checkout_git rev-parse --is-shallow-repository 2>/dev/null)" = true ]; then
			printf 'This checkout was cloned without its history, which is needed to place %s. Fetching it...\n' "$tag"
			checkout_git fetch --unshallow origin || die "Could not fetch the history from origin. Nothing was changed."
		fi
		if checkout_git merge-base --is-ancestor "$target" HEAD; then
			printf 'The checkout is already on %s or past it, so there is nothing to update.\n' "$tag"
			printf 'To rebuild what is here: %s JD_BUILD_FROM_SOURCE=1 ./install.sh\n' "$prefix"
			exit 0
		fi
		checkout_git merge-base --is-ancestor HEAD "$target" ||
			die "The checkout has commits that $tag does not have, so it cannot be fast-forwarded. Nothing was changed."
		verify_release_tag "$tag" "$object"
		printf '\nThis will:\n'
		printf '  keep the images that are running as :previous\n'
		printf '  fast-forward the checkout from %s to %s (%s); your own edits stay, and git refuses if one is in the way\n' "${from:0:7}" "$tag" "${target:0:7}"
		printf '  pull the signed release images or build locally, then recreate the containers\n'
		printf 'The database is not copied first. The Version page does that; use it when the dashboard is up.\n'
		confirm "Update to $tag?"
		# Do not let an old :previous survive for one service while
		# recording the other half of a new pair for rollback.
		for name in "${images[@]}"; do
			image_exists "$name:latest" || die "Missing $name:latest. Rebuild the current stack before updating so both images can be kept for rollback."
		done
		for name in "${images[@]}"; do
			docker image tag "$name:latest" "$name:previous" || die "Could not keep $name:latest as $name:previous. The checkout and running containers are unchanged."
		done
		# What rollback reads when it is given no commit: the commit the images
		# just kept ran at, where this takes the checkout, and which images
		# :previous now names. Written before the checkout moves, so the record
		# is never older than the tags it describes, also when git then refuses.
		printf '%s %s %s\n' "$from" "$target" "$(previous_ids)" >"$data/manage-update.last" 2>/dev/null || true
		checkout_git merge --ff-only "$target" || die "git would not fast-forward the checkout (the reason is above). The dashboard is running as it was."
		undo="$prefix ./scripts/manage.sh rollback ${from:0:12}"
		if [ -f scripts/prebuilt-images.sh ] && source scripts/prebuilt-images.sh && jd_prebuilt_images; then
			printf 'Using the signed release images.\n'
		else
			printf 'Prebuilt images are unavailable or disabled for this checkout. Building locally.\n'
			build_stack || die "The build failed. The previous version is still running. Put the checkout and the images back with: $undo"
		fi
		"${compose[@]}" up -d --remove-orphans || die "The new version could not be started. Go back with: $undo"
		printf '\nUpdated to %s. Check it with: %s ./scripts/manage.sh status\n' "$tag" "$prefix"
		printf 'If it does not come up, go back with: %s\n' "$undo"
		;;
	rollback)
		updater_running && die "An update is still running, and it goes back by itself when it fails. Follow it with: docker logs -f $updater"
		check_managed_images
		kept=()
		for name in "${images[@]}"; do
			if image_exists "$name:previous"; then kept+=("$name"); fi
		done
		[ "${#kept[@]}" -gt 0 ] ||
			die "No :previous image is kept on this server, so there is nothing built to go back to. Finish any pending key rotation and never rebuild an older backend without rotation support for a rotated store. To go back by rebuilding: git reset --keep COMMIT, then sudo ./install.sh. Going back to 0.9.21 or earlier, first run: sudo docker compose stop backend, then sudo docker compose run --rm --no-deps -T backend --ssh-downgrade 0.9.21 (if that refuses, start the backend again with sudo docker compose start backend)"
		commit="${1:-}"
		head="$(checkout_git rev-parse HEAD 2>/dev/null || true)"
		if [ -z "$commit" ] && [ -n "$head" ]; then
			# The commit the :previous images ran at, from whichever record still
			# describes them, and only when the checkout is where that update left
			# it. This script's own record holds until the images are kept again
			# (it names them). The dashboard's holds until this script keeps them
			# after it, which makes this script's record the newer file. A stale
			# record moved the checkout two versions back under images one version
			# back, so a checkout somebody has moved since, or images kept since,
			# are not put back on a guess.
			was="" now="" ids=""
			if [ -r "$data/manage-update.last" ]; then
				read -r was now ids <"$data/manage-update.last" || true
			fi
			if [ -n "$was" ] && [ "$now" = "$head" ] && [ -n "$ids" ] && [ "$ids" = "$(previous_ids)" ]; then
				commit="$was"
			elif [ "$(recorded toCommit)" = "$head" ] && ! [ "$data/manage-update.last" -nt "$data/self-update.json" ]; then
				commit="$(recorded fromCommit)"
			fi
		fi
		full=""
		if [ -n "$commit" ]; then
			[ -n "$head" ] || die "$root is not a git checkout this can read. Nothing was changed."
			full="$(checkout_git rev-parse --verify --quiet "$commit^{commit}")" || die "The checkout has no commit $commit. Nothing was changed."
		fi
		# A pre-rotation image derives passkey handles and alert subjects from
		# the current master key. It cannot use the saved seed after rotation.
		check_rollback_store
		if image_exists just-dashboard-backend:previous; then
			# The first upgrade to a rotation-aware checkout can fail before
			# it replaces the old backend. In that case there is no backend
			# downgrade and the old binary cannot run the new command.
			current_backend="$(docker image inspect --format '{{.Id}}' just-dashboard-backend:latest 2>/dev/null || true)"
			previous_backend="$(docker image inspect --format '{{.Id}}' just-dashboard-backend:previous 2>/dev/null || true)"
			usage="$(docker run --rm --entrypoint /usr/local/bin/just-dashboard just-dashboard-backend:previous --admin --help 2>/dev/null || true)"
			if [[ "$usage" != *"--admin rotate-master-key"* ]] &&
				[[ ! "$current_backend" =~ ^sha256:[a-f0-9]{64}$ || "$current_backend" != "$previous_backend" ]]; then
				"${compose[@]}" run --rm --no-deps -T --entrypoint /usr/local/bin/just-dashboard backend --admin check-key-downgrade ||
					die "Could not confirm that the previous backend can read this store. Nothing was changed."
			fi
		fi
		# Only when the backend goes back: it is the half that reads sshd's files.
		ssh_target="" ssh_step=0
		# Every version that writes 00- carries --ssh-downgrade, and with no
		# version it only prints its usage: one that knows it reads 00- itself,
		# whatever its number (versions compare by number, so 0.9.3 sorts below
		# 0.9.21). An older one stops at "flag provided but not defined".
		previous_knows=""
		if image_exists just-dashboard-backend:previous; then
			previous_knows="$(docker run --rm --entrypoint /usr/local/bin/just-dashboard just-dashboard-backend:previous --ssh-downgrade 2>&1 || true)"
		fi
		if image_exists just-dashboard-backend:previous && [[ "$previous_knows" != *"usage: --ssh-downgrade"* ]]; then
			ssh_step=1
			ssh_target="$(docker run --rm --entrypoint /usr/local/bin/jd just-dashboard-backend:previous version 2>/dev/null || true)"
			if ! ssh_downgrade --check "$ssh_target"; then
				if [[ "$ssh_error" == *"flag provided but not defined"* ]]; then
					# A build from before the command: it cannot check, so it is said, not guessed.
					ssh_step=0
					printf 'Note: the running image cannot check sshd for the older version. Settle any SSH change in the dashboard first, and if sshd_config.d/00-just-dashboard.conf exists, move its lines into 99-just-dashboard.conf after going back.\n'
				else
					die "${ssh_error:-The SSH check for the older version failed.}"
				fi
			fi
		fi
		printf 'This will:\n'
		if [ "$ssh_step" -eq 1 ]; then
			printf '  stop the backend%s\n' "${ssh_said:+, then $ssh_said}"
		fi
		for name in "${kept[@]}"; do
			printf '  put %s:previous back as %s:latest\n' "$name" "$name"
		done
		if [ -n "$full" ] && [ "$full" != "$head" ]; then
			printf '  move the checkout from %s back to %s (git reset --keep: your own edits stay, and git refuses if one is in the way)\n' "${head:0:7}" "${full:0:7}"
		elif [ -n "$full" ]; then
			printf '  leave the checkout where it is: it is already on %s\n' "${full:0:7}"
		else
			printf '  leave the checkout where it is: it is not where a recorded update left it. To move it too, name the commit: rollback COMMIT\n'
		fi
		printf '  recreate the containers from those images\n'
		printf 'The database is left as it is: the previous version can read it.\n'
		confirm "Go back to the previous version?"
		# First, because it can still refuse with nothing changed; if a later
		# step fails, this version reads 99- and moves it forward at its next
		# SSH change, and sshd uses the same settings either way. The backend
		# stops first: left running through the checkout and the recreate, an
		# SSH save there would move the lines into 00- again, or open a change
		# the older version cannot settle. A refusal starts it again.
		if [ "$ssh_step" -eq 1 ]; then
			# From the stop to the recreate the backend may be down, so an
			# interrupt says so rather than leaving it down without a word. Set
			# before the stop: docker goes on stopping it after an interrupted
			# compose stop. The exit status is the signal's, as without a trap,
			# also when the message cannot be written (a hangup that closed the
			# terminal): under set -e a failed printf would exit 1 first.
			interrupted='Interrupted, and the backend may be stopped. Run this rollback again to finish it, or start the backend again with: sudo ./scripts/manage.sh restart'
			trap 'printf "\n%s\n" "$interrupted" >&2 || :; exit 130' INT
			trap 'printf "\n%s\n" "$interrupted" >&2 || :; exit 143' TERM
			trap 'printf "\n%s\n" "$interrupted" >&2 || :; exit 129' HUP
			"${compose[@]}" stop backend || die "The backend could not be stopped to move the SSH settings. Nothing was changed."
			if ! ssh_downgrade "$ssh_target"; then
				said="${ssh_error:-The SSH settings could not be moved back for the older version.} The rollback stopped here, before the checkout or the images,"
				"${compose[@]}" start backend || die "$said and the backend could not be started again: sudo ./scripts/manage.sh restart"
				die "$said and the backend was started again."
			fi
			[ -z "$ssh_said" ] || printf '%s\n' "$ssh_said"
		fi
		if [ -n "$full" ] && [ "$full" != "$head" ]; then
			if ! checkout_git reset --keep "$full"; then
				[ "$ssh_step" -eq 1 ] || die "git would not move the checkout back (the reason is above). Nothing was changed."
				# The images and the checkout are as they were, so the backend
				# that ran comes back; it reads 99- too and moves it forward at
				# its next SSH change. A step that found nothing to move said
				# nothing, and then nothing moved.
				moved=""
				[ -z "$ssh_said" ] || moved=" The SSH settings were moved back into 99-just-dashboard.conf, which this version reads too."
				"${compose[@]}" start backend || die "git would not move the checkout back (the reason is above).$moved The backend, stopped for the SSH step, could not be started again: sudo ./scripts/manage.sh restart"
				die "git would not move the checkout back (the reason is above).$moved The backend was started again; nothing else was changed."
			fi
		fi
		stopped="" down=""
		if [ "$ssh_step" -eq 1 ]; then
			stopped=" The backend is stopped: run this rollback again to finish it."
			down=" The backend may still be stopped: once the cause is fixed, run this rollback again to finish it."
		fi
		for name in "${kept[@]}"; do
			docker image tag "$name:previous" "$name:latest" || die "Could not put $name:previous back as $name:latest.$stopped"
		done
		"${compose[@]}" up -d --no-build --remove-orphans || die "The containers could not be recreated.$down See: sudo ./scripts/manage.sh status"
		trap - INT TERM HUP
		printf '\nThe previous version is back. Check it with: sudo ./scripts/manage.sh status\n'
		copy="$(recorded databaseCopy)"
		if [ -n "$copy" ] && [ -f "$data/pre-update/${copy##*/}" ]; then
			printf 'The database was not touched. The copy taken before the last update from the dashboard is %s;\n' "$copy"
			printf '"Updating" in docs/guides/administration.md says how to put it back, if the data itself is wrong.\n'
		fi
		;;
	logs) exec "${compose[@]}" logs --tail 100 --follow "${1:-backend}" ;;
	restart)
		printf 'Recreating Just Dashboard with current .env settings...\n'
		# Compose restart keeps the old container environment after an .env edit.
		exec "${compose[@]}" up -d --force-recreate
		;;
	rotate-master-key)
		if [ "$#" -eq 0 ]; then
			printf '%s\n' 'Save the current key separately. Old dashboard backups need it.' \
				'This replaces .env, reseals the database and removes generated pre-update and matching key copies.'
			confirm "Rotate the master key, or resume an interrupted rotation?"
		fi
		# A file bind mount cannot be replaced by rename. Mount the checkout
		# for this one-off command only. Never put a key in argv.
		exec "${compose[@]}" run --rm --no-deps -T -v "$root:/jd-install" backend --admin "$command" "$@"
		;;
	users|revoke-sessions|unlink|link-status)
		exec "${compose[@]}" run --rm --no-deps -T backend --admin "$command" "$@"
		;;
	install-cli)
		# The image install.sh built carries jd beside the dashboard; the copy
		# is written whole and moved into place, so a jd already running keeps
		# its file.
		target="${JD_CLI_PATH:-/usr/local/bin/jd}"
		tmp="$(mktemp "$(dirname -- "$target")/.jd-XXXXXX")" || die "Cannot write to $(dirname -- "$target")."
		trap 'rm -f "$tmp"' EXIT
		docker run --rm --entrypoint cat just-dashboard-backend:latest /usr/local/bin/jd >"$tmp" ||
			die "The backend image has no jd. Build the stack first (install.sh, or a dashboard update)."
		[ -s "$tmp" ] || die "The backend image has no jd. Build the stack first (install.sh, or a dashboard update)."
		chmod 0755 "$tmp"
		mv -f "$tmp" "$target"
		trap - EXIT
		printf 'Installed %s: %s\n' "$target" "$("$target" version 2>/dev/null || echo jd)"
		;;
	link)
		# exec keeps the command's own exit status: 2 means declined or not approved in time.
		exec "${compose[@]}" run --rm --no-deps -T backend --admin link --scope "${1:-observe}"
		;;
	hub)
		sub="$1"
		shift
		# exec keeps the command's own exit status: 2 means declined, not approved in
		# time or interrupted.
		if [ "$token_stdin" -eq 0 ]; then
			exec "${compose[@]}" run --rm --no-deps -T backend --admin "hub-$sub" "$@"
		fi
		# The token is read here and handed to the admin command on its standard
		# input, never as an argument, so it is in no process list and no shell
		# history: asked for with echo off at a terminal, one line from a pipe
		# (how the hub's installer passes it).
		if [ -t 0 ]; then
			IFS= read -r -s -p 'Link token: ' token || die "Token input cancelled."
			printf '\n' >&2
		else
			IFS= read -r token || [ -n "$token" ] || die "--token-stdin read no token; pipe the line the hub printed."
		fi
		[ -n "$token" ] || die "--token-stdin read no token; paste the token the hub showed."
		exec "${compose[@]}" run --rm --no-deps -T backend --admin "hub-$sub" "$@" <<<"$token"
		;;
	create-user|reset-password)
		if [ "$password_stdin" -eq 1 ]; then
			exec "${compose[@]}" run --rm --no-deps -T backend --admin "$command" "$@"
		fi
		[ -t 0 ] || die "Interactive password input needs a terminal; use --password-stdin for piped input."
		printf 'New password: at least 12 characters, mixing three of uppercase, lowercase, digits and symbols.\n' >&2
		IFS= read -r -s -p 'Password: ' password || die "Password input cancelled."
		printf '\n' >&2
		IFS= read -r -s -p 'Confirm password: ' confirmation || die "Password input cancelled."
		printf '\n' >&2
		[ "$password" = "$confirmation" ] || die "Passwords do not match."
		printf '%s\n' "$password" | "${compose[@]}" run --rm --no-deps -T backend --admin "$command" "$@"
		;;
esac
