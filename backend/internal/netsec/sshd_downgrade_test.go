package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const (
	downgradeFrom = "/etc/ssh/sshd_config.d/00-just-dashboard.conf"
	downgradeTo   = "/etc/ssh/sshd_config.d/99-just-dashboard.conf"
)

func downgradeFile(t *testing.T, root, p string) (string, bool) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(root, p))
	if errors.Is(err, os.ErrNotExist) {
		return "", false
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(b), true
}

// The ordinary case: the lines this version moved into 00- go back into 99-,
// 00- goes (kept as .bak, which the drop-in glob never reads), and the new
// file keeps the old one's mode.
func TestGoingBackMovesTheDropInIntoTheOldFile(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom: "# Written by Just Dashboard. Named to sort before the other drop-ins,\n" +
			"# because sshd keeps the first value it reads for a keyword: these\n" +
			"# override cloud-init's and the distribution's files and sshd_config.\n" +
			"PermitRootLogin no\nX11Forwarding no\n",
	})
	if err := os.Chmod(filepath.Join(root, downgradeFrom), 0o600); err != nil {
		t.Fatal(err)
	}
	stubSSHD(t, root, "port 22\npermitrootlogin no\nx11forwarding no\n")
	plan, err := PlanSSHDowngrade()
	if err != nil || plan == nil {
		t.Fatalf("plan=%+v err=%v", plan, err)
	}
	if plan.From != downgradeFrom || plan.To != downgradeTo {
		t.Fatalf("from=%q to=%q", plan.From, plan.To)
	}
	if strings.Contains(plan.Content, "Named to sort before") || !strings.Contains(plan.Content, "PermitRootLogin no\nX11Forwarding no\n") {
		t.Fatalf("content:\n%s", plan.Content)
	}
	if err := ApplySSHDowngrade(t.Context(), plan); err != nil {
		t.Fatal(err)
	}
	if _, ok := downgradeFile(t, root, downgradeFrom); ok {
		t.Fatal("00- is still there")
	}
	if got, _ := downgradeFile(t, root, downgradeTo); got != plan.Content {
		t.Fatalf("99- holds:\n%s", got)
	}
	if bak, ok := downgradeFile(t, root, downgradeFrom+".bak"); !ok || !strings.Contains(bak, "PermitRootLogin no") {
		t.Fatalf("no copy of 00- kept: %q", bak)
	}
	if info, err := os.Stat(filepath.Join(root, downgradeTo)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("mode of 99- = %v, %v", info.Mode().Perm(), err)
	}
	// A second run finds nothing to move.
	if plan, err := PlanSSHDowngrade(); plan != nil || err != nil {
		t.Fatalf("second plan=%+v err=%v", plan, err)
	}
}

// In 99- a line reads after cloud-init's drop-in, which is why it moved out:
// moving "PasswordAuthentication no" back would switch passwords on again.
// That is refused, naming the line that would decide it, and nothing moves.
func TestGoingBackRefusesAMoveThatChangesWhatSSHDUses(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config":                      ubuntuMain,
		"/etc/ssh/sshd_config.d/50-cloud-init.conf": "PasswordAuthentication yes\n",
		downgradeFrom:                               "PasswordAuthentication no\n",
	})
	stubSSHD(t, root, "")
	plan, err := PlanSSHDowngrade()
	if !errors.Is(err, ErrSSHDowngradeMoves) || plan != nil {
		t.Fatalf("plan=%+v err=%v", plan, err)
	}
	if !strings.Contains(err.Error(), "PasswordAuthentication (/etc/ssh/sshd_config.d/50-cloud-init.conf line 1 would decide it)") ||
		!strings.Contains(err.Error(), "Nothing was changed") {
		t.Fatalf("err = %v", err)
	}
	if _, ok := downgradeFile(t, root, downgradeTo); ok {
		t.Fatal("99- was written")
	}
}

