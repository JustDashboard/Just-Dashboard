package netsec

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Tuning a jail through fail2ban-client changes the running server and nothing
// else, so the setting is gone at the next restart.
//
// That is exactly the trap this codebase refuses elsewhere: a control whose
// effect quietly disappears is worse than no control, because the page goes on
// reporting the value somebody chose. The runtime call still happens first —
// it is what makes the change take effect now — and the same values are then
// written into a drop-in so they survive.
//
// fail2ban reads jail.conf, then jail.d/*.conf, then jail.local, then
// jail.d/*.local, and the last one wins. A .local file in jail.d is therefore
// the only place a write is guaranteed to beat whatever the distribution
// shipped, which is why the extension matters as much as the name.
const jailOverrideFile = "99-just-dashboard.local"

func jailOverridePath() string {
	if base := fail2banConfigDir(); base != "" {
		return filepath.Join(base, "jail.d", jailOverrideFile)
	}
	return ""
}

// JailParamResult separates the two halves, because they fail independently:
// the running server can accept a value that cannot be written to disk, and a
// stopped fail2ban can be configured for its next start.
type JailParamResult struct {
	Applied   bool   `json:"applied"`
	Persisted bool   `json:"persisted"`
	File      string `json:"file,omitempty"`
	Output    string `json:"output,omitempty"`
	Warning   string `json:"warning,omitempty"`
}

// SetJailParams changes one or more of a jail's parameters, now and for good.
func (s *Service) SetJailParams(ctx context.Context, jail string, params map[string]int) (*JailParamResult, error) {
	if err := writableJail(jail); err != nil {
		return nil, err
	}
	if len(params) == 0 {
		return nil, fmt.Errorf("no parameters given")
	}
	clean := map[string]int{}
	for param, value := range params {
		param = strings.ToLower(strings.TrimSpace(param))
		bounds, ok := jailParams[param]
		if !ok {
			return nil, fmt.Errorf("%q is not a parameter this dashboard sets", param)
		}
		if value < bounds.min || value > bounds.max {
			return nil, fmt.Errorf("%s must be between %d and %d", param, bounds.min, bounds.max)
		}
		clean[param] = value
	}

	res := &JailParamResult{}
	var outputs []string
	for _, param := range sortedParams(clean) {
		out, err := run(ctx, "fail2ban-client", "set", jail, param, strconv.Itoa(clean[param]))
		if err != nil {
			// A running server that has no such jail is not a jail to write
			// a section for: the section would sit in the drop-in for a jail
			// nobody has.
			if strings.Contains(out, "does not exist") {
				return nil, fmt.Errorf("fail2ban has no jail named %s", jail)
			}
			// A stopped fail2ban refuses the runtime call, which is not a
			// reason to skip the persistent half — the value is exactly what
			// it should start with next time.
			res.Warning = "The running server did not accept the change: " + err.Error()
			break
		}
		outputs = append(outputs, strings.TrimSpace(out))
		res.Applied = true
	}
	res.Output = strings.Join(outputs, "\n")

	path := jailOverridePath()
	if path == "" {
		res.Warning = "No /etc/fail2ban directory, so the change applies to the running server only and will be lost on restart."
		return res, nil
	}
	defer s.forgetFail2ban(jail)
	warn, err := s.updateOverride(ctx, path, func(previous string) string {
		return mergeJailOverrides(previous, jail, numeric(clean))
	})
	if err != nil {
		if !res.Applied {
			return nil, fmt.Errorf("neither the running server nor the file took it: %w", err)
		}
		res.Warning = "Applied to the running server, but not written to disk: " + err.Error()
		return res, nil
	}
	if warn != "" && res.Warning == "" {
		res.Warning = warn
	}
	res.Persisted, res.File = true, path
	return res, nil
}

// numeric renders the integer parameters as the strings the file holds. The
// merge takes strings because not every persisted value is a number —
// ignoreip is a list of addresses and needs the same drop-in.
func numeric(params map[string]int) map[string]string {
	out := make(map[string]string, len(params))
	for k, v := range params {
		out[k] = strconv.Itoa(v)
	}
	return out
}

