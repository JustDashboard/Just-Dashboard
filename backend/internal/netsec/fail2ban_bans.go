package netsec

import (
	"bufio"
	"context"
	"fmt"
	"strings"
	"sync"
	"time"
)

// JailBan is one ban the jail holds now, with when it began and when it ends.
type JailBan struct {
	IP    string    `json:"ip"`
	Since time.Time `json:"since,omitzero"`
	// Until is zero for a ban that never ends (bantime -1), which fail2ban
	// prints as the year 9999 rather than saying so.
	Until     time.Time `json:"until,omitzero"`
	Permanent bool      `json:"permanent,omitempty"`
}

// JailBans is the jail's ban list with times, capped like the status list.
type JailBans struct {
	Jail   string    `json:"jail"`
	Bans   []JailBan `json:"bans"`
	Capped bool      `json:"capped,omitempty"`
}

// JailBans asks the running jail for its bans with their times.
//
// `get <jail> banip --with-time` answers the same on every release this
// dashboard supports (0.11.2 to 1.1.1), one ban a line, in the server's own
// zone, which is the host's and so time.Local here:
//
//	203.0.113.9 	2026-12-11 12:46:38 + 600 = 2026-12-11 12:56:38
//	198.51.100.0/24 	2026-12-11 12:46:39 + -1 = 9999-12-31 23:59:59
func (s *Service) JailBans(ctx context.Context, jail string) (*JailBans, error) {
	return s.jailBansFrom(ctx, nil, jail)
}

func (s *Service) jailBansFrom(ctx context.Context, said f2bAnswers, jail string) (*JailBans, error) {
	if !jailNameRe.MatchString(jail) {
		return nil, fmt.Errorf("invalid jail name %q", jail)
	}
	out, err := said.ask(ctx, "get", jail, "banip", "--with-time")
	if err != nil {
		return nil, fmt.Errorf("%s", clientError(out, err))
	}
	bans, capped := parseBansWithTime(out, maxBannedListed, time.Local)
	return &JailBans{Jail: jail, Bans: bans, Capped: capped}, nil
}

// parseBansWithTime reads the --with-time answer, stopping after limit bans.
// A line it cannot read keeps its address with no times rather than being
// dropped, so the list never claims fewer bans than the jail holds.
func parseBansWithTime(out string, limit int, loc *time.Location) ([]JailBan, bool) {
	bans := []JailBan{}
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if len(bans) >= limit {
			return bans, true
		}
		fields := strings.Fields(line)
		if !IsBanTarget(fields[0]) {
			continue
		}
		ban := JailBan{IP: fields[0]}
		rest := strings.TrimSpace(strings.TrimPrefix(line, fields[0]))
		// "<since> + <seconds> = <until>"
		if start, tail, ok := strings.Cut(rest, " + "); ok {
			if t, err := time.ParseInLocation(time.DateTime, strings.TrimSpace(start), loc); err == nil {
				ban.Since = t
			}
			if secs, end, ok := strings.Cut(tail, " = "); ok {
				if strings.TrimSpace(secs) == "-1" {
					ban.Permanent = true
				} else if t, err := time.ParseInLocation(time.DateTime, strings.TrimSpace(end), loc); err == nil {
					ban.Until = t
				}
			}
		}
		bans = append(bans, ban)
	}
	return bans, false
}

// banTimesTTL is how long the merged list believes a jail's ban times: it is
// polled every half minute, and every jail is one start of the client.
const banTimesTTL = 15 * time.Second

// Fail2banBanTimes reads every named jail's bans with their times, keyed by
// jail and then by address as the merged list prints it, remembered for a few
// seconds and forgotten with the status after a change made here. A jail
// that does not answer is left out: its bans are still listed, without times.
func (s *Service) Fail2banBanTimes(ctx context.Context, jails []string) map[string]map[string]JailBan {
	s.f2b.mu.Lock()
	if s.f2b.times != nil && time.Since(s.f2b.timesAt) < banTimesTTL && hasEvery(s.f2b.times, jails) {
		times := s.f2b.times
		s.f2b.mu.Unlock()
		return times
	}
	began := s.f2b.changes
	s.f2b.mu.Unlock()

	said, questions := f2bAnswers{}, []string{}
	for _, jail := range jails {
		if jailNameRe.MatchString(jail) {
			questions = append(questions, "get "+jail+" banip --with-time")
		}
	}
	said.together(ctx, questions...)

	times := make(map[string]map[string]JailBan, len(jails))
	var mu sync.Mutex
	sem := make(chan struct{}, 4)
	var wg sync.WaitGroup
	for _, jail := range jails {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			bans, err := s.jailBansFrom(ctx, said, jail)
			if err != nil {
				return
			}
			byIP := make(map[string]JailBan, len(bans.Bans))
			for _, b := range bans.Bans {
				if p, ok := refusedPrefix(b.IP); ok {
					byIP[blockValue(p)] = b
				}
			}
			mu.Lock()
			times[jail] = byIP
			mu.Unlock()
		}()
	}
	wg.Wait()
	s.f2b.mu.Lock()
	defer s.f2b.mu.Unlock()
	if ctx.Err() == nil && began == s.f2b.changes {
		s.f2b.times, s.f2b.timesAt = times, time.Now()
	}
	return times
}

// hasEvery says the remembered times cover every jail asked about: a jail
// that has just banned its first address is read now, not in fifteen seconds.
func hasEvery(times map[string]map[string]JailBan, jails []string) bool {
	for _, jail := range jails {
		if _, ok := times[jail]; !ok {
			return false
		}
	}
	return true
}