// An old file already there keeps its lines after this version's, so the
// earlier of two values still wins, and a Match block from 00- goes after
// every unconditional line: a Match runs to the end of its file.
func TestGoingBackKeepsMatchBlocksLast(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\nMatch User jdpeer-office\n  X11Forwarding no\n",
		downgradeTo:            "AllowTcpForwarding no\n",
	})
	stubSSHD(t, root, "")
	plan, err := PlanSSHDowngrade()
	if err != nil || plan == nil {
		t.Fatalf("plan=%+v err=%v", plan, err)
	}
	permit := strings.Index(plan.Content, "PermitRootLogin no")
	allow := strings.Index(plan.Content, "AllowTcpForwarding no")
	match := strings.Index(plan.Content, "Match User jdpeer-office")
	if permit < 0 || allow < permit || match < allow {
		t.Fatalf("content:\n%s", plan.Content)
	}
	if err := ApplySSHDowngrade(t.Context(), plan); err != nil {
		t.Fatal(err)
	}
	if bak, ok := downgradeFile(t, root, downgradeTo+".bak"); !ok || bak != "AllowTcpForwarding no\n" {
		t.Fatalf("old 99- not kept: %q", bak)
	}
}

// sshd -t refusing the moved files puts both back as they were.
func TestGoingBackPutsBothFilesBackWhenSSHDRefuses(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
		downgradeTo:            "X11Forwarding no\n",
	})
	stubSSHD(t, root, "")
	sshdTest = func(context.Context) (bool, string) { return false, "line 1: Bad configuration option" }
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	err = ApplySSHDowngrade(t.Context(), plan)
	if !errors.Is(err, ErrSSHInvalid) || !strings.Contains(err.Error(), "nothing was changed") {
		t.Fatalf("err = %v", err)
	}
	if got, _ := downgradeFile(t, root, downgradeFrom); got != "PermitRootLogin no\n" {
		t.Fatalf("00- = %q", got)
	}
	if got, _ := downgradeFile(t, root, downgradeTo); got != "X11Forwarding no\n" {
		t.Fatalf("99- = %q", got)
	}
}

// sshd's own reading is the last word: a value it reads differently once the
// files moved puts them back, even when the files read the same here.
func TestGoingBackPutsBothFilesBackWhenSSHDReadsADifferentValue(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "port 22\npermitrootlogin no\n")
	calls := 0
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		calls++
		if calls == 1 {
			return "port 22\npermitrootlogin no\n", "", true
		}
		return "port 22\npermitrootlogin yes\n", "", true
	}
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	err = ApplySSHDowngrade(t.Context(), plan)
	if !errors.Is(err, ErrSSHDowngradeMoves) || !strings.Contains(err.Error(), "PermitRootLogin") {
		t.Fatalf("err = %v", err)
	}
	if got, ok := downgradeFile(t, root, downgradeFrom); !ok || got != "PermitRootLogin no\n" {
		t.Fatalf("00- = %q", got)
	}
	if _, ok := downgradeFile(t, root, downgradeTo); ok {
		t.Fatal("99- was left behind")
	}
}

// A file changed between the plan and the move is not written over.
func TestGoingBackRefusesAFileChangedSinceThePlan(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "")
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, downgradeFrom), []byte("PermitRootLogin prohibit-password\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := ApplySSHDowngrade(t.Context(), plan); !errors.Is(err, ErrSSHChanged) {
		t.Fatalf("err = %v", err)
	}
	if _, ok := downgradeFile(t, root, downgradeTo); ok {
		t.Fatal("99- was written")
	}
}

// A host where this version never wrote 00- has nothing to move.
func TestGoingBackWithNoNewDropInMovesNothing(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeTo:            "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "")
	if plan, err := PlanSSHDowngrade(); plan != nil || err != nil {
		t.Fatalf("plan=%+v err=%v", plan, err)
	}
}

