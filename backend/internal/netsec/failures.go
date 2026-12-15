package netsec

import (
	"context"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

// Attempt is one refused login, whatever recorded it.
type Attempt struct {
	At      time.Time
	User    string
	Address string
	Method  string
	Invalid bool
}

// Attacker is one address folded across the failed-login record.
//
// The listing answers "what was tried"; this answers "who is trying". Five
// hundred lines of the same address are one attacker, and the address on every
// page of the listing is the one worth a firewall rule rather than another
// ten-minute ban.
type Attacker struct {
	Address  string `json:"address"`
	Attempts int    `json:"attempts"`
	// Users are the account names tried from this address, most tried first.
	// "root, admin, ubuntu" is a scanner working through a wordlist; a single
	// real account name is somebody who knows the host.
	Users []string `json:"users"`
	// Accounts is how many distinct names it tried, of which Users is the
	// head.
	Accounts int       `json:"accounts"`
	First    time.Time `json:"first,omitzero"`
	Last     time.Time `json:"last,omitzero"`
}

// TriedAccount is one account name folded across the record: the names bots
// guess, and whether a real one is among them.
type TriedAccount struct {
	User      string `json:"user"`
	Attempts  int    `json:"attempts"`
	Addresses int    `json:"addresses"`
	// Invalid reports that sshd said the account does not exist. Only the
	// journal and the auth log know it; from btmp it is never set.
	Invalid bool      `json:"invalid,omitempty"`
	Last    time.Time `json:"last,omitzero"`
	// Exists reports that the host has an account by this name, filled in by
	// the caller that can read the host's accounts.
	Exists bool `json:"exists,omitempty"`
	// NoLogin reports that the account exists and its shell (nologin, false)
	// refuses a login: a service account a guess at the password cannot turn
	// into a shell.
	NoLogin bool `json:"noLogin,omitempty"`
}

// Breach is a login from an address that had been refused before it in the
// window: a run of failures and then an accept from the same place is what a
// guessed password looks like.
type Breach struct {
	Address  string    `json:"address"`
	User     string    `json:"user"`
	Method   string    `json:"method,omitempty"`
	At       time.Time `json:"at,omitzero"`
	Failures int       `json:"failures"`
}

// AttackSummary is the failed-login record turned into something to act on.
type AttackSummary struct {
	// Attempts counts every refused attempt inside the window, including the
	// ones with no address to fold under — a console prompt records none.
	Attempts  int `json:"attempts"`
	Addresses int `json:"addresses"`
	// WindowHours is how far back the count reaches.
	WindowHours int `json:"windowHours"`
	// Capped says a bound stopped the read, so every figure here is a floor
	// rather than a total.
	Capped    bool       `json:"capped"`
	Attackers []Attacker `json:"attackers"`
	// Since is the oldest attempt inside the window.
	Since *time.Time `json:"since,omitempty"`
	// Source is what the attempts were read from: journal, auth.log, secure
	// or btmp.
	Source string `json:"source"`
	// Begins is where the source starts when that is inside the window: a
	// journal kept in memory begins at the last boot, and "attempts this
	// week" from it is the attempts since then.
	Begins   *time.Time     `json:"begins,omitempty"`
	Accounts []TriedAccount `json:"accounts"`
	Breaches []Breach       `json:"breaches"`
}

type failureReport struct {
	source   string
	since    time.Time
	begins   time.Time
	capped   bool
	attempts []Attempt // oldest first
	accepted []AuthEvent
}

// failedAttempts reads the refused attempts in a window from the source that
// covers it best.
//
// The journal comes first: it is on every supported distribution, it can be
// read for exactly the window, and it knows what btmp does not — that an
// account does not exist, how it was tried, and that the same address got in
// afterwards. Where the journal does not reach back across the whole window
// (a journal kept in memory, as the RHEL family's is, begins at the last
// boot), btmp is read instead if it reaches further and is still being
// written: Debian 13, Ubuntu 25.04 onwards and openSUSE stopped writing it, and
// an empty btmp there is not a quiet week. The two are never added together,
// so no attempt is counted twice.
func failedAttempts(ctx context.Context, window time.Duration) (*failureReport, error) {
	now := time.Now()
	since := now.Add(-window)
	scan, scanErr := sshdEvents(ctx, since)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if scan != nil && scan.Covered && !scan.Capped {
		return reportFromScan(scan), nil
	}
	btmp, btmpOK := readBtmpReport(since)
	if btmpOK && (scan == nil || btmp.begins.IsZero() || btmp.begins.Before(scan.Oldest)) {
		return btmp, nil
	}
	if scan != nil {
		return reportFromScan(scan), nil
	}
	_ = scanErr
	return nil, &RecordUnavailable{Tried: []string{"the journal", "/var/log/auth.log", "/var/log/secure", "/var/log/btmp"}}
}

func reportFromScan(scan *sshdScan) *failureReport {
	r := &failureReport{source: scan.Source, since: scan.Since, capped: scan.Capped}
	if !scan.Covered && !scan.Oldest.IsZero() {
		r.begins = scan.Oldest
	}
	for _, ev := range scan.Events {
		switch ev.Kind {
		case "failed":
			r.attempts = append(r.attempts, Attempt{At: ev.At, User: ev.User, Address: ev.Address, Method: ev.Method, Invalid: ev.Invalid})
		case "accepted":
			r.accepted = append(r.accepted, ev)
		}
	}
	sort.SliceStable(r.attempts, func(i, j int) bool { return r.attempts[i].At.Before(r.attempts[j].At) })
	return r
}

// readBtmpReport reads btmp back to since. It is a candidate only while it is
// being written: a file last touched before the window began says nothing
// about the window.
func readBtmpReport(since time.Time) (*failureReport, bool) {
	info, err := os.Stat(hostPathOf("/var/log/btmp"))
	if err != nil || info.ModTime().Before(since) {
		return nil, false
	}
	r := &failureReport{source: SourceBtmp, since: since}
	covered, capped, oldest, ok := readBtmp(since, func(rec utmpRecord) {
		r.attempts = append(r.attempts, Attempt{At: rec.At, User: rec.User, Address: rec.Address})
	})
	// A btmp with no record in it says nothing about the window: logrotate
	// leaves an empty one behind on hosts whose sshd no longer writes it.
	if !ok || (!covered && oldest.IsZero()) {
		return nil, false
	}
	r.capped = capped
	if !covered {
		r.begins = oldest
	}
	// Read newest first; the fold wants them oldest first.
	for i, j := 0, len(r.attempts)-1; i < j; i, j = i+1, j-1 {
		r.attempts[i], r.attempts[j] = r.attempts[j], r.attempts[i]
	}
	return r, true
}

// summaryTTL keeps a fold for as long as the scan under it.
var summaryCache struct {
	mu      sync.Mutex
	at      time.Time
	window  time.Duration
	topN    int
	summary *AttackSummary
}

// FailedLoginSummary folds the refused attempts in a window by address and by
// account, with the logins that followed failures from the same address.
func (s *Service) FailedLoginSummary(ctx context.Context, window time.Duration, topN int) (*AttackSummary, error) {
	summaryCache.mu.Lock()
	if summaryCache.summary != nil && summaryCache.window == window && summaryCache.topN == topN && time.Since(summaryCache.at) < sshdScanTTL {
		sum := summaryCache.summary
		summaryCache.mu.Unlock()
		return sum, nil
	}
	summaryCache.mu.Unlock()
	report, err := failedAttempts(ctx, window)
	if err != nil {
		return nil, err
	}
	sum := summariseAttempts(report.attempts, window, time.Now(), topN)
	sum.Source = report.source
	sum.Capped = report.capped
	if !report.begins.IsZero() {
		begins := report.begins
		sum.Begins = &begins
	}
	accepted := report.accepted
	if report.source == SourceBtmp {
		// btmp knows nothing of who got in; wtmp does.
		if h, err := s.LoginRecord(ctx, 500); err == nil {
			for _, rec := range h.Records {
				if rec.Kind == "login" && rec.LoginTime != nil && rec.From != "" {
					accepted = append(accepted, AuthEvent{At: *rec.LoginTime, Kind: "accepted", User: rec.User, Address: rec.From, Method: rec.Method})
				}
			}
		}
	}
	sum.Breaches = breaches(report.attempts, accepted, time.Now().Add(-window))
	summaryCache.mu.Lock()
	summaryCache.at, summaryCache.window, summaryCache.topN, summaryCache.summary = time.Now(), window, topN, sum
	summaryCache.mu.Unlock()
	return sum, nil
}

// attackerUserNames is how many of the tried account names an attacker row
// carries. A scanner tries hundreds; the first few say what kind of scanner.
const attackerUserNames = 5

// triedAccountsShown is how many account names the by-account fold carries.
const triedAccountsShown = 25

// summariseAttempts is the folding itself, separated from the reading so the
// arithmetic can be tested without a host. One pass over the attempts, then a
// sort of the addresses and the names: linear in the record.
func summariseAttempts(attempts []Attempt, window time.Duration, now time.Time, topN int) *AttackSummary {
	if topN <= 0 {
		topN = 25
	}
	sum := &AttackSummary{Attackers: []Attacker{}, Accounts: []TriedAccount{}, Breaches: []Breach{}, WindowHours: int(window.Hours())}
	cutoff := now.Add(-window)
	byAddr := map[string]*Attacker{}
	users := map[string]map[string]int{}
	byUser := map[string]*TriedAccount{}
	userAddrs := map[string]map[string]bool{}
	for _, a := range attempts {
		if a.At.IsZero() || a.At.Before(cutoff) || a.At.After(now.Add(time.Minute)) {
			continue
		}
		sum.Attempts++
		if sum.Since == nil || a.At.Before(*sum.Since) {
			at := a.At
			sum.Since = &at
		}
		if a.User != "" {
			acc, ok := byUser[a.User]
			if !ok {
				acc = &TriedAccount{User: a.User}
				byUser[a.User] = acc
				userAddrs[a.User] = map[string]bool{}
			}
			acc.Attempts++
			acc.Invalid = acc.Invalid || a.Invalid
			if a.At.After(acc.Last) {
				acc.Last = a.At
			}
			if a.Address != "" {
				userAddrs[a.User][a.Address] = true
			}
		}
		if a.Address == "" {
			continue
		}
		at, ok := byAddr[a.Address]
		if !ok {
			at = &Attacker{Address: a.Address, Users: []string{}, First: a.At, Last: a.At}
			byAddr[a.Address] = at
			users[a.Address] = map[string]int{}
		}
		at.Attempts++
		if a.At.Before(at.First) {
			at.First = a.At
		}
		if a.At.After(at.Last) {
			at.Last = a.At
		}
		if a.User != "" {
			users[a.Address][a.User]++
		}
	}
	for addr, a := range byAddr {
		counts := users[addr]
		names := make([]string, 0, len(counts))
		for name := range counts {
			names = append(names, name)
		}
		sort.Slice(names, func(i, j int) bool {
			if counts[names[i]] != counts[names[j]] {
				return counts[names[i]] > counts[names[j]]
			}
			return names[i] < names[j]
		})
		a.Accounts = len(names)
		if len(names) > attackerUserNames {
			names = names[:attackerUserNames]
		}
		a.Users = names
		sum.Attackers = append(sum.Attackers, *a)
	}
	sum.Addresses = len(sum.Attackers)
	// Most persistent first, then most recent, then by address so the order
	// is stable between polls rather than map-random.
	sort.Slice(sum.Attackers, func(i, j int) bool {
		a, b := sum.Attackers[i], sum.Attackers[j]
		if a.Attempts != b.Attempts {
			return a.Attempts > b.Attempts
		}
		if !a.Last.Equal(b.Last) {
			return a.Last.After(b.Last)
		}
		return a.Address < b.Address
	})
	if len(sum.Attackers) > topN {
		sum.Attackers = sum.Attackers[:topN]
	}
	for name, acc := range byUser {
		acc.Addresses = len(userAddrs[name])
		sum.Accounts = append(sum.Accounts, *acc)
	}
	sort.Slice(sum.Accounts, func(i, j int) bool {
		a, b := sum.Accounts[i], sum.Accounts[j]
		if a.Attempts != b.Attempts {
			return a.Attempts > b.Attempts
		}
		return a.User < b.User
	})
	if len(sum.Accounts) > triedAccountsShown {
		sum.Accounts = sum.Accounts[:triedAccountsShown]
	}
	return sum
}

// guessable reports whether a login was let in by something a run of
// failures could have guessed: a password, PAM's keyboard-interactive, or a
// method the record does not name. A key cannot be guessed, and a client
// offering three keys before the right one is logged as failing with the
// first three: that is somebody's own agent, not a breach.
func guessable(method string) bool {
	return method == "" || method == "password" || strings.HasPrefix(method, "keyboard-interactive")
}

// breaches joins the accepted logins to the failures before them from the
// same address, inside the window. attempts are oldest first.
func breaches(attempts []Attempt, accepted []AuthEvent, cutoff time.Time) []Breach {
	failures := map[string][]time.Time{}
	for _, a := range attempts {
		if a.Address != "" && !a.At.Before(cutoff) {
			failures[a.Address] = append(failures[a.Address], a.At)
		}
	}
	out := []Breach{}
	for _, ev := range accepted {
		times := failures[ev.Address]
		if len(times) == 0 || ev.At.Before(cutoff) || !guessable(ev.Method) {
			continue
		}
		n := sort.Search(len(times), func(k int) bool { return times[k].After(ev.At) })
		if n == 0 {
			continue
		}
		out = append(out, Breach{Address: ev.Address, User: ev.User, Method: ev.Method, At: ev.At, Failures: n})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.After(out[j].At) })
	return out
}
