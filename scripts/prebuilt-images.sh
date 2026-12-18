#!/usr/bin/env bash
# Sourced from the checkout root. The signed tag carries both index digests.
# Never ask the registry what a version means, even for a fresh install.

jd_release_git() {
	if declare -F checkout_git >/dev/null; then
		checkout_git --no-replace-objects "$@"
	else
		# Installation may fetch a missing release tag into a user's clone.
		# Avoid leaving root-owned objects and FETCH_HEAD behind.
		local owner
		owner="$(stat -c %u -- .)" || return 1
		if [ "$EUID" -eq 0 ] && [ "$owner" != 0 ]; then
			local account
			account="$(getent passwd "$owner" | cut -d: -f1)" || return 1
			[ -n "$account" ] || return 1
			runuser -u "$account" -- git --no-replace-objects "$@"
		else
			git --no-replace-objects "$@"
		fi
	fi
}

jd_release_image_names() {
	docker image inspect --format '{{range .RepoDigests}}{{.}} {{end}}{{range .RepoTags}}{{.}} {{end}}' "$1"
}

jd_release_image_missing() {
	local error
	# A daemon or permissions failure says nothing about who owns the ref.
	error=$(jd_release_image_names "$1" 2>&1 >/dev/null) && return 1
	[ "$?" -eq 1 ] && [[ "$error" == "Error response from daemon: No such image: $1" ||
		"$error" == "Error: No such image: $1" ]]
}

jd_remove_release_refs() {
	local ref names
	for ref in "$@"; do
		# On containerd, removing repo@digest can remove tags for the
		# same digest in that repo too. Leave any such tag alone.
		names=$(jd_release_image_names "$ref" 2>/dev/null) || continue
		[[ " $names " == *" $ref "* && " $names " != *" ${ref%@*}:"* ]] || continue
		docker image rm --no-prune "$ref" ||
			printf 'Could not remove temporary image reference %s.\n' "$ref" >&2
	done
}

# The caller falls back to its normal builds on any failure. In particular,
# never substitute a published image for an operator's own build contexts.
jd_prebuilt_images() (
	local version tag head object named body keys dirty service digest file repo
	local -a images temporary=()
	[ "${JD_BUILD_FROM_SOURCE:-0}" != 1 ] && [ -z "${COMPOSE_FILE:-}${COMPOSE_ENV_FILES:-}" ] || return 1
	# Compose reads its own selectors even when the shell did not export
	# them. Do not source, expand or print any line of an operator's .env.
	if [ -e .env ]; then
		LC_ALL=C grep -Eq $'^(\xef\xbb\xbf)?[[:space:]]*(export[[:space:]]+)?COMPOSE_(FILE|ENV_FILES)[[:space:]]*[:=]' .env &&
			return 1
		[ "$?" -eq 1 ] || return 1
	fi
	for file in {compose,docker-compose}.override.{yml,yaml} compose.{yml,yaml} docker-compose.yaml; do
		[ ! -f "$file" ] || return 1
	done
	version=$(sed -n 's/^const Version = "\(.*\)"$/\1/p' backend/internal/version/version.go 2>/dev/null) || return 1
	[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
	tag="v$version"
	head=$(jd_release_git rev-parse --verify HEAD 2>/dev/null) || return 1
	dirty=$(jd_release_git status --porcelain --untracked-files=no -- backend frontend docker-compose.yml 2>&1) || return 1
	[ -z "$dirty" ] || return 1
	# COPY . . also sees files ignored by Git. Mirror the two .dockerignore
	# files here and in prebuilt.go, with each pattern rooted in its context.
	dirty=$(jd_release_git ls-files --others --directory --no-empty-directory \
		--exclude=/backend/jd '--exclude=/backend/**/*_test.go' '--exclude=/backend/**/testdata' \
		--exclude=/frontend/node_modules --exclude=/frontend/.next '--exclude=/frontend/.env*' \
		'--exclude=/frontend/*.log' --exclude=/frontend/tests -- backend frontend docker-compose.yml 2>&1) || return 1
	[ -z "$dirty" ] || return 1
	# A shallow single-branch clone need not have followed the tag at its tip.
	# Ask only the public upstream, without changing any of the operator's refs.
	if ! object=$(jd_release_git rev-parse --verify --quiet "refs/tags/$tag"); then
		repo=$(jd_release_git remote get-url origin) || return 1
		[[ "${repo%.git}" == https://github.com/JustDashboard/Just-Dashboard ]] || return 1
		# Avoid changing the shallow boundary of a complete clone or fetching
		# a diverging release history into a development checkout.
		[ "$(GIT_TERMINAL_PROMPT=0 jd_release_git ls-remote origin "refs/tags/$tag^{}" | cut -f1)" = "$head" ] || return 1
		GIT_TERMINAL_PROMPT=0 jd_release_git fetch --no-tags origin "refs/tags/$tag" || return 1
		object=$(jd_release_git rev-parse --verify FETCH_HEAD) || return 1
	fi
	[ "$(jd_release_git rev-parse --verify "$object^{commit}")" = "$head" ] || return 1
	[ "$(jd_release_git cat-file -t "$object")" = tag ] || return 1
	body=$(jd_release_git cat-file tag "$object") || return 1
	named=$(sed -n '/^$/q; s/^tag //p' <<< "$body")
	[ "$named" = "$tag" ] || return 1
	if ! command -v ssh-keygen >/dev/null 2>&1; then
		printf '%s\n' 'The OpenSSH client (ssh-keygen) is missing. Building from source. Install it to verify signed releases.' >&2
		return 1
	fi
	keys=$(mktemp) || return 1
	trap 'rm -f "$keys"; jd_remove_release_refs "${temporary[@]}"' EXIT
	jd_release_git show "$head:backend/internal/selfupdate/allowed_signers" >"$keys" || return 1
	chmod 0644 "$keys" || return 1
	jd_release_git -c "gpg.ssh.allowedSignersFile=$keys" -c gpg.ssh.program=ssh-keygen -c gpg.minTrustLevel=fully \
		-c gpg.program=false -c gpg.openpgp.program=false -c gpg.x509.program=false verify-tag "$object" || return 1
	for service in Backend Frontend; do
		digest=$(sed -n "/^-----BEGIN SSH SIGNATURE-----/q; /^JD-$service:/{s/^JD-$service: //; p;}" <<< "$body")
		[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || return 1
		images+=("ghcr.io/justdashboard/just-dashboard-${service,,}@$digest")
	done
	printf 'Pulling the two images pinned by the signed tag %s.\n' "$tag"
	local ref
	for ref in "${images[@]}"; do
		# Even a failed pull may leave the digest reference behind.
		if jd_release_image_missing "$ref"; then
			temporary=("$ref" "${temporary[@]}")
		fi
		docker pull "$ref" || return 1
	done
	docker image tag "${images[0]}" just-dashboard-backend:latest &&
		docker image tag "${images[1]}" just-dashboard-frontend:latest
)