// A move that wrote 99- and stopped before removing 00- finishes by removing
// 00- alone: 99- keeps the one copy of each line and Match block, and its
// .bak still holds what it was before the move began.
func TestGoingBackFinishesAMoveThatStoppedHalfway(t *testing.T) {
	from := "PermitRootLogin no\nMatch User jdpeer-office\n  X11Forwarding no\n"
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          from,
		downgradeTo:            "AllowTcpForwarding no\nMatch User deploy\n  PermitTTY no\n",
	})
	stubSSHD(t, root, "")
	plan, err := PlanSSHDowngrade()
	if err != nil || plan == nil {
		t.Fatalf("plan=%+v err=%v", plan, err)
	}
	moved := plan.Content
	// The first half of the move, then a stop before 00- is removed.
	if err := writeSSHFile(filepath.Join(root, downgradeTo), moved); err != nil {
		t.Fatal(err)
	}
	plan, err = PlanSSHDowngrade()
	if err != nil || plan == nil {
		t.Fatalf("second plan=%+v err=%v", plan, err)
	}
	if plan.Content != moved {
		t.Fatalf("the second plan moves the lines again:\n%s", plan.Content)
	}
	if err := ApplySSHDowngrade(t.Context(), plan); err != nil {
		t.Fatal(err)
	}
	if _, ok := downgradeFile(t, root, downgradeFrom); ok {
		t.Fatal("00- is still there")
	}
	got, _ := downgradeFile(t, root, downgradeTo)
	if got != moved || strings.Count(got, "Match User jdpeer-office") != 1 || strings.Count(got, "PermitRootLogin no") != 1 {
		t.Fatalf("99- holds:\n%s", got)
	}
	if bak, _ := downgradeFile(t, root, downgradeTo+".bak"); bak != "AllowTcpForwarding no\nMatch User deploy\n  PermitTTY no\n" {
		t.Fatalf("99-.bak = %q", bak)
	}
	// A 99- that only looks moved (the header, then something else) is
	// moved into as usual.
	if _, ok := movedFrom(from, movedBackHeader+"PermitRootLogin yes\n"); ok {
		t.Fatal("a different 99- was taken for a finished move")
	}
}

// sshd -T that cannot run for want of the privilege-separation directory is
// retried once it is made, so the before-and-after comparison still runs.
func TestGoingBackReadsSSHDAfterMakingThePrivsepDirectory(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "port 22\npermitrootlogin no\n")
	made, calls := false, 0
	ensurePrivsep = func(context.Context, string) bool { made = true; return true }
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		calls++
		if !made {
			return "", "Missing privilege separation directory: /run/sshd", false
		}
		if calls == 2 {
			return "port 22\npermitrootlogin no\n", "", true
		}
		return "port 22\npermitrootlogin yes\n", "", true
	}
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	if err := ApplySSHDowngrade(t.Context(), plan); !errors.Is(err, ErrSSHDowngradeMoves) || !made {
		t.Fatalf("made=%v err=%v", made, err)
	}
}

// The rollback's check refuses what the move would: sshd there and unable to
// read the files, or no sshd binary, whose sshd -t cannot run to check the
// moved files. One whose sshd reads them once the privilege-separation
// directory is made passes it.
func TestTheDowngradeCheckRefusesWhatTheMoveWouldAndPassesAfterThePrivsepDirectory(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "")
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	if err := CheckSSHDowngrade(t.Context(), plan); err != nil {
		t.Fatalf("no sshd binary, sshd -t passing: err = %v", err)
	}
	sshdTest = func(context.Context) (bool, string) {
		return false, "sshd binary not found, so the configuration could not be tested"
	}
	if err := CheckSSHDowngrade(t.Context(), plan); !errors.Is(err, ErrSSHDowngradeUnchecked) ||
		!strings.Contains(err.Error(), "sshd binary not found") || !strings.Contains(err.Error(), "Nothing was changed") {
		t.Fatalf("no sshd binary: err = %v", err)
	}
	// The move refuses there too, after writing and putting both files back.
	if err := ApplySSHDowngrade(t.Context(), plan); !errors.Is(err, ErrSSHInvalid) {
		t.Fatalf("no sshd binary, apply: err = %v", err)
	}
	sshdTest = func(context.Context) (bool, string) {
		t.Error("sshd -t asked when sshd -T could read")
		return true, ""
	}
	sshdBinary = func() (string, bool) { return "/usr/sbin/sshd", true }
	made := false
	ensurePrivsep = func(context.Context, string) bool { made = true; return true }
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		if !made {
			return "", "Missing privilege separation directory: /run/sshd", false
		}
		return "port 22\n", "", true
	}
	if err := CheckSSHDowngrade(t.Context(), plan); err != nil || !made {
		t.Fatalf("privsep: made=%v err=%v", made, err)
	}
}

