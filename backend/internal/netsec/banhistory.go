package netsec

import (
	"bufio"
	"context"
	"io"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// BanEvent is one ban or unban, read from fail2ban's own log.
//
// The jail status only ever lists the bans in force right now, and a ban
// expires — so the attack that filled the log at 04:00 and was banned for ten
// minutes leaves nothing behind by the time anyone looks. Rather than poll the
// jail and diff the set, which would invent events and miss every ban shorter
// than the polling interval, this reads the log fail2ban already writes. It is
// the record; the dashboard was simply not showing it.
type BanEvent struct {
	// Action is "ban" or "unban".
	Action string    `json:"action"`
	Jail   string    `json:"jail"`
	IP     string    `json:"ip"`
	At     time.Time `json:"at,omitzero"`
}

// Where fail2ban writes by default. A host that logs only to the journal has
// no file here, which is reported as "no readable record" rather than as an
// error — it is a configuration, not a fault.
var fail2banLogs = []string{
	"/var/log/fail2ban.log",
	"/var/log/fail2ban.log.1",
}

// banLine matches the lines fail2ban writes when it acts. The format has been
// stable across releases:
//
//	2026-08-20 03:15:22,123 fail2ban.actions [1234]: NOTICE  [sshd] Ban 203.0.113.9
//
// Only Ban and Unban are taken. "Found" lines are one per failed attempt and
// would bury the actions in noise; failed attempts are btmp's answer, and the
// Security page reads that separately.
var banLine = regexp.MustCompile(
	`^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})[,.]\d+\s+\S+\s+\[\d+\]:\s+\S+\s+\[([^\]]+)\]\s+(Ban|Unban)\s+(\S+)`)

// BanHistory returns recent ban activity, newest first.
func (s *Service) BanHistory(ctx context.Context, limit int) ([]BanEvent, error) {
	events, _ := s.banHistory(ctx, limit)
	return events, nil
}

// banHistory is BanHistory with where it read: the log file's path, or
// "journal" where fail2ban writes only to the journal — its logtarget is
// SYSTEMD-JOURNAL, or the host keeps no /var/log at all — and the file
// reading found nothing to open. A host that logged to the journal read as
// an empty history, and the page said nobody had ever been banned.
func (s *Service) banHistory(ctx context.Context, limit int) ([]BanEvent, string) {
	if limit <= 0 {
		limit = 100
	}
	events := []BanEvent{}
	source := ""
	// Oldest rotation first, so that if a log is mid-rotation the ordering
	// still comes out right after the sort below.
	for i := len(fail2banLogs) - 1; i >= 0; i-- {
		if ctx.Err() != nil {
			break
		}
		found, err := readBanLog(fail2banLogs[i])
		if err != nil {
			continue
		}
		source = fail2banLogs[0]
		events = append(events, found...)
	}
	if source == "" && s.Fail2banAvailable() {
		if out, err := run(ctx, "journalctl", "-u", "fail2ban.service", "-o", "short-unix", "--no-pager",
			"-n", strconv.Itoa(journalBanLines)); err == nil {
			events, source = parseJournalBans(out), "journal"
		}
	}
	sort.Slice(events, func(i, j int) bool { return events[i].At.After(events[j].At) })
	if len(events) > limit {
		events = events[:limit]
	}
	return events, source
}

// journalBanLines bounds the journal read: every failed attempt is a line
// there too, so the actions are the last few hundred of many thousands.
const journalBanLines = 20000

// journalBanRe finds an action in a journal message, whose prefix differs by
// logtarget and release ("fail2ban.actions [812]: NOTICE  [sshd] Ban …" or
// the bare "NOTICE [sshd] Ban …").
var journalBanRe = regexp.MustCompile(`\b(?:NOTICE|WARNING|INFO)\s+\[([^\]]+)\]\s+(Ban|Unban)\s+(\S+)\s*$`)

// parseJournalBans reads `journalctl -o short-unix`: the epoch seconds, the
// host, the identifier and the message, one line each. Linear in the input.
func parseJournalBans(out string) []BanEvent {
	events := []BanEvent{}
	for line := range strings.Lines(out) {
		// Most lines report a failed attempt. Only the two literal actions
		// in journalBanRe can contribute an event, even with tab separators.
		if !strings.Contains(line, "Ban") && !strings.Contains(line, "Unban") {
			continue
		}
		stamp, rest, ok := strings.Cut(strings.TrimSpace(line), " ")
		if !ok {
			continue
		}
		m := journalBanRe.FindStringSubmatch(rest)
		if m == nil {
			continue
		}
		secs, err := strconv.ParseFloat(stamp, 64)
		if err != nil {
			continue
		}
		at := time.Unix(0, int64(secs*float64(time.Second))).Truncate(time.Second)
		events = append(events, BanEvent{Action: strings.ToLower(m[2]), Jail: m[1], IP: m[3], At: at})
	}
	return events
}

// banLogTailBytes bounds how much of one log file is read. fail2ban writes a
// "Found" line for every failed attempt, so on a host under a sustained
// campaign the log runs to hundreds of megabytes — and the history panel, the
// offenders panel and the posture check each read it every minute or two. The
// tail holds the recent events, which are the ones every reader wants; the
// head is history nobody scrolls back to. A variable so a test can shrink it.
var banLogTailBytes int64 = 8 << 20

// readBanLog opens only a regular file, and nothing else at the path: the
// log lives in /var/log, which Ubuntu gives the syslog account's group, so
// that account can leave a pipe there, which opened plainly holds every poll
// of the page, or a link to a device, which this process would open as root
// (as the auth log's reader refuses them, planAuthLog).
func readBanLog(path string) ([]BanEvent, error) {
	f, _, err := openRegularNoWait(path, false)
	if err != nil {
		return nil, err
	}
	defer f.Close()

	var events []BanEvent
	scanner := bufio.NewScanner(f)
	// A single log line is short, but a corrupted file can present a very long
	// one; the default 64K limit would stop the scan there and silently
	// truncate the history.
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	if st, err := f.Stat(); err == nil && st.Size() > banLogTailBytes {
		if _, err := f.Seek(st.Size()-banLogTailBytes, io.SeekStart); err == nil {
			// The seek lands mid-line. The torn first line is dropped rather
			// than parsed: half a timestamp is not an event.
			scanner.Scan()
		}
	}
	for scanner.Scan() {
		if ev, ok := parseBanLine(scanner.Text()); ok {
			events = append(events, ev)
		}
	}
	return events, scanner.Err()
}

func parseBanLine(line string) (BanEvent, bool) {
	m := banLine.FindStringSubmatch(line)
	if m == nil {
		return BanEvent{}, false
	}
	// fail2ban writes its own local time with no zone. The shipped stack
	// mounts the host's /etc, so this process's local zone is the host's.
	at, err := time.ParseInLocation("2006-01-02 15:04:05", m[1], time.Local)
	if err != nil {
		return BanEvent{}, false
	}
	return BanEvent{
		Action: strings.ToLower(m[3]),
		Jail:   m[2],
		IP:     m[4],
		At:     at,
	}, true
}

// Offender is one address, summarised across the whole ban record.
//
// A ban list answers "who is banned"; the log answers "who keeps coming
// back", which is the more useful question and the one no panel in this class
// asks. An address banned eleven times in a week is not a passing scanner —
// it is somebody working through your host, and it is worth a permanent
// firewall rule rather than another ten-minute ban.
type Offender struct {
	IP    string    `json:"ip"`
	Bans  int       `json:"bans"`
	Jails []string  `json:"jails"`
	First time.Time `json:"first,omitzero"`
	Last  time.Time `json:"last,omitzero"`
}

// BanSummary is the ban record turned into something to read.
type BanSummary struct {
	Total     int        `json:"total"`
	Bans      int        `json:"bans"`
	Unbans    int        `json:"unbans"`
	Offenders []Offender `json:"offenders"`
	// ByJail counts bans per jail, so a jail that is doing all the work — or
	// none of it — is visible without reading the list.
	ByJail map[string]int `json:"byJail"`
	// PerDay is the ban count per calendar day, oldest first, for a sparkline.
	// A histogram of a week says "this started on Tuesday", which the list
	// cannot.
	PerDay []DayCount `json:"perDay"`
	Since  *time.Time `json:"since,omitempty"`
	// Source is where the record was read: the log file's path, "journal",
	// or empty where fail2ban left no record this host keeps.
	Source string `json:"source,omitempty"`
}

// BanOffenders folds the ban record and says where it was read.
func (s *Service) BanOffenders(ctx context.Context, events, top int) BanSummary {
	list, source := s.banHistory(ctx, events)
	sum := SummariseBans(list, top)
	sum.Source = source
	return sum
}

type DayCount struct {
	Day   string `json:"day"`
	Count int    `json:"count"`
}

// SummariseBans folds the ban log. Unbans are counted but do not contribute to
// an offender's tally: every ban is eventually followed by one, so counting
// both would double every number and make an expired ban look like a second
// attack.
func SummariseBans(events []BanEvent, topN int) BanSummary {
	if topN <= 0 {
		topN = 10
	}
	sum := BanSummary{Offenders: []Offender{}, ByJail: map[string]int{}, PerDay: []DayCount{}}
	sum.Total = len(events)
	byIP := map[string]*Offender{}
	byDay := map[string]int{}
	for _, e := range events {
		if e.Action != "ban" {
			sum.Unbans++
			continue
		}
		sum.Bans++
		sum.ByJail[e.Jail]++
		byDay[e.At.Format("2006-01-02")]++
		o, ok := byIP[e.IP]
		if !ok {
			o = &Offender{IP: e.IP, Jails: []string{}, First: e.At, Last: e.At}
			byIP[e.IP] = o
		}
		o.Bans++
		if e.At.Before(o.First) {
			o.First = e.At
		}
		if e.At.After(o.Last) {
			o.Last = e.At
		}
		if !slicesContains(o.Jails, e.Jail) {
			o.Jails = append(o.Jails, e.Jail)
		}
	}
	for _, o := range byIP {
		sort.Strings(o.Jails)
		sum.Offenders = append(sum.Offenders, *o)
	}
	// Most persistent first, then most recent, then by address so the order
	// is stable between polls rather than map-random.
	sort.Slice(sum.Offenders, func(i, j int) bool {
		a, b := sum.Offenders[i], sum.Offenders[j]
		if a.Bans != b.Bans {
			return a.Bans > b.Bans
		}
		if !a.Last.Equal(b.Last) {
			return a.Last.After(b.Last)
		}
		return a.IP < b.IP
	})
	if len(sum.Offenders) > topN {
		sum.Offenders = sum.Offenders[:topN]
	}
	days := make([]string, 0, len(byDay))
	for d := range byDay {
		days = append(days, d)
	}
	sort.Strings(days)
	for _, d := range days {
		sum.PerDay = append(sum.PerDay, DayCount{Day: d, Count: byDay[d]})
	}
	for _, e := range events {
		if sum.Since == nil || e.At.Before(*sum.Since) {
			at := e.At
			sum.Since = &at
		}
	}
	return sum
}

func slicesContains(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}
