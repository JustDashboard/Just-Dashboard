package api

import (
	"crypto/sha256"
	"fmt"
	"os/exec"
	"strings"
	"testing"
)

// Exercise the actual program without a package manager. -S keeps the distro's
// modules out of the interpreter, even on test machines that have python3-apt.
// Both imports are replaced before the helper runs. The only commit is a print.
const vmFakeAPT = `
import os, sys, types, contextlib
case = os.environ["CASE"]
fake_locks = []
opened = 0

@contextlib.contextmanager
def lock(path="system"):
    if case == "busy":
        raise OSError()
    fake_locks.append(path)
    try:
        yield
    finally:
        fake_locks.pop()

def status(file):
    state = {"pending": "install ok unpacked", "triggers": "install ok triggers-pending",
             "held": "hold ok not-installed", "broken": "install reinstreq installed"}
    return [{"Package":"dependency", "Status":state.get(case, "install ok installed")}]

class Config(dict):
    set = dict.__setitem__
    def find_file(self, name): return "/dev/null"
    def find_dir(self, name): return "lists"

config = Config()
sys.modules["apt_pkg"] = types.SimpleNamespace(
    config=config, SystemLock=lock, FileLock=lock, TagFile=status,
    pkgsystem_is_locked=lambda: case != "unlocked" and fake_locks == ["system", "lists/lock"])

class Package:
    def __init__(self, name):
        self.shortname = name
        self.is_installed = self.marked_delete = self.marked_reinstall = False
        self.marked_install = self.is_auto_installed = name == "dependency"
        self.candidate = types.SimpleNamespace(architecture="amd64", version="1:2.3-4~test", sha256="a"*64)

    def mark_install(self, auto_fix, auto_inst):
        assert not auto_fix and auto_inst == self.marked_install
        self.marked_install = True

class Cache(dict):
    broken_count = 0
    delete_count = int(case == "remove")
    dpkg_journal_dirty = case == "journal"
    install_count = 2
    def __init__(self, memonly):
        global opened
        opened += 1
        assert opened == 1 and memonly
        assert config["Debug::NoLocking"] == "false" and config["DPkg::Lock::Timeout"] == "0"
        assert config["APT::Install-Recommends"] == config["APT::Install-Suggests"] == "false"
        assert fake_locks == ([] if preview else ["system", "lists/lock"])
        self["provider"] = Package("provider")
        p = self["dependency"] = Package("dependency")
        if case == "upgrade": p.is_installed = True
        if case == "reinstall": p.marked_reinstall = True
        if case == "version": p.candidate.version = "2:1.0"
        if case == "architecture": p.candidate.architecture = "arm64"
        if case == "archive": p.candidate.sha256 = "b"*64
        if case == "manual": p.is_auto_installed = False
        if case == "missing":
            del self["dependency"]
            self.install_count = 1
        if case == "extra":
            self["extra"] = Package("extra")
            self["extra"].marked_install = True
            self.install_count = 3
    def actiongroup(self): return contextlib.nullcontext()
    def get_changes(self): return self.values()
    def commit(self, allow_unauthenticated):
        assert not allow_unauthenticated and fake_locks == ["system", "lists/lock"]
        print("TEST COMMIT")
        return True

sys.modules["apt"] = types.SimpleNamespace(Cache=Cache)
`

func TestVMInstallAPTLockedCommit(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("Python 3 is required to exercise the APT guard")
	}
	run := func(tc, action string) (string, error) {
		cmd := exec.CommandContext(t.Context(), python, "-I", "-B", "-S", "-c", vmFakeAPT+vmAPTHelper, action, "provider")
		cmd.Env = []string{"CASE=" + tc}
		data, err := cmd.CombinedOutput()
		return string(data), err
	}
	preview, err := run("approved", "--simulate")
	additions := vmAPTAdditions(preview, vmTestHost())
	if err != nil || len(additions) != 2 || additions[0].Name != "dependency" || additions[1].Name != "provider" {
		t.Fatalf("preview = %q, %v", preview, err)
	}
	approval := fmt.Sprintf("--apply=%x", sha256.Sum256([]byte(preview)))
	if out, err := run("approved", approval); err != nil || strings.Count(out, "TEST COMMIT") != 1 {
		t.Fatalf("approved = %q, %v", out, err)
	}
	for _, tc := range []string{
		"busy", "unlocked", "remove", "upgrade", "reinstall", "held", "broken", "journal", "triggers", "pending",
		"missing", "extra", "version", "architecture", "archive", "manual",
	} {
		t.Run(tc, func(t *testing.T) {
			out, err := run(tc, approval)
			if err == nil || strings.Contains(out, "TEST COMMIT") {
				t.Fatalf("unapproved commit = %q, %v", out, err)
			}
		})
	}
}