// sshd -T that cannot read the files before the move, for any reason but the
// missing privilege-separation directory, refuses it with nothing written:
// the after reading would have nothing to be held to.
func TestGoingBackRefusesWhenSSHDCannotReadTheFilesFirst(t *testing.T) {
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
		downgradeTo:            "X11Forwarding no\n",
	})
	stubSSHD(t, root, "port 22\npermitrootlogin no\n")
	tested := false
	sshdDump = func(context.Context, string, ...string) (string, string, bool) {
		return "", "/etc/ssh/sshd_config line 3: Bad configuration option: Foo", false
	}
	sshdTest = func(context.Context) (bool, string) { tested = true; return true, "" }
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	// The rollback's --check asks the same before the backend stops.
	if err := CheckSSHDowngrade(t.Context(), plan); !errors.Is(err, ErrSSHDowngradeUnchecked) {
		t.Fatalf("check: err = %v", err)
	}
	err = ApplySSHDowngrade(t.Context(), plan)
	if !errors.Is(err, ErrSSHDowngradeUnchecked) || !strings.Contains(err.Error(), "Bad configuration option") ||
		!strings.Contains(err.Error(), "Nothing was changed") {
		t.Fatalf("err = %v", err)
	}
	if tested {
		t.Fatal("the move was written and tested")
	}
	if got, ok := downgradeFile(t, root, downgradeFrom); !ok || got != "PermitRootLogin no\n" {
		t.Fatalf("00- = %q", got)
	}
	if got, _ := downgradeFile(t, root, downgradeTo); got != "X11Forwarding no\n" {
		t.Fatalf("99- = %q", got)
	}
	for _, bak := range []string{downgradeFrom + ".bak", downgradeTo + ".bak"} {
		if _, ok := downgradeFile(t, root, bak); ok {
			t.Fatalf("%s was written", bak)
		}
	}
}

// A put-back that itself fails says so rather than "nothing was changed".
func TestGoingBackSaysWhenTheFilesCouldNotBePutBack(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root writes through a read-only directory")
	}
	root := writeHost(t, map[string]string{
		"/etc/ssh/sshd_config": ubuntuMain,
		downgradeFrom:          "PermitRootLogin no\n",
	})
	stubSSHD(t, root, "")
	dir := filepath.Join(root, "/etc/ssh/sshd_config.d")
	sshdTest = func(context.Context) (bool, string) {
		// The directory turns read-only once the move is written, so
		// neither file can be put back.
		if err := os.Chmod(dir, 0o555); err != nil {
			t.Fatal(err)
		}
		return false, "line 1: Bad configuration option"
	}
	t.Cleanup(func() { os.Chmod(dir, 0o755) })
	plan, err := PlanSSHDowngrade()
	if err != nil {
		t.Fatal(err)
	}
	err = ApplySSHDowngrade(t.Context(), plan)
	if !errors.Is(err, ErrSSHInvalid) || !errors.Is(err, ErrSSHRestore) || strings.Contains(err.Error(), "nothing was changed") {
		t.Fatalf("err = %v", err)
	}
}
