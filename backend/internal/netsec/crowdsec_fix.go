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
// its links resolved as the host resolves them. The dashboard writes as root
// through the host's root, and a configuration naming /etc/sudoers.d or
// /etc/cron.d (by mistake, or by a link inside /etc/crowdsec) would have had
// a file the engine reads written where sudo or cron reads it instead.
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
	if !filepath.IsAbs(clean) || !strings.HasPrefix(clean, crowdsecConfigDir+"/") {
		return "", fmt.Errorf("%s names %s as acquisition_dir, outside %s; the page writes only inside CrowdSec's own directory, nothing was changed",
			config, dir, crowdsecConfigDir)
	}
	if _, _, _, err := crowdsecAcquisitionPlace(clean); err != nil {
		return "", fmt.Errorf("%s names %s as acquisition_dir, %w; the page writes only inside CrowdSec's own directory, nothing was changed",
			config, dir, err)
	}
	return clean, nil
}

// crowdsecAcquisitionPlace is where an acquisition directory inside
// /etc/crowdsec by name is on the host: the host root CrowdSec's directory is
// found under, that directory on the host with its links resolved, and the
// acquisition directory relative to it. Every level that is there is followed
// as the host follows it (an absolute link from the host's root, not this
// process's); the levels that are not there yet are taken as named, to be
// made. Where that leads outside CrowdSec's directory, or cannot be
// followed, the error says so.
func crowdsecAcquisitionPlace(acqDir string) (root, cfg, rel string, err error) {
	found := false
	for _, r := range hostRoots {
		if _, err := os.Stat(r + crowdsecConfigDir); err == nil {
			root, found = r, true
			break
		}
	}
	if !found {
		return "", "", "", fmt.Errorf("but %s is not there", crowdsecConfigDir)
	}
	if cfg, err = resolveInRoot(root, crowdsecConfigDir); err != nil {
		return "", "", "", fmt.Errorf("but %s could not be followed (%v)", crowdsecConfigDir, err)
	}
	real, err := resolveForNew(root, acqDir)
	if err != nil {
		return "", "", "", fmt.Errorf("which could not be followed (%v)", err)
	}
	if real != cfg && !strings.HasPrefix(real, cfg+"/") {
		return "", "", "", fmt.Errorf("which a link leads to %s, outside %s", real, crowdsecConfigDir)
	}
	rel, _ = filepath.Rel(cfg, real)
	return root, cfg, rel, nil
}

// writeCrowdSecAcquisition writes the acquisition file into dir, tests the
// configuration and takes the file away again, and the directories it made,
// when crowdsec -t refuses it.
//
// Where it goes is found again here, just before the write: the collection
// install since the first check takes minutes. Every step after that goes
// through an os.Root opened on CrowdSec's directory, which follows no link
// out of it, so a level swapped for a link after the check is refused rather
// than followed.
func writeCrowdSecAcquisition(ctx context.Context, acqDir, service, body string, out LineWriter) error {
	path := filepath.Join(acqDir, "just-dashboard-"+service+".yaml")
	out.Status("Writing %s", path)
	outside := func(why error) error {
		return fmt.Errorf("%s, the acquisition_dir, %v; the page writes only inside CrowdSec's own directory, nothing was written",
			acqDir, why)
	}
	root, cfg, rel, err := crowdsecAcquisitionPlace(acqDir)
	if err != nil {
		return outside(err)
	}
	dir, err := os.OpenRoot(root + cfg)
	if err != nil {
		return fmt.Errorf("%s could not be opened; nothing was written", crowdsecConfigDir)
	}
	defer dir.Close()
	// Debian names acquis.d and ships none: the levels that are not there
	// are made, and the highest of them remembered for a put-back.
	made := firstMissingLevel(dir, rel)
	if err := dir.MkdirAll(rel, 0o755); err != nil {
		removeMadeDirs(dir, rel, made)
		return outside(fmt.Errorf("which could not be made (%v)", err))
	}
	target := filepath.Join(rel, filepath.Base(path))
	file, err := dir.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if errors.Is(err, os.ErrExist) {
		return fmt.Errorf("%s already exists and does not name this log; it was left as it is", path)
	}
	if err != nil {
		removeMadeDirs(dir, rel, made)
		return outside(fmt.Errorf("where %s could not be written (%v)", filepath.Base(path), err))
	}
	_, werr := file.WriteString(body)
	if werr == nil {
		werr = file.Chmod(0o644)
	}
	if cerr := file.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		dir.Remove(target)
		removeMadeDirs(dir, rel, made)
		return fmt.Errorf("%s could not be written (%v); nothing was left", path, werr)
	}
	out.Status("Testing the configuration with crowdsec -t")
	if text, err := runLong(ctx, 2*time.Minute, "crowdsec", "-t"); err != nil {
		lines(out, text)
		if rerr := dir.Remove(target); rerr != nil {
			return fmt.Errorf("crowdsec rejected the configuration and removing %s failed: %w", path, rerr)
		}
		removeMadeDirs(dir, rel, made)
		return fmt.Errorf("crowdsec rejected the configuration; %s was removed", path)
	}
	return nil
}

// firstMissingLevel is the highest level of rel, under dir, that is not
// there: the one MkdirAll will make first, so everything from rel up to it
// is the job's own. Empty when every level is there.
func firstMissingLevel(dir *os.Root, rel string) string {
	at := ""
	for _, name := range strings.Split(rel, "/") {
		if name == "" || name == "." {
			continue
		}
		at = filepath.Join(at, name)
		if _, err := dir.Lstat(at); errors.Is(err, os.ErrNotExist) {
			return at
		}
	}
	return ""
}

// removeMadeDirs takes away the directories the job made, from rel up to
// top, each only while it is an empty directory: anything somebody put
// there meanwhile stays, and a level that is now something else is left.
// A level MkdirAll did not get to is not there and is stepped over.
func removeMadeDirs(dir *os.Root, rel, top string) {
	if top == "" {
		return
	}
	for d := rel; ; d = filepath.Dir(d) {
		st, err := dir.Lstat(d)
		switch {
		case errors.Is(err, os.ErrNotExist):
		case err != nil || !st.IsDir():
			return
		default:
			if dir.Remove(d) != nil {
				return
			}
		}
		if d == top || d == "." || d == "/" {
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

// CrowdSecLogService says the page has a log recipe for the service.
func CrowdSecLogService(service string) bool {
	return slices.ContainsFunc(crowdsecLogCandidates, func(c crowdsecLogCandidate) bool { return c.service == service })
}
