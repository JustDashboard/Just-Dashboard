package netsec

import (
	"bufio"
	"compress/gzip"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// The sources the login record is read from, said in every answer so the page
// can name the one it used.
const (
	SourceWtmp    = "wtmp"
	SourceWtmpdb  = "wtmpdb"
	SourceBtmp    = "btmp"
	SourceJournal = "journal"
	SourceAuthLog = "auth.log"
	SourceSecure  = "secure"
	SourceLogind  = "logind"
	SourceUtmp    = "utmp"
)

// RecordUnavailable is the answer when nothing on the host can say: every
// source tried, by name, and the package that would bring the usual one back
// on this distribution when that can be told.
type RecordUnavailable struct {
	Tried   []string
	Package string
}

func (e *RecordUnavailable) Error() string {
	tried := strings.Join(e.Tried, ", ")
	if n := len(e.Tried); n > 1 {
		tried = strings.Join(e.Tried[:n-1], ", ") + " and " + e.Tried[n-1]
	}
	msg := "tried " + tried
	if e.Package != "" {
		msg += "; installing " + e.Package + " brings it back"
	}
	return msg
}

// hostPathOf is a host file as this process can open it. A variable so the
// tests can point the readers at a directory of captured files.
var hostPathOf = hostexec.HostPath

// rotations lists a log's rotated copies in dir, newest first: Debian's
// auth.log.1 and auth.log.2.gz, the RHEL family's secure-20261201.
func rotations(dir, base string) []string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	type rotated struct {
		path string
		at   time.Time
	}
	found := []rotated{}
	for _, entry := range entries {
		name := entry.Name()
		if !strings.HasPrefix(name, base) || name == base {
			continue
		}
		rest := strings.TrimSuffix(name[len(base):], ".gz")
		if !rotationSuffixRe.MatchString(rest) {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		found = append(found, rotated{filepath.Join(dir, name), info.ModTime()})
	}
	sort.Slice(found, func(i, j int) bool { return found[i].at.After(found[j].at) })
	out := make([]string, len(found))
	for i, r := range found {
		out[i] = r.path
	}
	return out
}

var rotationSuffixRe = regexp.MustCompile(`^(?:\.\d+|-\d{8})$`)

// authLogs are the syslog files sshd's lines land in, by the source name the
// page shows: Debian and Ubuntu's auth.log, the RHEL family's secure.
var authLogs = []struct{ source, path string }{
	{SourceAuthLog, "/var/log/auth.log"},
	{SourceSecure, "/var/log/secure"},
}

// hostLocation is the host's zone, which a traditional syslog line is written
// in and does not say. Read from the host's /etc/localtime; UTC when it cannot
// be, which is what most servers run in anyway.
var hostLocation = sync.OnceValue(func() *time.Location {
	data, err := os.ReadFile(hostPathOf("/etc/localtime"))
	if err != nil {
		return time.UTC
	}
	loc, err := time.LoadLocationFromTZData("host", data)
	if err != nil {
		return time.UTC
	}
	return loc
})

// authLogMaxBytes bounds how much of the auth log is read across its
// rotations. Every program that authenticates writes there, and the window is
// what is wanted; past this the read stops and says it was cut.
var authLogMaxBytes int64 = 256 << 20

// authLogMaxTime bounds the whole read of the auth log, a read again
// included. The byte bound keeps it to about ten seconds on a loaded host;
// this is the backstop for one slower than that.
var authLogMaxTime = 20 * time.Second

// authLogFirstShare is the part of authLogMaxTime the first read may take;
// the rest is the read again's. A variable so a test can stop the first read
// at once.
var authLogFirstShare = 0.75

// authLogCounted runs once the first read's files are counted and opened, for
// a test to rotate the log in between.
var authLogCounted = func() {}

// authLogPart is one file of an auth log and where its reading starts.
type authLogPart struct {
	path string
	info os.FileInfo
	// file is the file as it was opened when the budget was counted, so a
	// rotation between counting and reading changes nothing: a rename leaves
	// an open file where it was. Nil opens path.
	file *os.File
	// from is the byte the read starts at: past zero only for the oldest file
	// read, when the budget reaches into it partway.
	from int64
	// unpacked is how much of a compressed file's text is read.
	unpacked int64
}

// gzipAllowance is what a compressed rotation is charged against the bound for
// each byte it takes on disk: syslog text packs to about a tenth of its size.
const gzipAllowance = 10

// authLogRetryFloor is the least a read the time bound stopped tries again
// with, so a host slow enough to be stopped at once still shows its last
// lines. A variable so a test can make it small.
var authLogRetryFloor int64 = 1 << 20

// readAuthLog reads sshd's events since a moment from one auth log and its
// rotations, oldest file first, skipping files that end before since, and
// gives up by until (authLogMaxTime from now when zero) or when ctx ends. It
// reports whether the log exists at all, the oldest instant it holds, and
// whether a bound cut it.
//
// The byte bound is spent from the newest file back, so a cut drops the
// oldest part of the window and keeps the newest: a host taking tens of
// thousands of attempts a day fills the bound within the month, and a read
// that spent it on the first weeks reported the last day as quiet. A
// compressed rotation is read whole or not at all (its size unpacked is not
// known before reading), a plain one from the byte the budget reaches back
// to.
//
// The time bound stops a read slower than the bytes allow for. The files are
// read oldest first, so what a stopped read is missing is the newest: kept,
// it would have said the record ran from its first line to now with the last
// hours left out. So a read stopped at authLogFirstShare of the time is
// thrown away and the log read again from the newest back, an eighth of what
// it reached (at least authLogRetryFloor), which at the rate just seen takes
// an eighth of that time and has the rest to finish in. A read again that is
// stopped too is thrown away as well: the record then begins now, with
// nothing in it, rather than at a first line with the newest hours missing.
//
// A file that ends before the size it was counted at was cut short while it
// was read: logrotate's copytruncate copies the current file to auth.log.1
// and empties it, and the lines read were then fewer than were there, the
// newest among them. That read is thrown away too and the log read again as
// it now lies, with what the rate just seen gets through in half the time
// left. A read again torn as well keeps nothing and begins now.
func readAuthLog(ctx context.Context, path string, since, until time.Time) (events []AuthEvent, exists bool, oldest time.Time, capped bool, err error) {
	start := time.Now()
	if until.IsZero() {
		until = start.Add(authLogMaxTime)
	}
	host := hostPathOf(path)
	// The files are listed for each read: a rotation during the first one
	// renames them, and the read again takes them as they now lie.
	list := func() []string { return append([]string{host}, rotations(filepath.Dir(host), filepath.Base(host))...) }
	parts, exists, oldest, capped := planAuthLogSettled(list, since, authLogMaxBytes)
	authLogCounted()
	first := start.Add(time.Duration(float64(until.Sub(start)) * authLogFirstShare))
	events, read, gap, late, torn, n := foldAuthLog(ctx, parts, since, first)
	closeAuthLogParts(parts)
	if (late || torn) && ctx.Err() == nil {
		retry := n / 8
		if !late {
			retry = authLogMaxBytes
			if elapsed, left := time.Since(start), time.Until(until); elapsed > 0 && left < authLogMaxTime {
				if fit := float64(n) * float64(left) / float64(elapsed) / 2; fit < float64(retry) {
					retry = int64(fit)
				}
			}
		}
		if retry < authLogRetryFloor {
			retry = authLogRetryFloor
		}
		parts, exists, oldest, capped = planAuthLogSettled(list, since, retry)
		events, read, gap, late, torn, _ = foldAuthLog(ctx, parts, since, until)
		closeAuthLogParts(parts)
		if (late || torn) && ctx.Err() == nil {
			return []AuthEvent{}, exists, time.Now(), true, nil
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, exists, time.Time{}, false, err
	}
	capped = capped || gap
	if capped {
		// The record begins where the read did, not at the first line of a
		// file whose head the bound skipped, nor in a rotation never opened;
		// a read that kept no line begins now.
		if read.IsZero() {
			read = time.Now()
		}
		return events, exists, read, true, nil
	}
	if !read.IsZero() && (oldest.IsZero() || read.Before(oldest)) {
		oldest = read
	}
	return events, exists, oldest, false, nil
}

// authLogPlanTries is how many times the files are counted when a rotation
// keeps moving them as they are opened; the last count is taken as it is.
const authLogPlanTries = 3

// authLogOpening runs before each file is opened while the files are
// counted, for a test to rotate the log between two of them.
var authLogOpening = func(string) {}

// planAuthLogSettled counts the files (planAuthLog) as they lay when they were
// listed. The files are listed, then opened one by one, so a rotation in
// between opens one file under two names (auth.log, then the same file as
// auth.log.1) or none under the name the list held (auth.log.1, renamed to
// an auth.log.2 the list did not have), and a stretch of the log is read
// twice or not at all while the record says it reaches back past it. The
// names and the file each leads to are taken again once every file is open,
// and where a rotation changed them the files are counted again.
func planAuthLogSettled(list func() []string, since time.Time, budget int64) (parts []authLogPart, exists bool, oldest time.Time, capped bool) {
	for try := 1; ; try++ {
		files := list()
		before := authLogFilesNow(files)
		parts, exists, oldest, capped = planAuthLog(files, since, budget)
		if try == authLogPlanTries || authLogFilesNow(list()) == before {
			return parts, exists, oldest, capped
		}
		closeAuthLogParts(parts)
	}
}

// authLogFilesNow is each name of the log and the file it leads to now: a
// rotation renames at least one of them, whichever way logrotate runs (a new
// auth.log, or under copytruncate a new auth.log.1).
func authLogFilesNow(files []string) string {
	// By name: rotations sorts by time, and two files of one time can come
	// back in either order.
	names := slices.Sorted(slices.Values(files))
	var b strings.Builder
	for _, name := range names {
		b.WriteString(name)
		if info, err := os.Lstat(name); err == nil {
			if st, ok := info.Sys().(*syscall.Stat_t); ok {
				fmt.Fprintf(&b, " %d:%d", st.Dev, st.Ino)
			}
		}
		b.WriteByte('\n')
	}
	return b.String()
}

// planAuthLog is the parts of the files, newest first, that budget bytes
// reach back to, each opened as it is counted, whether any file exists, the
// oldest instant of a file left out as older than since, and whether the
// budget cut the window. The caller closes the parts.
func planAuthLog(files []string, since time.Time, budget int64) (parts []authLogPart, exists bool, oldest time.Time, capped bool) {
	// Each file once, whatever names it had while it was counted.
	seen := map[[2]uint64]bool{}
	for _, name := range files {
		authLogOpening(name)
		// Only a regular file is opened, and nothing else at the path: a
		// pipe left where a log was cannot hold the read, a device is not
		// set off, and a link is not followed (the syslog daemon writes
		// these files itself, in a directory its own account can write).
		file, info, err := openRegularNoWait(name, false)
		if err != nil {
			continue
		}
		if st, ok := info.Sys().(*syscall.Stat_t); ok {
			id := [2]uint64{uint64(st.Dev), st.Ino}
			if seen[id] {
				file.Close()
				continue
			}
			seen[id] = true
		}
		exists = true
		keep := false
		switch {
		case info.ModTime().Before(since):
			// Everything in it is older than the window, but its first
			// line still says how far back the record reaches.
			if first := firstSyslogTime(file, strings.HasSuffix(name, ".gz"), info.ModTime()); !first.IsZero() && (oldest.IsZero() || first.Before(oldest)) {
				oldest = first
			}
		case capped:
		case strings.HasSuffix(name, ".gz"):
			// Packed text is several times its size on disk; a file whose
			// text would not fit what is left is not started.
			cost := info.Size() * gzipAllowance
			if cost > budget {
				capped = true
				break
			}
			parts = append(parts, authLogPart{path: name, info: info, file: file, unpacked: cost})
			budget -= cost
			keep = true
		case info.Size() > budget:
			parts = append(parts, authLogPart{path: name, info: info, file: file, from: info.Size() - budget})
			budget, capped, keep = 0, true, true
		default:
			parts = append(parts, authLogPart{path: name, info: info, file: file})
			budget -= info.Size()
			keep = true
		}
		if !keep {
			file.Close()
		}
	}
	return parts, exists, oldest, capped
}

func closeAuthLogParts(parts []authLogPart) {
	for _, part := range parts {
		if part.file != nil {
			part.file.Close()
		}
	}
}

// foldAuthLog folds the parts oldest first, so a connection's lines arrive in
// order, and keeps the events since the moment. It reports the first instant
// of what it kept, whether a gap was left out, whether the deadline (none
// when zero) or ctx stopped the read, whether a file ended before the size it
// was counted at (cut short while it was read), and how many bytes of text it
// read. Either of the last two stops the fold.
//
// A compressed rotation that holds more text than its allowance is read only
// to the allowance, so its newest lines are missing: what came before it is
// let go, and the record begins at the next file. Kept, it would have counted
// a stretch with a hole in it as all there was.
func foldAuthLog(ctx context.Context, parts []authLogPart, since, deadline time.Time) (events []AuthEvent, read time.Time, gap, late, torn bool, n int64) {
	events = []AuthEvent{}
	fold := func() *sshdFolder {
		return newSSHDFolder(func(ev AuthEvent) {
			if !ev.At.Before(since) {
				events = append(events, ev)
			}
		})
	}
	f := fold()
	for i := len(parts) - 1; i >= 0 && !late && !torn; i-- {
		first, short, cut, ended, got := readAuthLogPart(ctx, parts[i], f, deadline)
		late, torn, n = cut, ended, n+got
		if short && !late {
			events, read, gap, f = events[:0], time.Time{}, true, fold()
			continue
		}
		if !first.IsZero() && (read.IsZero() || first.Before(read)) {
			read = first
		}
	}
	f.done()
	return events, read, gap, late, torn, n
}

// readAuthLogPart folds one file from its start byte, the first line after it
// when the start falls inside a line, and reports the first instant read,
// whether a compressed file held more text than it was allowed (and so was
// read short of its end), whether the deadline (none when zero) or ctx
// stopped the read, whether a plain file ended before the size it was
// counted at, and how many bytes of text it read.
func readAuthLogPart(ctx context.Context, part authLogPart, f *sshdFolder, deadline time.Time) (first time.Time, short, late, torn bool, n int64) {
	file := part.file
	if file == nil {
		opened, _, err := openRegularNoWait(part.path, false)
		if err != nil {
			return time.Time{}, false, false, false, 0
		}
		defer opened.Close()
		file = opened
	} else if _, err := file.Seek(0, io.SeekStart); err != nil {
		return time.Time{}, false, false, false, 0
	}
	var r io.Reader
	var counted *countingReader
	// limited reads a plain file to the size it had when the budget was
	// counted, so a log still being written does not stretch the bound; what
	// it has left once the read is over is what the file lost meanwhile.
	var limited *io.LimitedReader
	switch {
	case part.unpacked > 0:
		gz, err := gzip.NewReader(file)
		if err != nil {
			return time.Time{}, false, false, false, 0
		}
		counted = &countingReader{r: io.LimitReader(gz, part.unpacked)}
		r = counted
	case part.from > 0:
		if _, err := file.Seek(part.from, io.SeekStart); err != nil {
			return time.Time{}, false, false, false, 0
		}
		// Start at the line after the byte the budget reached, passing over
		// the rest of the line it falls in without holding it: that line can
		// be as long as anybody made it.
		limited = &io.LimitedReader{R: file, N: part.info.Size() - part.from}
		br := bufio.NewReaderSize(limited, 64<<10)
		for {
			_, err := br.ReadSlice('\n')
			if err == nil {
				break
			}
			if !errors.Is(err, bufio.ErrBufferFull) {
				return time.Time{}, false, false, limited.N > 0, 0
			}
		}
		r = br
	default:
		limited = &io.LimitedReader{R: file, N: part.info.Size()}
		r = limited
	}
	timed := &deadlineReader{ctx: ctx, r: r, deadline: deadline}
	_, first, _ = readSyslogSSHD(timed, syslogClock{loc: hostLocation(), ref: part.info.ModTime()}, f)
	torn = !timed.late && limited != nil && limited.N > 0
	return first, counted != nil && counted.n >= part.unpacked, timed.late, torn, timed.n
}

// deadlineReader ends its read once the deadline has passed or ctx has
// ended, says so, and counts what it read. A zero deadline is none.
type deadlineReader struct {
	ctx      context.Context
	r        io.Reader
	deadline time.Time
	late     bool
	n        int64
}

func (d *deadlineReader) Read(p []byte) (int, error) {
	if (!d.deadline.IsZero() && time.Now().After(d.deadline)) || (d.ctx != nil && d.ctx.Err() != nil) {
		d.late = true
		return 0, io.EOF
	}
	n, err := d.r.Read(p)
	d.n += int64(n)
	return n, err
}

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// firstSyslogTime is the time on a log's first line, from any program, read
// from the file as it was opened when it was counted: opened again by name,
// whatever had taken the name since would have been read, a pipe among them.
func firstSyslogTime(file *os.File, packed bool, ref time.Time) time.Time {
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return time.Time{}
	}
	var r io.Reader = file
	if packed {
		gz, err := gzip.NewReader(file)
		if err != nil {
			return time.Time{}
		}
		r = gz
	}
	sc := bufio.NewScanner(io.LimitReader(r, 64<<10))
	clock := syslogClock{loc: hostLocation(), ref: ref}
	for sc.Scan() {
		text := sc.Text()
		if m := syslogRFC3339Re.FindStringSubmatch(text); m != nil {
			if at, err := time.Parse(time.RFC3339Nano, normaliseOffset(m[1])); err == nil {
				return at.UTC()
			}
		}
		if m := syslogTraditionalRe.FindStringSubmatch(text); m != nil {
			if at, ok := clock.date(m[1], m[2], m[3]); ok {
				return at
			}
		}
	}
	return time.Time{}
}

// journalMaxLines bounds one read of sshd's lines from the journal. The read
// runs newest first, so a read that hits it holds the newest lines of the
// window: a record that starts later than the window does, and says so.
var journalMaxLines = 200000

// journalTimeout bounds the journal read. A public host's month can be
// hundreds of thousands of sshd lines, which journalctl reads at a few
// thousand a second on a loaded host; what it has read by then is kept.
const journalTimeout = 25 * time.Second

// errJournalSlow is a read the timeout stopped. Its output is what journalctl
// had written by then: newest first, it is the newest part of the window.
var errJournalSlow = errors.New("journalctl did not finish in time")

// runJournal is the subprocess, a variable so tests can hand in captured
// output instead.
var runJournal = func(ctx context.Context, args ...string) ([]byte, error) {
	bounded, cancel := context.WithTimeout(ctx, journalTimeout)
	defer cancel()
	cmd := hostexec.CommandOnHost(bounded, "journalctl", args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C", "SYSTEMD_PAGER=", "SYSTEMD_COLORS=0")
	out, err := cmd.Output()
	if err != nil && ctx.Err() == nil && bounded.Err() != nil {
		return out, errJournalSlow
	}
	return out, err
}

// sshdJournalArgs asks for sshd's lines since a moment, newest first so that
// a bound keeps the end of the window rather than its start, matched on the
// identifier: the unit is ssh.service on Debian and Ubuntu and sshd.service
// elsewhere, and a session's own lines can come from its scope rather than
// either, but the identifier is sshd's own wherever it runs.
func sshdJournalArgs(since time.Time) []string {
	return []string{
		"-q", "--no-pager", "-o", "short-unix", "-r",
		"--since", fmt.Sprintf("@%d", since.Unix()),
		"-n", fmt.Sprint(journalMaxLines),
		"SYSLOG_IDENTIFIER=sshd", "SYSLOG_IDENTIFIER=sshd-session", "SYSLOG_IDENTIFIER=sshd-auth",
	}
}

// journalReaches reports whether the journal holds anything at all from
// before a moment: a volatile journal (the RHEL family's default) begins at
// the last boot, and "attempts this week" from a journal that began on
// Tuesday is Tuesday onwards.
func journalReaches(ctx context.Context, at time.Time) bool {
	out, err := runJournal(ctx, "-q", "--no-pager", "-o", "short-unix", "-n", "1", "--until", fmt.Sprintf("@%d", at.Unix()))
	return err == nil && journalLineRe.Match(bytesTrimSpace(out))
}

func bytesTrimSpace(b []byte) []byte { return []byte(strings.TrimSpace(string(b))) }

// sshdScan is sshd's events since a moment, read from one source.
type sshdScan struct {
	Source string
	Since  time.Time
	// Covered reports that the source reaches back to Since. When it does
	// not, Oldest is where it begins.
	Covered bool
	Oldest  time.Time
	// Capped reports that a bound stopped the read, so counts are floors.
	Capped bool
	Events []AuthEvent
	at     time.Time
}

// scanJournal reads sshd's events from the journal.
func scanJournal(ctx context.Context, since time.Time) (*sshdScan, error) {
	out, err := runJournal(ctx, sshdJournalArgs(since)...)
	slow := errors.Is(err, errJournalSlow)
	if err != nil && !(slow && len(out) > 0) {
		return nil, err
	}
	scan := &sshdScan{Source: SourceJournal, Since: since, Events: []AuthEvent{}}
	lines, first, _ := readJournalSSHD(strings.NewReader(chronological(out, slow)), func(ev AuthEvent) {
		scan.Events = append(scan.Events, ev)
	})
	if lines == 0 && strings.TrimSpace(string(out)) != "" && !journalLineRe.Match(out) {
		return nil, errors.New("journalctl answered in a form this reader does not know")
	}
	scan.Capped = slow || lines >= journalMaxLines
	switch {
	case scan.Capped:
		scan.Oldest = first
	case journalReaches(ctx, since):
		scan.Covered = true
	case !first.IsZero():
		scan.Oldest = first
	default:
		// sshd said nothing in a journal that does not reach back across
		// the window: it begins where its first boot does. Without that the
		// window was read as covered and quiet, and a btmp holding the week
		// lost to a journal holding nothing.
		scan.Oldest = journalStart(ctx)
		if scan.Oldest.IsZero() {
			scan.Oldest = time.Now()
		}
	}
	return scan, nil
}

// journalStart is where the journal begins: the first entry of the oldest
// boot it lists.
func journalStart(ctx context.Context) time.Time {
	out, err := runJournal(ctx, "--list-boots", "-o", "json", "--no-pager")
	if err != nil {
		return time.Time{}
	}
	var start time.Time
	for _, boot := range parseJournalBoots(out, time.Time{}) {
		if boot.LoginTime != nil && (start.IsZero() || boot.LoginTime.Before(start)) {
			start = *boot.LoginTime
		}
	}
	return start
}

// chronological turns journalctl's newest-first answer back into the order
// sshd wrote it, which the folder needs to pair a session's lines. A read the
// timeout stopped can end partway through a line; that line is dropped.
func chronological(out []byte, cut bool) string {
	text := string(out)
	if cut {
		if i := strings.LastIndexByte(text, '\n'); i >= 0 {
			text = text[:i]
		} else {
			text = ""
		}
	}
	lines := strings.Split(strings.TrimRight(text, "\n"), "\n")
	for i, j := 0, len(lines)-1; i < j; i, j = i+1, j-1 {
		lines[i], lines[j] = lines[j], lines[i]
	}
	return strings.Join(lines, "\n") + "\n"
}

// scanAuthLogs reads sshd's events from the first auth log the host keeps,
// giving up by until or when ctx ends.
func scanAuthLogs(ctx context.Context, since, until time.Time) (*sshdScan, error) {
	for _, log := range authLogs {
		events, exists, oldest, capped, err := readAuthLog(ctx, log.path, since, until)
		if err != nil {
			return nil, err
		}
		if !exists {
			continue
		}
		scan := &sshdScan{Source: log.source, Since: since, Events: events}
		scan.Oldest, scan.Capped = oldest, capped
		scan.Covered = !oldest.IsZero() && !oldest.After(since)
		return scan, nil
	}
	return nil, nil
}

// sshdReadMax bounds one read of sshd's events, the journal and the auth log
// after it together: a journal that fails only at its own timeout leaves the
// auth log what is left of this, and never less than authLogLeast.
const sshdReadMax = 30 * time.Second

// authLogLeast is the least time the auth log is given after a journal that
// failed late.
const authLogLeast = 5 * time.Second

// sshdScanTTL is how long a scan answers again. The Failed attempts view, the
// findings and the history's join all read the same events, often within the
// same second as a page opens; the journal is read once for all of them.
const sshdScanTTL = 30 * time.Second

var sshdCache struct {
	mu   sync.Mutex
	scan *sshdScan
	// read is the read under way, which every request that asks while it
	// runs, for a window it covers, waits on rather than reading again.
	read *sshdRead
}

// sshdRead is one read of sshd's events shared by the requests waiting on
// it. It runs on its own context, so it is not stopped by the first request
// leaving while others still wait, and is stopped once none is left.
type sshdRead struct {
	since   time.Time
	done    chan struct{}
	scan    *sshdScan
	err     error
	waiters int
	stop    context.CancelFunc
	stopped bool
}

// sshdEvents is sshd's events since a moment, from the journal or, where it
// cannot be read, the auth log. A cached scan reaching further back answers a
// shorter question by filtering.
//
// Three panels opening at once share one read. A request waits for the read
// under way only while its own context lasts, so no request waits past
// sshdReadMax from the read's start, the time a read takes at most, and one
// that leaves stops waiting at once; the read stops when the last request
// waiting on it has left. A read under way that does not reach back far
// enough is waited out and then a longer one made.
func sshdEvents(ctx context.Context, since time.Time) (*sshdScan, error) {
	for {
		sshdCache.mu.Lock()
		if cached := sshdCache.scan; cached != nil && time.Since(cached.at) < sshdScanTTL && !cached.Since.After(since) {
			sshdCache.mu.Unlock()
			return cached.narrowed(since), nil
		}
		rd := sshdCache.read
		if rd == nil {
			rd = startSSHDRead(ctx, since)
		}
		serves := !rd.stopped && !rd.since.After(since)
		if serves {
			rd.waiters++
		}
		sshdCache.mu.Unlock()
		select {
		case <-rd.done:
		case <-ctx.Done():
		}
		if serves {
			sshdCache.mu.Lock()
			if rd.waiters--; rd.waiters == 0 && !rd.stopped {
				select {
				case <-rd.done:
				default:
					rd.stopped = true
					rd.stop()
				}
			}
			sshdCache.mu.Unlock()
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !serves {
			continue
		}
		if rd.err != nil {
			return nil, rd.err
		}
		return rd.scan.narrowed(since), nil
	}
}

// startSSHDRead begins a read for since; sshdCache.mu is held. The read keeps
// the context's values and not its end.
func startSSHDRead(ctx context.Context, since time.Time) *sshdRead {
	readCtx, stop := context.WithCancel(context.WithoutCancel(ctx))
	rd := &sshdRead{since: since, done: make(chan struct{}), stop: stop}
	sshdCache.read = rd
	safego.Once(nil, "sshd login read", func() {
		// A fault in the read comes back as its error, so the requests waiting
		// on done are answered rather than left hanging on a read that died.
		var scan *sshdScan
		err := safego.Try(nil, "sshd login read", func() (err error) {
			scan, err = readSSHDEvents(readCtx, since)
			return err
		})
		stop()
		sshdCache.mu.Lock()
		// Deferred, so nothing below can leave the lock held or the waiters
		// unanswered: the close runs first, then the unlock.
		defer sshdCache.mu.Unlock()
		defer close(rd.done)
		// A read forgotten while it ran (resetLoginCaches) is not cached.
		if err == nil && sshdCache.read == rd {
			scan.at = time.Now()
			sshdCache.scan = scan
		}
		rd.scan, rd.err = scan, err
		if sshdCache.read == rd {
			sshdCache.read = nil
		}
	})
	return rd
}

// readSSHDEvents is one read of sshd's events: the journal, else the auth log
// with what is left of sshdReadMax.
func readSSHDEvents(ctx context.Context, since time.Time) (*sshdScan, error) {
	began := time.Now()
	scan, err := scanJournal(ctx, since)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		until := began.Add(sshdReadMax)
		if left := time.Until(until); left > authLogMaxTime {
			until = time.Now().Add(authLogMaxTime)
		} else if left < authLogLeast {
			until = time.Now().Add(authLogLeast)
		}
		if scan, err = scanAuthLogs(ctx, since, until); err != nil {
			return nil, err
		}
	}
	if scan == nil {
		return nil, &RecordUnavailable{Tried: []string{"the journal", "/var/log/auth.log", "/var/log/secure"}}
	}
	if !scan.Covered && scan.Oldest.IsZero() {
		// The source does not reach back to since and gave nothing to say
		// where it does begin (the journal's read asks for its first boot;
		// an auth log with no sshd line has no such answer). Left zero, every
		// reader takes the window as covered and its empty count as exact; as
		// far as this read can say, the record begins now — and any btmp that
		// holds anything reaches further.
		scan.Oldest = time.Now()
	}
	return scan, nil
}

func (s *sshdScan) narrowed(since time.Time) *sshdScan {
	if !s.Since.Before(since) {
		return s
	}
	out := *s
	out.Since = since
	out.Events = make([]AuthEvent, 0, len(s.Events))
	for _, ev := range s.Events {
		if !ev.At.Before(since) {
			out.Events = append(out.Events, ev)
		}
	}
	out.Covered = s.Covered || (!s.Oldest.IsZero() && !s.Oldest.After(since))
	// A bound cuts the oldest end of a read: every line from Oldest to now
	// is held, so a window starting after Oldest is whole. One starting at
	// Oldest itself may share that moment with lines the bound left out.
	if s.Capped && !s.Oldest.IsZero() && s.Oldest.Before(since) {
		out.Capped = false
	}
	return &out
}

// resetLoginCaches forgets every cached read, for tests, and stops a read of
// sshd's events still under way and waits for it, so none reads the host's
// seams while a test puts them back.
func resetLoginCaches() {
	sshdCache.mu.Lock()
	sshdCache.scan = nil
	rd := sshdCache.read
	sshdCache.read = nil
	if rd != nil {
		rd.stopped = true
		rd.stop()
	}
	sshdCache.mu.Unlock()
	if rd != nil {
		<-rd.done
	}
	historyCache.mu.Lock()
	historyCache.entries = map[int]*historyEntry{}
	historyCache.mu.Unlock()
}

// historyPackage names the package that brings `last` to a host without one.
// Debian 13, Ubuntu 25.04 onwards and openSUSE replaced util-linux's wtmp
// tools with wtmpdb; everywhere else they are util-linux's.
func historyPackage(release osRelease) string {
	id, version := release.id, release.version
	like := " " + strings.Join(release.like, " ") + " "
	switch {
	case strings.HasPrefix(id, "opensuse") || strings.Contains(like, " suse "):
		return "wtmpdb"
	case id == "debian":
		if version == "" || versionAtLeast(version, 13) {
			return "wtmpdb"
		}
		return "util-linux"
	case id == "ubuntu":
		if versionAtLeast(version, 25.04) {
			return "wtmpdb"
		}
		return "util-linux"
	case strings.Contains(like, " debian ") || strings.Contains(like, " ubuntu "):
		return "wtmpdb or util-linux"
	case id == "":
		return ""
	default:
		return "util-linux"
	}
}

func versionAtLeast(version string, want float64) bool {
	var got float64
	if _, err := fmt.Sscanf(version, "%g", &got); err != nil {
		return false
	}
	return got >= want
}