// PersistJailValue writes one non-numeric parameter into the same drop-in.
//
// It exists for ignoreip, which had the exact problem this whole file was
// added to fix: fail2ban-client's addignoreip changes the running server and
// nothing else, so the allowlist an operator adds after banning themselves is
// gone at the next restart — silently, with the page still showing it.
func (s *Service) PersistJailValue(ctx context.Context, jail, param, value string) (string, error) {
	if err := writableJail(jail); err != nil {
		return "", err
	}
	path := jailOverridePath()
	if path == "" {
		return "", fmt.Errorf("no /etc/fail2ban directory")
	}
	if _, err := s.updateOverride(ctx, path, func(previous string) string {
		return mergeJailOverrides(previous, jail, map[string]string{param: value})
	}); err != nil {
		return "", err
	}
	return path, nil
}

// reservedSections are the configuration's own sections, which a jail's
// name in the address must never become: `[DEFAULT]` in the drop-in sets the
// value for every jail on the host, and fail2ban's test passes it.
var reservedSections = map[string]bool{"default": true, "includes": true, "definition": true, "init": true}

// writableJail says a name may be written into the drop-in as a jail's
// section. It is the read pattern without the configuration's own sections
// and without a leading dash or dot, which no packaged jail has.
func writableJail(jail string) error {
	if !jailNameRe.MatchString(jail) || strings.HasPrefix(jail, "-") || strings.HasPrefix(jail, ".") ||
		reservedSections[strings.ToLower(jail)] {
		return fmt.Errorf("invalid jail name %q", jail)
	}
	return nil
}

// updateOverride changes the drop-in through change and keeps the result
// only once fail2ban has read its whole configuration with it
// (`fail2ban-client -t`, every supported release has it): a file the next
// start refuses is a server that does not come back after a reboot, which is
// worse than a setting that did not stick.
//
// The candidate is tested in a copy of the configuration directory
// (`fail2ban-client -c <copy> -t`) and only then renamed over the live file,
// so the live file is never one fail2ban has not accepted: not while the test
// runs, not when the request that asked goes away part way, and not when this
// process dies between the write and the test. It used to be written first
// and put back after a refusal, and a request cancelled during the test
// failed the second test too, which read as "it was broken before" and kept
// the refused file. Writes are taken one at a time, so two changes at once
// cannot each merge into the file the other is replacing.
//
// A configuration that already failed before this change is not this
// change's fault — the Debian 12 host whose sshd jail names an auth.log it
// does not keep fails the test whatever the drop-in says — so where the live
// configuration fails on the same line the candidate does, the change is
// kept with a warning. A candidate that fails on another line is refused.
func (s *Service) updateOverride(ctx context.Context, path string, change func(previous string) string) (warning string, err error) {
	s.f2b.write.Lock()
	defer s.f2b.write.Unlock()
	raw, err := os.ReadFile(path)
	if err != nil && !os.IsNotExist(err) {
		return "", err
	}
	next := change(string(raw))
	if !s.Fail2banAvailable() {
		return "", writeJailOverride(path, next)
	}
	// Past this point the change is kept whole or not at all, whatever the
	// request does: the test runs on its own clock.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	dir := filepath.Dir(filepath.Dir(path))
	scratch, err := stageFail2banConfig(dir, path, next)
	if err != nil {
		return "", fmt.Errorf("the change could not be tested, so nothing was written: %w", err)
	}
	defer os.RemoveAll(scratch)
	out, terr := run(ctx, fail2banClient, "-c", hostConfigPath(scratch), "-t")
	if terr == nil {
		return "", writeJailOverride(path, next)
	}
	said := testFailure(out, terr)
	// Only a named line is the same failure. A test that said nothing (killed
	// at runOnHost's 30 seconds, or gone before it printed) says nothing of
	// the candidate, and two of them are not one configuration broken before.
	if bout, berr := run(ctx, fail2banClient, "-t"); said != unnamedTestFailure && berr != nil && testFailure(bout, berr) == said {
		if err := writeJailOverride(path, next); err != nil {
			return "", err
		}
		return "Written, though fail2ban's configuration does not load as it stands: " + said, nil
	}
	return "", fmt.Errorf("fail2ban refused it, so nothing was written: %s", said)
}

// scratchPrefix names the copies a test reads. fail2ban reads only the files
// it is pointed at (jail.d/*.conf, filter.d/<name>.conf …), never a
// dot-directory beside them.
const scratchPrefix = ".jd-test-"

