package netsec

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

// The two fixes the CrowdSec view offers for what it finds. Each is a job:
// the hub's download and the reload take seconds, and the reader watches
// cscli say what it did. Neither touches a decision or a bouncer.

// ErrUnknownLogService is a service the page has no log recipe for.
var ErrUnknownLogService = errors.New("no log of that service is known to the page")

// UpgradeCrowdSecHub refreshes the hub's index, upgrades every installed item
// that is not tainted (cscli leaves those alone and says so) and reloads the
// engine onto them.
func (s *Service) UpgradeCrowdSecHub(ctx context.Context, out LineWriter) error {
	if !hasTool("cscli") {
		return ErrCrowdSecMissing
	}
	defer forgetCrowdSecHub()
	out.Status("Fetching the hub's index")
	if text, err := runLong(ctx, 2*time.Minute, "cscli", "hub", "update"); err != nil {
		lines(out, text)
		return fmt.Errorf("cscli could not fetch the hub's index; nothing was upgraded")
	} else {
		lines(out, text)
	}
	out.Status("Upgrading the installed items")
	text, err := runLong(ctx, 5*time.Minute, "cscli", "hub", "upgrade")
	lines(out, text)
	if err != nil {
		return fmt.Errorf("cscli hub upgrade failed; items it had not reached are unchanged")
	}
	return reloadCrowdSec(ctx, out)
}

// ReadCrowdSecLog makes the engine read one service's log: the collection
// with its parsers and scenarios, where it is not installed, and an
// acquisition file naming the log, where nothing names it. The file is
// acquis.d/just-dashboard-<service>.yaml, the configuration is tested with
// `crowdsec -t` before the reload, and a file that fails the test is removed.
func (s *Service) ReadCrowdSecLog(ctx context.Context, service string, out LineWriter) error {
	if !hasTool("cscli") {
		return ErrCrowdSecMissing
	}
	i := slices.IndexFunc(crowdsecLogCandidates, func(c crowdsecLogCandidate) bool { return c.service == service })
	if i < 0 {
		return ErrUnknownLogService
	}
	c := crowdsecLogCandidates[i]
	forgetCrowdSecHub()
	hub := readCrowdSecHub(ctx)
	acq := readCrowdSecAcquisition(nil)
	var gap *CrowdSecLogGap
	for _, g := range crowdsecLogGaps(acq, hub) {
		if g.Service == service {
			gap = &g
			break
		}
	}
	if gap == nil {
		out.Status("CrowdSec already reads and parses the %s log", service)
		return nil
	}
	defer forgetCrowdSecHub()
	installed := false
	if hub == nil || !slices.Contains(hub.Collections, c.collection) {
		out.Status("Installing %s", c.collection)
		text, err := runLong(ctx, 5*time.Minute, "cscli", "collections", "install", c.collection)
		lines(out, text)
		if err != nil {
			return fmt.Errorf("cscli could not install %s", c.collection)
		}
		installed = true
	}
	if gap.Problem == "unread" {
		path := filepath.Join(crowdsecConfigDir, "acquis.d", "just-dashboard-"+service+".yaml")
		body := acquisitionFor(c, gap.Log)
		out.Status("Writing %s", path)
		dir := hostPath(filepath.Join(crowdsecConfigDir, "acquis.d"))
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		target := filepath.Join(dir, filepath.Base(path))
		if _, err := os.Stat(target); err == nil {
			return fmt.Errorf("%s already exists and does not name this log; it was left as it is", path)
		}
		if err := writeFileKeepingMode(target, []byte(body), 0o644); err != nil {
			return err
		}
		out.Status("Testing the configuration with crowdsec -t")
		if text, err := runLong(ctx, 2*time.Minute, "crowdsec", "-t"); err != nil {
			lines(out, text)
			// The collection installed above is not taken out again: it is
			// hub content any later acquisition of the log needs, and the
			// error says it stayed so nobody reads the job as a no-op.
			kept := ""
			if installed {
				kept = "; " + c.collection + " stayed installed"
			}
			if rerr := os.Remove(target); rerr != nil {
				return fmt.Errorf("crowdsec rejected the configuration and removing %s failed%s: %w", path, kept, rerr)
			}
			return fmt.Errorf("crowdsec rejected the configuration; %s was removed%s", path, kept)
		}
	}
	return reloadCrowdSec(ctx, out)
}

// acquisitionFor is the acquisition document for one log. sshd's log is
// syslog: its parser matches the syslog line's program.
func acquisitionFor(c crowdsecLogCandidate, log string) string {
	typ := c.service
	switch c.service {
	case "sshd":
		typ = "syslog"
	case "apache":
		typ = "apache2"
	}
	var b strings.Builder
	b.WriteString("# Written by Just Dashboard so CrowdSec reads the " + c.service + " log.\n")
	if strings.HasPrefix(log, "/") {
		b.WriteString("filenames:\n  - " + log + "\n")
	} else {
		b.WriteString("source: journalctl\njournalctl_filter:\n")
		for _, u := range c.units {
			b.WriteString("  - _SYSTEMD_UNIT=" + u + "\n")
		}
	}
	b.WriteString("labels:\n  type: " + typ + "\n")
	return b.String()
}

func reloadCrowdSec(ctx context.Context, out LineWriter) error {
	active, _ := unitActiveSince(ctx, "crowdsec")
	if !active {
		out.Status("CrowdSec is not running; it reads the change when it starts")
		return nil
	}
	out.Status("Reloading CrowdSec")
	if text, err := runLong(ctx, 2*time.Minute, "systemctl", "reload", "crowdsec"); err != nil {
		lines(out, text)
		return fmt.Errorf("the change is in place and CrowdSec did not reload it")
	}
	return nil
}

// CrowdSecLogService says the page has a log recipe for the service.
func CrowdSecLogService(service string) bool {
	return slices.ContainsFunc(crowdsecLogCandidates, func(c crowdsecLogCandidate) bool { return c.service == service })
}
