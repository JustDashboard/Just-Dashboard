package api

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
)

// VMInstallAddition exposes what will be installed, including dependencies.
// The approval also covers each archive's checksum and automatic/manual mark.
type VMInstallAddition struct {
	Name         string `json:"name"`
	Architecture string `json:"architecture"`
	Version      string `json:"version"`
}

const vmAPTMissingBindings = "Dashboard installation needs the server’s python3-apt package to verify the transaction. Set it up in Packages or follow the provider’s instructions."

func (i vmInstaller) prepareAPT(ctx context.Context, h vmInstallHost, p *vmInstallPlan, env []string) (string, bool) {
	preview := vmAPTCommand("--simulate", p.Packages)
	resolution, err := i.probe(ctx, preview[0], preview[1:]...)
	if err != nil {
		switch resolution {
		case "changes":
			p.Reason = "APT also wants to change existing packages. Review updates in Packages before installing this provider."
		case "interrupted":
			p.Reason = "An earlier package transaction needs attention. Finish it in Packages before reviewing this installation."
		case "bindings":
			p.Reason = vmAPTMissingBindings
		default:
			p.Reason = "APT could not resolve these packages. Check python3-apt, the configured repositories and the package index on this server."
		}
		return "", false
	}
	additions := vmAPTAdditions(resolution, h)
	if len(additions) == 0 {
		p.Reason = "APT could not confirm a new installation without changing existing packages. Review the transaction on the host."
		return "", false
	}
	for _, entry := range env {
		if strings.HasPrefix(entry, "NEEDRESTART_MODE=") {
			entry = "NEEDRESTART_MODE=l"
		}
		p.env = append(p.env, entry)
	}
	p.Additions = additions
	p.Reason = fmt.Sprintf("The dashboard will verify all %d new package%s under APT’s lock before installing. Package scripts run as root and can start services.", len(additions), plural(len(additions)))
	// Only recipe constants reach the copyable command. Leave confirmation
	// to APT when someone resolves those packages manually.
	p.Command = "/usr/bin/apt-get --no-remove --no-upgrade --no-install-recommends install " + strings.Join(p.Packages, " ")
	p.argv = vmAPTCommand(fmt.Sprintf("--apply=%x", sha256.Sum256([]byte(resolution))), p.Packages)
	return resolution, true
}

var (
	vmAPTName    = regexp.MustCompile(`^[a-z0-9][a-z0-9+.-]+$`)
	vmAPTVersion = regexp.MustCompile(`^[0-9][a-zA-Z0-9.+:~-]*$`)
)

func vmAPTAdditions(resolution string, h vmInstallHost) []VMInstallAddition {
	var archives []struct {
		VMInstallAddition
		SHA256    string `json:"sha256"`
		Automatic *bool  `json:"automatic"`
	}
	if err := json.Unmarshal([]byte(resolution), &archives); err != nil {
		return nil
	}
	additions := make([]VMInstallAddition, 0, len(archives))
	for _, a := range archives {
		if a.Automatic == nil || !vmAPTName.MatchString(a.Name) || !vmAPTVersion.MatchString(a.Version) ||
			(a.Architecture != h.Arch && a.Architecture != "all") ||
			len(additions) != 0 && additions[len(additions)-1].Name >= a.Name {
			return nil
		}
		if sum, err := hex.DecodeString(a.SHA256); err != nil || len(sum) != sha256.Size {
			return nil
		}
		if a.Name == "libvirt-daemon-config-network" && !(h.Distro == "debian" && h.Release == "12") {
			return nil
		}
		additions = append(additions, a.VMInstallAddition)
	}
	return additions
}

func vmAPTCommand(action string, packages []string) []string {
	return append([]string{"/usr/bin/python3", "-I", "-B", "-c", vmAPTHelper, action}, packages...)
}