// A configuration directory is a few hundred small files; one that is not
// is not copied.
const (
	scratchMaxFiles = 5000
	scratchMaxBytes = 32 << 20
)

// stageFail2banConfig copies the configuration directory into a scratch
// directory inside it, with the drop-in at path replaced by next, and returns
// the copy. Copies a dead process left behind go first: under the write lock
// none is this process's, but one younger than fail2banCopyLife may be
// another's still being read (a second backend on the same host, briefly,
// across an update), so it is left for a later status read. A copy that is
// not whole is an error, never a test: fail2ban run on an empty directory
// says "OK: configuration test is successful".
func stageFail2banConfig(dir, path, next string) (string, error) {
	sweepFail2banCopies(dir, fail2banCopyLife)
	rel, err := filepath.Rel(dir, path)
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") {
		return "", fmt.Errorf("%s is not inside %s", path, dir)
	}
	scratch, err := os.MkdirTemp(dir, scratchPrefix)
	if err != nil {
		return "", err
	}
	// Walked through its real name: a configuration directory that is itself
	// a link is not descended into by WalkDir, and the copy came out empty.
	root, err := filepath.EvalSymlinks(dir)
	if err == nil {
		err = (&f2bCopier{scratch: scratch, skip: rel, root: root}).tree(root, "", 0)
	}
	if err == nil {
		err = writeCandidate(scratch, rel, next)
	}
	if err == nil {
		if _, serr := os.Stat(filepath.Join(scratch, "jail.conf")); serr != nil {
			err = fmt.Errorf("%s has no jail.conf", dir)
		}
	}
	if err != nil {
		os.RemoveAll(scratch)
		return "", err
	}
	return scratch, nil
}

// sweepFail2banCopies removes the copies older than age and says how many
// are left. A copy outlives its test only when the process died during it;
// the next write and the status reads after a restart clear the ones no test
// can still be using (sweepLeftCopies).
func sweepFail2banCopies(dir string, age time.Duration) int {
	old, _ := filepath.Glob(filepath.Join(dir, scratchPrefix+"*"))
	left := 0
	for _, o := range old {
		if st, err := os.Lstat(o); err == nil && time.Since(st.ModTime()) >= age {
			if os.RemoveAll(o) == nil {
				continue
			}
		}
		left++
	}
	return left
}

// fail2banCopyLife is longer than any copy is read: updateOverride's clock,
// which bounds both of its tests.
const fail2banCopyLife = 2 * time.Minute

// sweepLeftCopies clears the copies a dead process left, from the status
// reads after a restart until none is left. A copy is only ever made and
// removed under the write lock, so while a write of this process holds it the
// copy there is its own and the sweep waits for a later read; and a copy
// younger than fail2banCopyLife (a crash just before a quick restart) is kept
// until a later read finds it older, rather than staying until somebody next
// tunes a jail.
func (s *Service) sweepLeftCopies() {
	if s.f2b.swept.Load() {
		return
	}
	dir := fail2banConfigDir()
	if dir == "" || !s.Fail2banAvailable() {
		s.f2b.swept.Store(true)
		return
	}
	if !s.f2b.write.TryLock() {
		return
	}
	defer s.f2b.write.Unlock()
	if sweepFail2banCopies(dir, fail2banCopyLife) == 0 {
		s.f2b.swept.Store(true)
	}
}

