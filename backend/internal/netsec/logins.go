package netsec

import (
	"bufio"
	"context"
	"errors"
	"net"
	"os/exec"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// LoginRecord is one entry from the host's own login accounting.
//
// The Security page could previously only answer "who is signed in right
// now", which is the one moment an operator is not worried about. The
// question that matters on a machine exposed to the internet — who got in
// overnight, and how many people tried — is answered by the record the host
// has been keeping all along (wtmp, or wtmpdb where it replaced it, and the
// journal). Nothing here is recorded by the dashboard.
type LoginRecord struct {
	// Kind is "login" for a session, "boot" for a restart, "shutdown" for a
	// clean stop. Reboots come back from the same record and are worth
	// keeping: "the box rebooted at 04:12" explains the rows around it.
	Kind      string     `json:"kind"`
	User      string     `json:"user"`
	TTY       string     `json:"tty"`
	From      string     `json:"from"`
	LoginTime *time.Time `json:"loginTime,omitempty"`
	EndTime   *time.Time `json:"endTime,omitempty"`
	// Ended is how the session finished when there is no end time: "down"
	// for a shutdown, "crash" for a host that never got to write one, "gone"
	// for a session whose process vanished without logging out.
	Ended    string `json:"ended,omitempty"`
	Duration string `json:"duration,omitempty"`
	Active   bool   `json:"active"`
	// Method is how sshd let the account in (publickey, password,
	// keyboard-interactive/pam), joined from sshd's own line for the login.
	// It is the fact that tells "me with my key" from "somebody with a
	// password", and wtmp does not keep it.
	Method string `json:"method,omitempty"`
	// Key is the accepted key's type and fingerprint.
	Key string `json:"key,omitempty"`
	// FailedBefore counts refused attempts from the same address in the day
	// before this login: a password guessed is exactly a run of failures and
	// then an accept from the same place.
	FailedBefore int `json:"failedBefore,omitempty"`
	// First reports that the account has no earlier login in a record that
	// reaches at least two weeks further back.
	First bool `json:"first,omitempty"`
}

// LoginHistory is the login record as the page reads it: newest first, with
// where it came from.
type LoginHistory struct {
	Records []LoginRecord `json:"records"`
	// Source is wtmp, wtmpdb, journal, auth.log or secure.
	Source string `json:"source"`
	// Begins is where the record starts, when the source says.
	Begins time.Time `json:"begins,omitzero"`
	// More reports that the record holds older entries than were returned.
	More bool `json:"more"`
	// MethodsFrom names the source the sign-in methods were joined from, when
	// any were.
	MethodsFrom string `json:"methodsFrom,omitempty"`
	// MethodsSince is how far back that join reaches.
	MethodsSince time.Time `json:"methodsSince,omitzero"`
}

// MaxHistory is the most records one answer carries.
const MaxHistory = 2000

// LoginHistory reads the successful logins, newest first. Kept for the
// callers that want only the records (an account's page, the old route).
func (s *Service) LoginHistory(ctx context.Context, limit int) ([]LoginRecord, error) {
	h, err := s.LoginRecord(ctx, limit)
	if err != nil {
		return nil, err
	}
	return h.Records, nil
}

type historyEntry struct {
	at      time.Time
	history *LoginHistory
	err     error
}

// historyTTL is how long an answer is reused: the page polls, and the account
// pages read the same record.
const historyTTL = 15 * time.Second

var historyCache = struct {
	mu      sync.Mutex
	entries map[int]*historyEntry
	run     sync.Mutex
}{entries: map[int]*historyEntry{}}

// LoginRecord reads the login record from the first source the host has:
//
//  1. `last` — util-linux's reading wtmp, or, on Debian 13, Ubuntu 25.04
//     onwards and openSUSE, wtmpdb's own `last`, which reads
//     /var/lib/wtmpdb/wtmp.db and prints the same columns;
//  2. `wtmpdb last`, where the compatibility name is not installed;
//  3. sshd's accepted logins in the journal, and then in the auth log.
//
// The command runs on the host rather than in the container: the image has
// its own empty /var/log/wtmp, and reading that would report, with total
// confidence, that nobody has ever logged in.
func (s *Service) LoginRecord(ctx context.Context, limit int) (*LoginHistory, error) {
	if limit <= 0 {
		limit = 100
	}
	limit = min(limit, MaxHistory)
	historyCache.run.Lock()
	defer historyCache.run.Unlock()
	historyCache.mu.Lock()
	if e := historyCache.entries[limit]; e != nil && time.Since(e.at) < historyTTL {
		historyCache.mu.Unlock()
		return e.history, e.err
	}
	historyCache.mu.Unlock()
	h, err := readHistory(ctx, limit)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	historyCache.mu.Lock()
	historyCache.entries[limit] = &historyEntry{at: time.Now(), history: h, err: err}
	historyCache.mu.Unlock()
	return h, err
}

func readHistory(ctx context.Context, limit int) (*LoginHistory, error) {
	h, err := readLastTool(ctx, "last", nil, limit)
	if err != nil && ctx.Err() == nil {
		h, err = readLastTool(ctx, "wtmpdb", []string{"last"}, limit)
	}
	if err == nil {
		markFirstLogins(h)
		joinMethods(ctx, h)
		return h, nil
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	// No wtmp reader: sshd's own record of who it let in. It knows nothing
	// of console logins, and says so by being the source named.
	scan, scanErr := sshdEvents(ctx, time.Now().Add(-30*24*time.Hour))
	if scanErr != nil {
		return nil, &RecordUnavailable{
			Tried:   []string{"last", "wtmpdb", "the journal", "/var/log/auth.log", "/var/log/secure"},
			Package: historyPackage(readOSRelease()),
		}
	}
	h = historyFromEvents(scan, limit)
	h.Records = append(h.Records, journalBoots(ctx, scan.Since)...)
	sortRecords(h.Records)
	if len(h.Records) > limit {
		h.Records, h.More = h.Records[:limit], true
	}
	markFailedBefore(h.Records, scan.Events)
	return h, nil
}

// readLastTool runs a `last`, asking for ISO timestamps with their offset and
// the host's clock set to UTC, so a time is never read in this container's
// zone after being written in the host's. Older or smaller `last`s refuse the
// option; the long form and then the plain one are tried after it.
func readLastTool(ctx context.Context, tool string, prefix []string, limit int) (*LoginHistory, error) {
	n := strconv.Itoa(limit + 1)
	attempts := [][]string{
		{"-x", "-w", "--time-format", "iso", "-n", n},
		{"-x", "-F", "-w", "-n", n},
		{"-n", n},
	}
	var lastErr error
	for _, args := range attempts {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		out, err := hostCommand(ctx, tool, append(append([]string{}, prefix...), args...)...)
		cancel()
		if err == nil {
			h := parseLastHistory(string(out), limit)
			return h, nil
		}
		lastErr = err
		// A tool that is not there is not going to accept other options.
		if missingTool(err) {
			return nil, err
		}
	}
	return nil, lastErr
}

// missingTool reports an error that means the binary is not on the host:
// exec's own, or nsenter's exit 127 for a command it could not find.
func missingTool(err error) bool {
	if errors.Is(err, exec.ErrNotFound) {
		return true
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && (exit.ExitCode() == 127 || exit.ExitCode() == 126) {
		return true
	}
	return false
}

// FailedLogins lists recent refused attempts, newest first, as records: the
// old route and an account's page read them this way.
func (s *Service) FailedLogins(ctx context.Context, limit int) ([]LoginRecord, error) {
	report, err := failedAttempts(ctx, 30*24*time.Hour)
	if err != nil {
		return nil, err
	}
	out := make([]LoginRecord, 0, min(limit, len(report.attempts)))
	for i := len(report.attempts) - 1; i >= 0 && len(out) < limit; i-- {
		a := report.attempts[i]
		at := a.At
		out = append(out, LoginRecord{Kind: "login", User: a.User, TTY: "ssh", From: a.Address, LoginTime: &at, Method: a.Method})
	}
	return out, nil
}

// parseLastHistory reads a `last` listing and its footer: "wtmp begins …" from
// util-linux, "wtmpdb begins …" from wtmpdb, which is also how the source is
// told apart when the binary is called `last` either way.
func parseLastHistory(out string, limit int) *LoginHistory {
	h := &LoginHistory{Source: SourceWtmp}
	h.Records = parseLast(out, limit+1)
	if len(h.Records) > limit {
		h.Records, h.More = h.Records[:limit], true
	}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		for _, prefix := range []string{"wtmpdb begins ", "wtmp begins "} {
			if rest, ok := strings.CutPrefix(line, prefix); ok {
				if prefix == "wtmpdb begins " {
					h.Source = SourceWtmpdb
				}
				if at, used := parseLastTime(strings.Fields(rest)); used > 0 {
					h.Begins = *at
				}
			}
		}
	}
	return h
}

var weekdays = map[string]bool{
	"Mon": true, "Tue": true, "Wed": true, "Thu": true,
	"Fri": true, "Sat": true, "Sun": true,
}

// parseLast reads `last` output.
//
// The columns are padded rather than delimited, and the "from" column is empty
// for a console login, so splitting on width or on a fixed field count both
// break on real hosts. The timestamp is the reliable landmark: it starts with
// a weekday abbreviation, or is one ISO 8601 word, and everything before it is
// the user, the terminal and wherever they came from. A line without such a
// landmark is a header or a footer, and is skipped rather than guessed at.
func parseLast(out string, limit int) []LoginRecord {
	records := make([]LoginRecord, 0, min(limit, 256))
	scanner := bufio.NewScanner(strings.NewReader(out))
	for scanner.Scan() {
		line := strings.TrimRight(scanner.Text(), " \t")
		if line == "" || strings.Contains(line, " begins ") {
			continue
		}
		rec, ok := parseLastLine(line)
		if !ok {
			continue
		}
		records = append(records, rec)
		if len(records) >= limit {
			break
		}
	}
	return records
}

func isISOTime(field string) bool {
	return len(field) >= 19 && field[4] == '-' && field[10] == 'T'
}

func parseLastLine(line string) (LoginRecord, bool) {
	fields := strings.Fields(line)
	if len(fields) < 4 {
		return LoginRecord{}, false
	}
	// `last -x` lists runlevel changes, which are neither a session nor a
	// restart: "runlevel (to lvl 5)   6.8.0 …".
	if fields[0] == "runlevel" {
		return LoginRecord{}, false
	}
	start := -1
	for i := 2; i < len(fields); i++ {
		if weekdays[fields[i]] || isISOTime(fields[i]) {
			start = i
			break
		}
	}
	if start < 0 {
		return LoginRecord{}, false
	}

	rec := LoginRecord{Kind: "login", User: fields[0]}
	// A restart is not a session and does not have a terminal: its second
	// column is the literal words "system boot" (or "system down"), and the
	// column a session would use for its origin carries the kernel that came
	// up. Reading those two words as a tty leaves the kernel version in a
	// field labelled "from a terminal".
	if start > 3 && fields[1] == "system" && (fields[2] == "boot" || fields[2] == "down") {
		if fields[2] == "boot" {
			rec.Kind = "boot"
		} else {
			rec.Kind = "shutdown"
		}
		rec.From = strings.Join(fields[3:start], " ")
	} else {
		rec.TTY = fields[1]
		rec.From = strings.Join(fields[2:start], " ")
	}

	rest := fields[start:]
	at, used := parseLastTime(rest)
	if used == 0 {
		return LoginRecord{}, false
	}
	rec.LoginTime = at
	rest = rest[used:]

	rec.Duration = trimParens(rest)
	rest = dropParens(rest)
	// util-linux puts a dash between the two times; its ISO form leaves the
	// dash out before "still logged in".
	if len(rest) > 0 && rest[0] == "-" {
		rest = rest[1:]
	}
	if len(rest) == 0 {
		return rec, true
	}
	switch rest[0] {
	case "still":
		rec.Active = true
	case "down", "crash":
		rec.Ended = rest[0]
	case "gone":
		rec.Ended = "gone"
	default:
		if at, used := parseLastTime(rest); used > 0 {
			rec.EndTime = at
		}
	}
	return rec, true
}

// parseLastTime reads the timestamp at the head of fields — ISO 8601 with its
// offset, the long form -F prints, or the short form plain `last` does — and
// reports how many fields it consumed. The long and short forms carry no zone
// and are read as UTC, the zone the command is run in.
func parseLastTime(fields []string) (*time.Time, int) {
	if len(fields) == 0 {
		return nil, 0
	}
	if isISOTime(fields[0]) {
		if at, err := time.Parse(time.RFC3339, normaliseOffset(fields[0])); err == nil {
			at = at.UTC()
			return &at, 1
		}
		return nil, 0
	}
	// "Wed Aug 20 03:15:22 2026"
	if len(fields) >= 5 {
		if at, err := time.ParseInLocation("Mon Jan 2 15:04:05 2006", strings.Join(fields[:5], " "), time.UTC); err == nil {
			return &at, 5
		}
	}
	// "Wed Aug 20 03:15" — no year, so the one that does not put it in the
	// future. Rebuilt rather than year-shifted: the parsed value lands in year
	// zero, and adding years to a February date there walks into a leap day
	// that the current year may not have.
	if len(fields) >= 4 {
		if at, err := time.ParseInLocation("Mon Jan 2 15:04", strings.Join(fields[:4], " "), time.UTC); err == nil {
			now := time.Now().UTC()
			dated := time.Date(now.Year(), at.Month(), at.Day(), at.Hour(), at.Minute(), 0, 0, time.UTC)
			if dated.After(now.Add(24 * time.Hour)) {
				dated = time.Date(now.Year()-1, at.Month(), at.Day(), at.Hour(), at.Minute(), 0, 0, time.UTC)
			}
			return &dated, 4
		}
	}
	return nil, 0
}

func trimParens(fields []string) string {
	if len(fields) == 0 {
		return ""
	}
	last := fields[len(fields)-1]
	if strings.HasPrefix(last, "(") && strings.HasSuffix(last, ")") {
		return strings.Trim(last, "()")
	}
	return ""
}

func dropParens(fields []string) []string {
	if trimParens(fields) != "" {
		return fields[:len(fields)-1]
	}
	return fields
}

func sortRecords(records []LoginRecord) {
	sort.SliceStable(records, func(i, j int) bool {
		a, b := records[i].LoginTime, records[j].LoginTime
		if a == nil || b == nil {
			return a != nil
		}
		return a.After(*b)
	})
}

// historyFromEvents makes the login record out of sshd's accepted logins and
// the session ends after them, where no wtmp reader exists.
func historyFromEvents(scan *sshdScan, limit int) *LoginHistory {
	h := &LoginHistory{Source: scan.Source, MethodsFrom: scan.Source, MethodsSince: scan.Since}
	if !scan.Covered && !scan.Oldest.IsZero() {
		h.Begins = scan.Oldest
	}
	open := map[int]int{}
	for _, ev := range scan.Events {
		switch ev.Kind {
		case "accepted":
			at := ev.At
			h.Records = append(h.Records, LoginRecord{
				Kind: "login", User: ev.User, TTY: "ssh", From: ev.Address,
				LoginTime: &at, Method: ev.Method, Key: ev.Key,
			})
			open[ev.PID] = len(h.Records) - 1
		case "closed":
			i, ok := open[ev.PID]
			if !ok || h.Records[i].User != ev.User {
				continue
			}
			end := ev.At
			h.Records[i].EndTime = &end
			h.Records[i].Duration = durationWords(end.Sub(*h.Records[i].LoginTime))
			delete(open, ev.PID)
		}
	}
	sortRecords(h.Records)
	return h
}

// durationWords is `last`'s own "(HH:MM)" or "(D+HH:MM)" form.
func durationWords(d time.Duration) string {
	d = d.Round(time.Minute)
	days := int(d.Hours()) / 24
	hours := int(d.Hours()) % 24
	mins := int(d.Minutes()) % 60
	if days > 0 {
		return strconv.Itoa(days) + "+" + twoDigits(hours) + ":" + twoDigits(mins)
	}
	return twoDigits(hours) + ":" + twoDigits(mins)
}

func twoDigits(n int) string {
	if n < 10 {
		return "0" + strconv.Itoa(n)
	}
	return strconv.Itoa(n)
}

// journalBoots are the restarts the journal saw, for a record built from it.
func journalBoots(ctx context.Context, since time.Time) []LoginRecord {
	out, err := runJournal(ctx, "--list-boots", "-o", "json", "--no-pager")
	if err != nil {
		return nil
	}
	return parseJournalBoots(out, since)
}

// microsecondField pulls `"name":123` out of journalctl's boot list without a
// JSON decode of what may be a very long list.
func parseJournalBoots(out []byte, since time.Time) []LoginRecord {
	records := []LoginRecord{}
	text := string(out)
	for {
		i := strings.Index(text, `"first_entry":`)
		if i < 0 {
			break
		}
		text = text[i+len(`"first_entry":`):]
		end := strings.IndexAny(text, ",}")
		if end < 0 {
			break
		}
		usec, err := strconv.ParseInt(strings.TrimSpace(text[:end]), 10, 64)
		if err != nil {
			continue
		}
		at := time.UnixMicro(usec).UTC()
		if at.Before(since) {
			continue
		}
		records = append(records, LoginRecord{Kind: "boot", User: "reboot", LoginTime: &at})
	}
	return records
}

// markFirstLogins flags each login whose account has no earlier login in the
// record, where the record reaches at least two weeks before it: "an account
// signed in that never has before" is worth a look, and every account is new
// in a record that began on Tuesday.
//
// An answer cut at its limit (More) reaches only as far back as its oldest
// row, whatever the file's own start says: the logins past the cut are not
// here to have been seen, and an account whose last login was the 201st row
// was called new.
func markFirstLogins(h *LoginHistory) {
	oldest := h.Begins
	if oldest.IsZero() || h.More {
		oldest = time.Time{}
		for _, rec := range h.Records {
			if rec.LoginTime != nil && (oldest.IsZero() || rec.LoginTime.Before(oldest)) {
				oldest = *rec.LoginTime
			}
		}
	}
	if oldest.IsZero() {
		return
	}
	seen := map[string]bool{}
	// Oldest first, so "seen" means "logged in before this one".
	for i := len(h.Records) - 1; i >= 0; i-- {
		rec := &h.Records[i]
		if rec.Kind != "login" || rec.LoginTime == nil {
			continue
		}
		if !seen[rec.User] && rec.LoginTime.Sub(oldest) >= 14*24*time.Hour {
			rec.First = true
		}
		seen[rec.User] = true
	}
}

// methodJoinWindow is how far back the methods are joined for. It is the
// Failed attempts view's own default window, so one read of sshd's lines
// serves both; a wider window already read is used as it stands.
const methodJoinWindow = 7 * 24 * time.Hour

// joinMethods adds sshd's word for how each login authenticated, and the
// failures before it from the same address.
//
// A wtmp record and sshd's "Accepted" line are the same login when the account
// matches and they are seconds apart: sshd logs the accept, then opens the
// session that wtmp records. The address is matched as well when wtmp holds
// one; with UseDNS it holds a host name, and the account and the instant are
// what is left to go on. A login with two candidates is left without a method
// rather than given the wrong one.
func joinMethods(ctx context.Context, h *LoginHistory) {
	oldest := time.Now()
	for _, rec := range h.Records {
		if rec.Kind == "login" && rec.LoginTime != nil && rec.LoginTime.Before(oldest) {
			oldest = *rec.LoginTime
		}
	}
	since := oldest.Add(-time.Minute)
	if floor := time.Now().Add(-methodJoinWindow); since.Before(floor) {
		since = floor
	}
	if cached := freshSSHDScan(); cached != nil && cached.Since.Before(since) {
		since = cached.Since
	}
	scan, err := sshdEvents(ctx, since)
	if err != nil {
		return
	}
	h.MethodsFrom, h.MethodsSince = scan.Source, scan.Since
	if !scan.Covered && !scan.Oldest.IsZero() {
		h.MethodsSince = scan.Oldest
	}
	accepted := map[string][]AuthEvent{}
	for _, ev := range scan.Events {
		if ev.Kind == "accepted" {
			accepted[ev.User] = append(accepted[ev.User], ev)
		}
	}
	for _, list := range accepted {
		sort.Slice(list, func(a, b int) bool { return list[a].At.Before(list[b].At) })
	}
	for i := range h.Records {
		rec := &h.Records[i]
		if rec.Kind != "login" || rec.LoginTime == nil || rec.From == "" {
			continue
		}
		candidates := accepted[rec.User]
		// Events are in time order: find the first within the margin.
		at := *rec.LoginTime
		j := sort.Search(len(candidates), func(k int) bool { return !candidates[k].At.Before(at.Add(-acceptMargin)) })
		var match *AuthEvent
		ambiguous := false
		for ; j < len(candidates) && !candidates[j].At.After(at.Add(acceptMargin)); j++ {
			ev := &candidates[j]
			if net.ParseIP(rec.From) != nil && ev.Address != rec.From {
				continue
			}
			if match != nil {
				ambiguous = true
				break
			}
			match = ev
		}
		if match != nil && !ambiguous {
			rec.Method, rec.Key = match.Method, match.Key
		}
	}
	markFailedBefore(h.Records, scan.Events)
}

// acceptMargin is how far apart sshd's accept and wtmp's record of the same
// login can be: wtmp is written once the session's terminal is open, a moment
// after the accept, and both are to the second.
const acceptMargin = 5 * time.Second

func freshSSHDScan() *sshdScan {
	sshdCache.mu.Lock()
	defer sshdCache.mu.Unlock()
	if s := sshdCache.scan; s != nil && time.Since(s.at) < sshdScanTTL {
		return s
	}
	return nil
}

// markFailedBefore counts, for each login with an address, the refused
// attempts from that address in the day before it.
func markFailedBefore(records []LoginRecord, events []AuthEvent) {
	failures := map[string][]time.Time{}
	for _, ev := range events {
		if ev.Kind == "failed" && ev.Address != "" {
			failures[ev.Address] = append(failures[ev.Address], ev.At)
		}
	}
	if len(failures) == 0 {
		return
	}
	// A refused connection is reported when it ends, so the lines are not
	// strictly in the order the attempts were made.
	for _, times := range failures {
		sort.Slice(times, func(a, b int) bool { return times[a].Before(times[b]) })
	}
	for i := range records {
		rec := &records[i]
		if rec.Kind != "login" || rec.LoginTime == nil || rec.From == "" {
			continue
		}
		times := failures[rec.From]
		at := *rec.LoginTime
		lo := sort.Search(len(times), func(k int) bool { return !times[k].Before(at.Add(-24 * time.Hour)) })
		hi := sort.Search(len(times), func(k int) bool { return times[k].After(at) })
		rec.FailedBefore = max(hi-lo, 0)
	}
}
