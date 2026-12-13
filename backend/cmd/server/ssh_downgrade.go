package main

import (
	"context"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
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
// 99-just-dashboard.conf. Every release after it writes 00-, so comparing
// with it holds whatever number the next release is given.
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
	apply   func(context.Context, *netsec.SSHDowngradePlan) error
}

var hostSSHDowngrade = sshDowngradeSteps{
	journal: netx.DefaultPaths().Dir,
	plan:    netsec.PlanSSHDowngrade,
	apply:   netsec.ApplySSHDowngrade,
}

func runSSHDowngrade(args []string, out, errOut io.Writer) int {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	return sshDowngrade(ctx, hostSSHDowngrade, args, out, errOut)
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
	err := netx.WithSSHChangesSettled(steps.journal, func() error {
		plan, err := steps.plan()
		if err != nil || plan == nil {
			return err
		}
		if check {
			fmt.Fprintf(out, "move the dashboard's SSH settings from %s back into %s, the file %s reads (what sshd uses stays the same)\n", plan.From, plan.To, target)
			return nil
		}
		if err := steps.apply(ctx, plan); err != nil {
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