// writeCandidate writes the drop-in into the copy. Nothing on the way may be
// a link, and the file is created fresh: written through a link, the
// candidate would land in the live configuration before it was tested.
func writeCandidate(scratch, rel, next string) error {
	parent := filepath.Dir(filepath.Join(scratch, rel))
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	for p := parent; p != scratch && strings.HasPrefix(p, scratch); p = filepath.Dir(p) {
		if st, err := os.Lstat(p); err != nil || !st.IsDir() {
			return fmt.Errorf("%s is not a directory in the copy", strings.TrimPrefix(p, scratch))
		}
	}
	f, err := os.OpenFile(filepath.Join(scratch, rel), os.O_WRONLY|os.O_CREATE|os.O_EXCL|syscall.O_NOFOLLOW, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.WriteString(next); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}

// f2bCopier copies a configuration directory into scratch, leaving out skip
// (the drop-in, written as the candidate, whatever kind of entry it is) and
// every scratch copy. Each file keeps its permissions: action.d holds API
// keys, and a copy is no more readable than what it copies.
type f2bCopier struct {
	scratch, skip, root string
	files               int
	size                int64
}

// tree copies src into the copy at rel. A link to a directory is copied as a
// directory, as fail2ban reads through it: kept as a link, a write into the
// copy beneath it would reach the live files.
func (c *f2bCopier) tree(src, rel string, depth int) error {
	if depth > 4 {
		return fmt.Errorf("links under %s nest too deep to copy", src)
	}
	return filepath.WalkDir(src, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		sub, err := filepath.Rel(src, p)
		if err != nil || sub == "." {
			return err
		}
		name := filepath.Join(rel, sub)
		if strings.HasPrefix(d.Name(), scratchPrefix) {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if name == c.skip {
			return nil
		}
		if c.files++; c.files > scratchMaxFiles {
			return fmt.Errorf("more than %d files under %s", scratchMaxFiles, src)
		}
		target := filepath.Join(c.scratch, name)
		info, err := d.Info()
		if err != nil {
			return err
		}
		switch {
		case d.IsDir():
			return os.Mkdir(target, info.Mode().Perm()|0o700)
		case d.Type()&os.ModeSymlink != 0:
			return c.link(p, name, target, depth)
		case d.Type().IsRegular():
			return c.file(p, target, info)
		}
		return nil
	})
}

// link copies a link as fail2ban reads through it. Its text is never kept:
// the copy sits a level deeper, so a relative link would name another file
// there (jail.local -> ../shared/jail.local reads /etc/fail2ban/shared, not
// /etc/shared) and the test would read a configuration that is not the one
// in force. A link into the configuration names the same file in the copy,
// so one to the drop-in reads the candidate; a link to a file elsewhere is
// copied as that file; a dangling link, or one to anything but a file or a
// directory, is left out, which fail2ban reads the same as missing.
func (c *f2bCopier) link(p, name, target string, depth int) error {
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return nil
	}
	st, err := os.Stat(real)
	if err != nil {
		return nil
	}
	switch {
	case st.IsDir():
		if err := os.Mkdir(target, st.Mode().Perm()|0o700); err != nil {
			return err
		}
		return c.tree(real, name, depth+1)
	case !st.Mode().IsRegular():
		return nil
	}
	if in, err := filepath.Rel(c.root, real); err == nil && in != "." && !strings.HasPrefix(in, "..") &&
		!strings.HasPrefix(in, scratchPrefix) {
		to, err := filepath.Rel(filepath.Dir(target), filepath.Join(c.scratch, in))
		if err != nil {
			return err
		}
		return os.Symlink(to, target)
	}
	return c.file(real, target, st)
}

// file copies one regular file, counting it against the size bound before
// anything is read.
func (c *f2bCopier) file(p, target string, info os.FileInfo) error {
	if c.size += info.Size(); c.size > scratchMaxBytes {
		return fmt.Errorf("more than %d MiB under the configuration", scratchMaxBytes>>20)
	}
	// Without blocking, and only a regular file once open: a name swapped
	// for a FIFO after the listing would otherwise hold the write lock.
	in, err := os.OpenFile(p, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return err
	}
	defer in.Close()
	if st, err := in.Stat(); err != nil || !st.Mode().IsRegular() {
		return fmt.Errorf("%s is no longer a regular file", p)
	}
	out, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, io.LimitReader(in, info.Size())); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// hostConfigPath is where the host sees a path this process reaches through
// /host: the client runs on the host.
func hostConfigPath(p string) string {
	if rest, ok := strings.CutPrefix(p, "/host/"); ok {
		return "/" + rest
	}
	return p
}

// testFailure is the line `fail2ban-client -t` failed on, without the logger
// prefix and the closing "ERROR: test configuration failed".
func testFailure(out string, err error) string {
	for line := range strings.Lines(clientError(out, err)) {
		line = strings.TrimSpace(line)
		if line == "" || strings.Contains(line, "test configuration failed") || strings.Contains(line, "WARNING") {
			continue
		}
		return strings.TrimPrefix(line, "Failed during configuration: ")
	}
	return unnamedTestFailure
}

