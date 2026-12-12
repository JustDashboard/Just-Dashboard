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
// just-dashboard-<service>.yaml in the acquisition_dir config.yaml names,
// which must be inside /etc/crowdsec; the configuration is tested with
// `crowdsec -t` before the reload, and a file that fails the test is removed
// with any directory the job made for it.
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
	// Where the file goes is settled before anything changes: a refusal
	// after the collection was installed said "nothing was written" of a
	// host the job had already changed.
	var acqDir string
	if gap.Problem == "unread" {
		dir, err := crowdsecAcquisitionTarget()
		if err != nil {
			return err
		}
		acqDir = dir
	}
	if hub == nil || !slices.Contains(hub.Collections, c.collection) {
		out.Status("Installing %s", c.collection)
		text, err := runLong(ctx, 5*time.Minute, "cscli", "collections", "install", c.collection)
		lines(out, text)
		if err != nil {
			return fmt.Errorf("cscli could not install %s", c.collection)
		}
	}
	if gap.Problem == "unread" {
		if err := writeCrowdSecAcquisition(ctx, acqDir, service, acquisitionFor(c, gap.Log), out); err != nil {
			return err
		}
	}
	return reloadCrowdSec(ctx, out)
}

// crowdsecAcquisitionTarget is the acquisition_dir config.yaml names, where
// the page may write into it: inside CrowdSec's own configuration directory,
// its links resolved. The dashboard writes as root through the host's root,
// and a configuration naming /etc/sudoers.d or /etc/cron.d (by mistake, or
// by a link inside /etc/crowdsec) would have had a file the engine reads
// written where sudo or cron reads it instead.
func crowdsecAcquisitionTarget() (string, error) {
	config := filepath.Join(crowdsecConfigDir, "config.yaml")
	_, dir, known := crowdsecAcquisitionConfig()
	switch {
	case !known:
		return "", fmt.Errorf("%s could not be read, so where CrowdSec reads its acquisition is not known; nothing was changed", config)
	case dir == "":
		return "", fmt.Errorf("%s names no acquisition_dir, so CrowdSec reads only its acquisition file; nothing was changed", config)
	}
	clean := filepath.Clean(dir)
	outside := fmt.Errorf("%s names %s as acquisition_dir, outside %s; the page writes only inside CrowdSec's own directory, nothing was changed",
		config, dir, crowdsecConfigDir)
	if !filepath.IsAbs(clean) || !strings.HasPrefix(clean, crowdsecConfigDir+"/") {
		return "", outside
	}
	root, err := crowdsecConfigRoot()
	if err != nil {
		return "", err
	}
	// The deepest part of the directory that exists, its links resolved,
	// must still be inside: the rest is made below it. Only a part that is
	// not there at all is passed over; one that is there and does not
	// resolve (a link to nothing, or to a path only the host has) is refused
	// rather than taken for missing.
	for existing := clean; existing != crowdsecConfigDir; existing = filepath.Dir(existing) {
		at := hostPathForNew(existing)
		if _, err := os.Lstat(at); errors.Is(err, os.ErrNotExist) {
			continue
		}
		if !insideDir(at, root) {
			return "", outside
		}
		break
	}
	return clean, nil
}

// crowdsecConfigRoot is CrowdSec's configuration directory as this process
// opens it, its links resolved.
func crowdsecConfigRoot() (string, error) {
	root, err := filepath.EvalSymlinks(hostPath(crowdsecConfigDir))
	if err != nil {
		return "", fmt.Errorf("%s could not be resolved; nothing was changed", crowdsecConfigDir)
	}
	return root, nil
}

// insideDir reports that path, its links resolved, is root or below it.
func insideDir(path, root string) bool {
	real, err := filepath.EvalSymlinks(path)
	return err == nil && (real == root || strings.HasPrefix(real, root+"/"))
}

// writeCrowdSecAcquisition writes the acquisition file into dir, tests the
// configuration and takes the file away again, and the directory if it made
// it, when crowdsec -t refuses it.
func writeCrowdSecAcquisition(ctx context.Context, acqDir, service, body string, out LineWriter) error {
	path := filepath.Join(acqDir, "just-dashboard-"+service+".yaml")
	out.Status("Writing %s", path)
	// Debian names acquis.d and ships none: the directory is made where the
	// configuration around it is, the host's.
	dir := hostPathForNew(acqDir)
	// The highest directory this makes, so a put-back takes away every one.
	made := ""
	for d := dir; d != "/" && d != "."; d = filepath.Dir(d) {
		if _, err := os.Lstat(d); !errors.Is(err, os.ErrNotExist) {
			break
		}
		made = d
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		removeMadeDirs(dir, made)
		return err
	}
	// Checked again where the file is written, now every level is there:
	// the collection install between the first check and this takes
	// minutes, and a level made through a link the first check could not
	// see into is seen here.
	root, err := crowdsecConfigRoot()
	if err != nil || !insideDir(dir, root) {
		removeMadeDirs(dir, made)
		return fmt.Errorf("%s leads outside %s; the page writes only inside CrowdSec's own directory, nothing was written",
			acqDir, crowdsecConfigDir)
	}
	target := filepath.Join(dir, filepath.Base(path))
	if _, err := os.Lstat(target); err == nil {
		return fmt.Errorf("%s already exists and does not name this log; it was left as it is", path)
	}
	if err := writeFileKeepingMode(target, []byte(body), 0o644); err != nil {
		removeMadeDirs(dir, made)
		return err
	}
	out.Status("Testing the configuration with crowdsec -t")
	if text, err := runLong(ctx, 2*time.Minute, "crowdsec", "-t"); err != nil {
		lines(out, text)
		if rerr := os.Remove(target); rerr != nil {
			return fmt.Errorf("crowdsec rejected the configuration and removing %s failed: %w", path, rerr)
		}
		removeMadeDirs(dir, made)
		return fmt.Errorf("crowdsec rejected the configuration; %s was removed", path)
	}
	return nil
}

// removeMadeDirs takes away the directories the job made, from dir up to
// top, each only while it is empty: anything somebody put there meanwhile
// stays.
func removeMadeDirs(dir, top string) {
	if top == "" {
		return
	}
	// A level MkdirAll did not get to is not there to take away; the
	// levels above it it did make still are.
	for d := dir; ; d = filepath.Dir(d) {
		if err := os.Remove(d); err != nil && !errors.Is(err, os.ErrNotExist) {
			return
		}
		if d == top || d == "/" {
			return
		}
	}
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

// hostPathForNew is where a host path that may not exist yet is made: under
// the first root holding its parent, so a directory the host lacks is not
// made in the dashboard's own filesystem instead.
func hostPathForNew(path string) string {
	if p := hostPath(path); p != path {
		return p
	}
	for dir := filepath.Dir(path); dir != "/" && dir != "."; dir = filepath.Dir(dir) {
		if p := hostPath(dir); p != dir {
			return strings.TrimSuffix(p, dir) + path
		}
	}
	return path
}

// CrowdSecLogService says the page has a log recipe for the service.
func CrowdSecLogService(service string) bool {
	return slices.ContainsFunc(crowdsecLogCandidates, func(c crowdsecLogCandidate) bool { return c.service == service })
}
