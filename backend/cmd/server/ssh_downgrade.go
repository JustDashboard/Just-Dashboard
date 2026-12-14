package main

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/config"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// --ssh-downgrade is what scripts/manage.sh rollback runs, with this image,
// before it puts back the images of an older version. The dashboard's own
// updater never needs it: it runs the image of the version it updates from,
// so the version it goes back to on a failure is always the one running it.
//
//	--ssh-downgrade [--check] VERSION
//
// VERSION is what the version being gone back to calls itself ("jd 0.9.21",
// "0.9.21+abc", or nothing when it cannot be asked). For one that reads and
// writes only sshd_config.d/99-just-dashboard.conf, or one that cannot be
// told, it refuses while an SSH change is unsettled and moves the lines of
// 00-just-dashboard.conf back into 99- (netsec.ApplySSHDowngrade). --check
// changes nothing: it refuses the same way and prints the move it would make.
// Exit 0 when the rollback may go on, 1 when it must not, 2 for a usage error.

// lastLegacySSHVersion is the newest release that reads and writes only
// 99-just-dashboard.conf. Versions compare by number, so a release numbered
// 0.9.3 to 0.9.20 would sort below it: scripts/manage.sh therefore first asks
// the kept image whether it knows --ssh-downgrade (every version that writes
// 00- does) and skips the step when it does, and only then is the number the
// one that decides.
const lastLegacySSHVersion = "0.9.21"

// readsOnlyLegacyDropIn says the version going back to would not read 00-.
// A version that cannot be read counts as one that would not: the move keeps
// what sshd uses, and a newer version moves the lines forward at its next
// SSH change.
func readsOnlyLegacyDropIn(target string) bool {
	v := strings.TrimSpace(target)
	v = strings.TrimSpace(strings.TrimPrefix(v, "jd "))
	if i := strings.IndexByte(v, '+'); i >= 0 {
		v = v[:i]
	}
	if !selfupdate.ValidVersion(v) {
		return true
	}
	return selfupdate.Compare(v, lastLegacySSHVersion) <= 0
}

// sshDowngradeSteps are what the command does to the host, apart so a test
// can run it against a directory.
type sshDowngradeSteps struct {
	journal string
	plan    func() (*netsec.SSHDowngradePlan, error)
	// check is what --check asks of sshd before the backend stops; apply
	// asks it again.
	check func(context.Context, *netsec.SSHDowngradePlan) error
	apply func(context.Context, *netsec.SSHDowngradePlan) error
	// record writes the audit row of a move that was tried.
	record func(context.Context, audit.Entry, io.Writer)
}

var hostSSHDowngrade = sshDowngradeSteps{
	journal: netx.DefaultPaths().Dir,
	plan:    netsec.PlanSSHDowngrade,
	check:   netsec.CheckSSHDowngrade,
	apply:   netsec.ApplySSHDowngrade,
	record:  recordInStore,
}

func runSSHDowngrade(args []string, out, errOut io.Writer) int {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return sshDowngrade(ctx, hostSSHDowngrade, args, out, errOut)
}

// recordInStore writes the row to the dashboard's audit log, as the other
// host-script commands do (internal/admin). A store that is not there or
// cannot be opened stops nothing, since the move is what keeps the older
// version's saves in force; it is said on errOut, which the rollback shows
// only when it stops.
func recordInStore(ctx context.Context, e audit.Entry, errOut io.Writer) {
	dataDir := config.Env("JD_DATA_DIR")
	if dataDir == "" {
		dataDir = "/var/lib/just-dashboard"
	}
	if info, err := os.Stat(filepath.Join(dataDir, store.DatabaseFile)); err != nil || !info.Mode().IsRegular() {
		fmt.Fprintln(errOut, "the move was not written to the audit log: no dashboard database in", dataDir)
		return
	}
	st, err := store.Open(dataDir)
	if err != nil {
		fmt.Fprintln(errOut, "the move was not written to the audit log:", err)
		return
	}
	defer st.Close()
	audit.New(st, slog.New(slog.NewTextHandler(errOut, &slog.HandlerOptions{Level: slog.LevelWarn}))).Record(ctx, e)
}

func sshDowngrade(ctx context.Context, steps sshDowngradeSteps, args []string, out, errOut io.Writer) int {
	check := len(args) > 0 && args[0] == "--check"
	if check {
		args = args[1:]
	}
	if len(args) != 1 {
		fmt.Fprintln(errOut, "usage: --ssh-downgrade [--check] VERSION")
		return 2
	}
	target := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(args[0]), "jd "))
	if !readsOnlyLegacyDropIn(target) {
		return 0
	}
	if target == "" {
		target = "the older version"
	}
	// The lock is waited for at most half the command's time, so a move that
	// gets it still has the rest for sshd -t and -T.
	lockCtx, cancelLock := context.WithTimeout(ctx, time.Minute)
	defer cancelLock()
	err := netx.WithSSHChangesSettled(lockCtx, steps.journal, func() error {
		plan, err := steps.plan()
		if err != nil || plan == nil {
			return err
		}
		if check {
			if err := steps.check(ctx, plan); err != nil {
				return err
			}
			fmt.Fprintf(out, "move the dashboard's SSH settings from %s back into %s, the file %s reads (what sshd uses stays the same)\n", plan.From, plan.To, target)
			return nil
		}
		err = steps.apply(ctx, plan)
		entry := audit.Entry{Username: "root", Role: "admin", Actor: "cli", Method: "CLI", Status: 200, Success: err == nil,
			Action: "ssh.downgrade", Target: plan.To,
			Detail: audit.Detail(map[string]any{"from": plan.From, "to": plan.To, "version": target})}
		if err != nil {
			entry.Status = 400
			entry.Detail = audit.Detail(map[string]any{"from": plan.From, "to": plan.To, "version": target, "error": err.Error()})
		}
		steps.record(ctx, entry, errOut)
		if err != nil {
			return err
		}
		fmt.Fprintf(out, "Moved the dashboard's SSH settings from %s back into %s, where %s reads and saves them. sshd uses the same settings as before.\n", plan.From, plan.To, target)
		return nil
	})
	if err != nil {
		fmt.Fprintln(errOut, err)
		return 1
	}
	return 0
}