// unnamedTestFailure is a failed test that named no line.
const unnamedTestFailure = "the configuration test failed"

// JournalResult is what switching a jail to the journal did.
type JournalResult struct {
	File string `json:"file"`
	// Restarted says fail2ban was started again; Reloaded that only the jail
	// was, which keeps every other jail's bans in place.
	Restarted bool   `json:"restarted,omitempty"`
	Reloaded  bool   `json:"reloaded,omitempty"`
	Warning   string `json:"warning,omitempty"`
	// Undo is what became of the drop-in when the switch failed after its
	// write, for the audit: JournalPutBack, or JournalLeft where it could not
	// be put back or changed since. Empty for a switch that was kept.
	Undo string `json:"-"`
}

// What a switch that failed after its write did with the drop-in.
const (
	JournalPutBack = "put_back"
	JournalLeft    = "left"
)

// ReadJournal points a jail at the journal (`backend = systemd`), for a
// jail whose log file this host does not keep. It is written to the drop-in
// once fail2ban has tested it, then the running server reloads that jail
// alone (or its whole configuration, where the jail is not running), and a
// fail2ban that could not start because of it is started. It is done only
// when the jail answers afterwards.
//
// fail2ban reads the journal through the python3-systemd module, which the
// configuration test does not load: Debian 12's fail2ban installed without
// its recommended packages passed the test, then started with no jails at
// all ("Failed to initialize any backend for Jail 'sshd'") and the switch
// read as done. A host without systemd has no journal to read. Both are
// refused before anything is written.
func (s *Service) ReadJournal(ctx context.Context, jail string) (*JournalResult, error) {
	if err := writableJail(jail); err != nil {
		return nil, err
	}
	if !filterReadsJournal(jail) {
		return nil, fmt.Errorf("%s's filter names no journal match, so it cannot read the journal", jail)
	}
	if _, err := statOnHost("/run/systemd/system"); err != nil {
		return nil, fmt.Errorf("this host does not run systemd, so there is no journal for %s to read", jail)
	}
	python := fail2banPython()
	if out, err := run(ctx, python[0], append(python[1:], "-c", "import systemd.journal")...); err != nil {
		pkg := "python3-systemd"
		if readOSRelease().is("arch") {
			pkg = "python-systemd"
		}
		return nil, fmt.Errorf("fail2ban reads the journal through %s, which this host does not have (%s). Install %s, then try again",
			pkg, headLine(clientError(out, err)), pkg)
	}
	path := jailOverridePath()
	if path == "" {
		return nil, fmt.Errorf("no /etc/fail2ban directory")
	}
	defer s.forgetFail2ban(jail)
	var previous, written string
	warn, err := s.updateOverride(ctx, path, func(was string) string {
		previous = was
		written = mergeJailOverrides(was, jail, map[string]string{"backend": "systemd"})
		return written
	})
	if err != nil {
		return nil, err
	}
	// Written: from here the switch is taken up or put back whatever the
	// request does. A dropped browser would otherwise kill the reload
	// halfway, and the put-back's own reload would then never start, leaving
	// the jail down on the old file.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	res := &JournalResult{File: path, Warning: warn}
	// A tested file can still be one the server will not run, and where the
	// reload or start that follows the switch fails, the drop-in is put back
	// and that reload or start run again on it: kept, it would leave the jail,
	// or all of fail2ban, down over a change reported as failed. back says
	// whether what ran before answers again afterwards.
	undo := func(again []string, why string, back func() string) (*JournalResult, error) {
		var err error
		res.Undo, err = s.undoJournal(ctx, path, previous, written, again, why, back)
		return res, err
	}
	jailBack := func() string { return s.awaitJail(ctx, jail) }
	serverBack := func() string {
		if out, err := run(ctx, fail2banClient, "status"); err != nil {
			return headLine(clientError(out, err))
		}
		return ""
	}
	wasRunning := false
	switch {
	case runOK(ctx, fail2banClient, "status", jail):
		wasRunning = true
		if out, err := run(ctx, fail2banClient, "reload", jail); err != nil {
			return undo([]string{fail2banClient, "reload", jail},
				fmt.Sprintf("%s did not reload onto the journal (%s)", jail, clientError(out, err)), jailBack)
		}
		res.Reloaded = true
	case runOK(ctx, fail2banClient, "status"):
		// Running without this jail: a reload of the configuration starts the
		// jails it now has and keeps every other jail's bans, as a restart
		// would not.
		if out, err := run(ctx, fail2banClient, "reload"); err != nil {
			return undo([]string{fail2banClient, "reload"},
				fmt.Sprintf("fail2ban did not reload with %s on the journal (%s)", jail, clientError(out, err)), serverBack)
		}
		res.Reloaded = true
	default:
		// Nothing ran before, so nothing is waited for after a put-back.
		if out, err := run(ctx, "systemctl", "restart", "fail2ban.service"); err != nil {
			return undo([]string{"systemctl", "restart", "fail2ban.service"},
				fmt.Sprintf("fail2ban did not start with %s on the journal (%s)", jail, headLine(clientError(out, err))), nil)
		}
		res.Restarted = true
	}
	if said := s.awaitJail(ctx, jail); said != "" {
		// A jail that ran before the switch and does not now is put back. One
		// that was not running before (fail2ban stopped, or running without
		// it) is no worse for the change, which is kept and said.
		if wasRunning {
			return undo([]string{fail2banClient, "reload", jail},
				fmt.Sprintf("%s is not running on the journal (%s)", jail, said), jailBack)
		}
		return res, fmt.Errorf("written to %s, but %s is not running: %s", path, jail, said)
	}
	return res, nil
}