// apt-get --simulate takes no lock, and --no-upgrade protects only named
// packages. Use the distro's libapt bindings for both passes. Only the apply
// pass takes locks, before opening the cache. It commits that same DepCache
// after comparing the complete selection, without starting a second solver.
// -I excludes caller-controlled import paths and -B keeps setup reads from
// writing bytecode. The action and recipe are separate, server-owned argv.
const vmAPTHelper = `
import contextlib, hashlib, json, os, sys

action, *names = sys.argv[1:]
preview = action == "--simulate"

def refuse(code, message):
    if preview:
        sys.stdout.write(code)
    raise SystemExit(message)

try:
    import apt, apt_pkg
except ImportError:
    refuse("bindings", "The server needs python3-apt for a verified installation.")

def resolve(cache):
    if cache.dpkg_journal_dirty or cache.broken_count:
        refuse("interrupted", "Finish the interrupted package transaction in Packages.")
    # dpkg can configure pending packages even when the solver marked them keep.
    held = set()
    with open(apt_pkg.config.find_file("Dir::State::status"), "rb") as status:
        for record in apt_pkg.TagFile(status):
            want, error, state = record["Status"].split()
            if error != "ok" or state not in ("installed", "config-files", "not-installed"):
                refuse("interrupted", "Finish configuring pending packages in Packages.")
            if want == "hold":
                held.add(record["Package"])

    # Select every explicit package before choosing virtual dependencies.
    # Otherwise Ubuntu can select the HWE QEMU driver before seeing the
    # requested system QEMU package, which conflicts with it.
    with cache.actiongroup():
        for dependencies in (False, True):
            for name in names:
                package = cache[name]
                if not package.is_installed:
                    package.mark_install(auto_fix=False, auto_inst=dependencies)
    if cache.broken_count or cache.delete_count or any(
            not (cache[n].is_installed or cache[n].marked_install) for n in names):
        refuse("changes", "APT could not add all the requested packages safely.")

    plan = []
    for package in cache.get_changes():
        if (package.is_installed or package.shortname in held or not package.marked_install
                or package.marked_delete or package.marked_reinstall):
            refuse("changes", "APT would change an existing or held package.")
        version = package.candidate
        plan.append(dict(name=package.shortname, architecture=version.architecture,
                         version=version.version, sha256=version.sha256,
                         automatic=package.is_auto_installed))
    if not plan or len(plan) != cache.install_count:
        refuse("changes", "APT could not confirm an additions-only installation.")
    plan.sort(key=lambda entry: (entry["name"], entry["architecture"]))
    return json.dumps(plan, sort_keys=True, separators=(",", ":"))

committing = False
try:
    config = apt_pkg.config
    config.set("Debug::NoLocking", "false")
    config.set("DPkg::Lock::Timeout", "0")
    config.set("DPkg::Options::", "--force-confold")
    config.set("APT::Install-Recommends", "false")
    config.set("APT::Install-Suggests", "false")
    config.set("Dir::Cache::srcpkgcache", "")
    with contextlib.ExitStack() as locks:
        if not preview:
            locks.enter_context(apt_pkg.SystemLock())
            locks.enter_context(apt_pkg.FileLock(os.path.join(config.find_dir("Dir::State::Lists"), "lock")))
        cache = apt.Cache(memonly=True)
        data = resolve(cache)
        if preview:
            sys.stdout.write(data)
        else:
            approval = "--apply=" + hashlib.sha256(data.encode("ascii")).hexdigest()
            if not apt_pkg.pkgsystem_is_locked() or action != approval:
                refuse("changed", "The approved packages changed. Reopen setup to review them again.")
            print("Verified the approved APT transaction. Installing packages.", flush=True)
            committing = True
            if not cache.commit(allow_unauthenticated=False):
                raise SystemExit("APT did not finish the installation. Check Packages.")
except Exception:
    if committing:
        raise SystemExit("APT could not finish the installation. Check the log and review Packages.")
    refuse("unavailable", "APT is busy or could not verify the installation. Reopen setup and check Packages.")
`