// undoJournal puts the drop-in back as it was before the switch and runs
// again on it the reload or start that failed. It takes the write lock every
// drop-in change takes, and leaves a file that is no longer the one the
// switch wrote as it is: another change landed on it since, and putting the
// old file back would undo that one too. back, when given, says whether what
// ran before the switch answers again (empty) or what the client said: a
// reload that exits cleanly can still leave a jail down, and "put back"
// alone would read as all well again.
func (s *Service) undoJournal(ctx context.Context, path, previous, written string, again []string, why string, back func() string) (string, error) {
	s.f2b.write.Lock()
	raw, err := os.ReadFile(path)
	switch {
	case err != nil && !os.IsNotExist(err):
		s.f2b.write.Unlock()
		return JournalLeft, fmt.Errorf("%s, and %s could not be read to put it back: %w", why, path, err)
	case string(raw) != written:
		s.f2b.write.Unlock()
		return JournalLeft, fmt.Errorf("%s; %s changed since the switch wrote it, so it was left as it is", why, path)
	}
	err = restoreOverride(path, previous)
	s.f2b.write.Unlock()
	if err != nil {
		return JournalLeft, fmt.Errorf("%s, and the previous %s could not be put back: %w", why, path, err)
	}
	if out, err := run(ctx, again[0], again[1:]...); err != nil {
		return JournalPutBack, fmt.Errorf("%s; %s was put back as it was, and running %s again on it failed too: %s",
			why, path, strings.Join(again, " "), headLine(clientError(out, err)))
	}
	if back != nil {
		if said := back(); said != "" {
			return JournalPutBack, fmt.Errorf("%s; %s was put back as it was and %s ran again on it, but it is still not running: %s",
				why, path, strings.Join(again, " "), said)
		}
	}
	return JournalPutBack, fmt.Errorf("%s; %s was put back as it was and %s ran again on it", why, path, strings.Join(again, " "))
}

// restoreOverride puts the drop-in back as it was, or removes it where there
// was none.
func restoreOverride(path, previous string) error {
	if previous == "" {
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			return err
		}
		return nil
	}
	return writeJailOverride(path, previous)
}

// journalSettle is how long a jail is waited for after a start: systemd
// answers a restart before fail2ban has opened its socket.
var journalSettle = 15 * time.Second

// awaitJail waits for a jail to answer its status, and says what the client
// last said where it never did.
func (s *Service) awaitJail(ctx context.Context, jail string) string {
	deadline := time.Now().Add(journalSettle)
	for {
		out, err := run(ctx, fail2banClient, "status", jail)
		if err == nil {
			return ""
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return headLine(clientError(out, err))
		}
		select {
		case <-ctx.Done():
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func runOK(ctx context.Context, name string, args ...string) bool {
	_, err := run(ctx, name, args...)
	return err == nil
}

// fail2banServers are where the server's script is installed.
var fail2banServers = []string{"/usr/bin/fail2ban-server", "/usr/local/bin/fail2ban-server", "/usr/sbin/fail2ban-server"}

// fail2banPython is the interpreter the host's fail2ban runs under, with its
// flags, from its server script's first line, or python3 where that cannot be
// read.
func fail2banPython() []string {
	for _, p := range fail2banServers {
		f, err := os.Open(hostPathOf(p))
		if err != nil {
			continue
		}
		head := make([]byte, 256)
		n, _ := f.Read(head)
		f.Close()
		if py := shebangInterpreter(string(head[:n])); len(py) > 0 {
			return py
		}
	}
	return []string{"python3"}
}

// shebangInterpreter reads "#!/usr/bin/python3 -s" as /usr/bin/python3 -s and
// "#!/usr/bin/env -S python3 -E" as python3 -E: the interpreter and the
// flags fail2ban runs it with, since -s (Rocky's) leaves out the user's
// site-packages, where a module the check found would not be fail2ban's.
func shebangInterpreter(head string) []string {
	line, _, _ := strings.Cut(head, "\n")
	rest, ok := strings.CutPrefix(line, "#!")
	if !ok {
		return nil
	}
	fields := strings.Fields(rest)
	if len(fields) > 0 && filepath.Base(fields[0]) == "env" {
		fields = fields[1:]
		for len(fields) > 0 && strings.HasPrefix(fields[0], "-") {
			fields = fields[1:]
		}
	}
	if len(fields) == 0 {
		return nil
	}
	argv := []string{fields[0]}
	for _, f := range fields[1:] {
		if !strings.HasPrefix(f, "-") || f == "-c" || f == "-m" {
			break
		}
		argv = append(argv, f)
	}
	return argv
}

func sortedParams(params map[string]int) []string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

// mergeJailOverrides rewrites one jail's section, leaving every other section
// exactly as it was.
//
// It is a merge rather than a rewrite because this file holds every jail the
// operator has tuned, and regenerating it from the one jail being edited would
// silently drop the rest. Unknown keys inside a section this dashboard owns
// are kept too: somebody may have added a line by hand, and eating it would be
// the same mistake in miniature.
func mergeJailOverrides(existing, jail string, params map[string]string) string {
	header := "[" + jail + "]"
	var out []string
	wrote := false
	inSection := false
	written := map[string]bool{}

	flushSection := func() {
		for _, param := range sortedStringParams(params) {
			if !written[param] {
				out = append(out, param+" = "+params[param])
				written[param] = true
			}
		}
	}

	sc := bufio.NewScanner(strings.NewReader(existing))
	for sc.Scan() {
		line := sc.Text()
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, "[") && strings.HasSuffix(trimmed, "]") {
			if inSection {
				flushSection()
				inSection = false
			}
			if trimmed == header {
				inSection, wrote = true, true
			}
			out = append(out, line)
			continue
		}
		if inSection {
			key, _, ok := strings.Cut(trimmed, "=")
			key = strings.ToLower(strings.TrimSpace(key))
			if ok {
				if value, managed := params[key]; managed {
					out = append(out, key+" = "+value)
					written[key] = true
					continue
				}
			}
		}
		out = append(out, line)
	}
	if inSection {
		flushSection()
	}
	if !wrote {
		if len(out) > 0 && strings.TrimSpace(out[len(out)-1]) != "" {
			out = append(out, "")
		}
		out = append(out, header)
		for _, param := range sortedStringParams(params) {
			out = append(out, param+" = "+params[param])
		}
	}

	body := strings.Join(out, "\n")
	if !strings.Contains(body, "# Written by Just Dashboard") {
		body = "# Written by Just Dashboard.\n" +
			"# fail2ban reads jail.d/*.local last, so these override whatever the\n" +
			"# distribution's own jail.conf and jail.d/*.conf set.\n" + body
	}
	return strings.TrimRight(body, "\n") + "\n"
}

func sortedStringParams(params map[string]string) []string {
	keys := make([]string, 0, len(params))
	for k := range params {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func writeJailOverride(path, content string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return swapInFile(path, ".jd-jail-*", []byte(content), 0o644)
}
