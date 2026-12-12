package netsec

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestMergeBlocksFoldsEnginesByAddressAndNamesCoveringRanges(t *testing.T) {
	f2b := &Fail2banStatus{Available: true, Running: true, Jails: []Jail{
		{Name: "sshd", BannedIPs: []string{"203.0.113.9", "198.51.100.4"}},
		{Name: "recidive", BannedIPs: []string{"203.0.113.9"}},
	}}
	decisions := []CrowdSecDecision{
		{ID: 11, Origin: "crowdsec", Scenario: "crowdsecurity/ssh-bf", Scope: "Ip", Value: "203.0.113.9", Type: "ban", Until: "2026-10-07T12:00:00Z"},
		{ID: 12, Origin: "cscli", Scenario: "manual", Scope: "Range", Value: "192.0.2.0/24", Type: "ban"},
		{ID: 13, Origin: "CAPI", Scenario: "crowdsecurity/http-probing", Scope: "Ip", Value: "198.51.100.200", Type: "ban"},
		{ID: 14, Origin: "CAPI", Scenario: "crowdsecurity/ssh-bf", Scope: "Ip", Value: "198.51.100.4", Type: "ban"},
		{ID: 15, Origin: "crowdsec", Scenario: "crowdsecurity/http-bf", Scope: "Ip", Value: "192.0.2.80", Type: "captcha"},
		{ID: 16, Origin: "lists", Scenario: "firehol", Scope: "Country", Value: "XX", Type: "ban"},
	}
	fw := &FirewallStatus{Available: true, Rules: []Rule{
		{Number: 1, Action: "DENY", Direction: "IN", From: "203.0.113.0/24"},
		{Number: 2, Action: "ALLOW", Direction: "IN", From: "Anywhere", Port: "22/tcp"},
		{Number: 3, Action: "REJECT", Direction: "IN", From: "192.0.2.77", Port: "443"},
		{Number: 4, Action: "DENY", Direction: "OUT", From: "Anywhere", To: "198.51.100.9"},
		{Number: 5, Action: "DENY", Direction: "IN", From: "2001:db8:bad::1 (v6)", IPv6: true},
	}}
	v := MergeBlocks(f2b, decisions, true, fw)

	by := map[string]BlockedEntry{}
	for _, e := range v.Entries {
		by[e.Value] = e
	}
	held := by["203.0.113.9"]
	if len(held.Sources) != 3 || strings.Join(held.Engines, ",") != "crowdsec,fail2ban" || strings.Join(held.CoveredBy, ",") != "203.0.113.0/24" {
		t.Fatalf("203.0.113.9=%+v", held)
	}
	// A fail2ban ban beside a community decision is listed, with the community
	// source named; a community decision nothing else touches is counted only.
	if e := by["198.51.100.4"]; len(e.Sources) != 2 || !e.Sources[1].Community {
		t.Fatalf("198.51.100.4=%+v", e)
	}
	if _, listed := by["198.51.100.200"]; listed || v.CommunityOnly != 1 {
		t.Fatalf("community-only listed=%v count=%d", listed, v.CommunityOnly)
	}
	if e := by["192.0.2.77"]; e.Sources[0].Engine != "firewall" || e.Sources[0].Detail != "reject to port 443" || strings.Join(e.CoveredBy, ",") != "192.0.2.0/24" {
		t.Fatalf("192.0.2.77=%+v", e)
	}
	if _, ok := by["2001:db8:bad::1"]; !ok {
		t.Fatal("an IPv6 deny was not folded")
	}
	if _, ok := by["192.0.2.80"]; ok {
		t.Fatal("a captcha was listed as a block")
	}
	if _, ok := by["198.51.100.9"]; ok {
		t.Fatal("an outbound deny was listed as a refused source")
	}
	// The most redundant entry leads.
	if v.Entries[0].Value != "203.0.113.9" {
		t.Fatalf("first=%+v", v.Entries[0])
	}
	if v.Distinct != 7 || v.Duplicated != 2 || v.Covered != 2 {
		t.Fatalf("distinct=%d duplicated=%d covered=%d", v.Distinct, v.Duplicated, v.Covered)
	}
	if v.Engines[0].Count != 3 || v.Engines[1].Count != 4 || v.Engines[2].Count != 3 {
		t.Fatalf("engines=%+v", v.Engines)
	}
}

// One address written three ways by three engines is one entry, in either
// family, and a network in one family never covers an address in the other.
func TestMergeBlocksFoldsIPv6AndMappedFormsAcrossEngines(t *testing.T) {
	f2b := &Fail2banStatus{Available: true, Running: true, Jails: []Jail{
		{Name: "sshd", BannedIPs: []string{"2001:DB8::7", "::ffff:192.0.2.6", "2001:db8:1::/48"}},
	}}
	decisions := []CrowdSecDecision{
		{ID: 1, Origin: "cscli", Scope: "Ip", Value: "2001:db8::7", Type: "ban"},
		{ID: 2, Origin: "cscli", Scope: "Range", Value: "::ffff:192.0.2.0/120", Type: "ban"},
	}
	fw := &FirewallStatus{Available: true, Rules: []Rule{
		{Number: 1, Action: "DENY", Direction: "IN", From: "2001:0db8:0000::0007 (v6)", IPv6: true},
		{Number: 2, Action: "DENY", Direction: "IN", From: "2001:db8:1:2::9 (v6)", IPv6: true},
	}}
	v := MergeBlocks(f2b, decisions, true, fw)
	by := map[string]BlockedEntry{}
	for _, e := range v.Entries {
		by[e.Value] = e
	}
	if e := by["2001:db8::7"]; len(e.Sources) != 3 {
		t.Errorf("2001:db8::7 written three ways: %+v", e)
	}
	if e := by["192.0.2.6"]; len(e.Sources) != 1 || strings.Join(e.CoveredBy, ",") != "192.0.2.0/24" {
		t.Errorf("mapped address: %+v", e)
	}
	if e := by["2001:db8:1:2::9"]; strings.Join(e.CoveredBy, ",") != "2001:db8:1::/48" {
		t.Errorf("IPv6 range: %+v", e)
	}
	if e := by["2001:db8::7"]; len(e.CoveredBy) != 0 {
		t.Errorf("covered across families or by a sibling: %+v", e)
	}
	if v.Distinct != 5 {
		t.Errorf("distinct = %d, entries %v", v.Distinct, v.Entries)
	}
}

// A campaign's worth of networks and addresses folds in linear time: every
// entry asks each prefix length once, not every range.
func TestMergeBlocksIsLinearInTheRanges(t *testing.T) {
	jails := make([]Jail, 0, 6)
	for j := range 6 {
		var banned []string
		for i := range 2000 {
			if i%2 == 0 {
				banned = append(banned, fmt.Sprintf("10.%d.%d.0/24", j, i/8))
			} else {
				banned = append(banned, fmt.Sprintf("2001:db8:%x:%x::/64", j, i))
			}
		}
		jails = append(jails, Jail{Name: fmt.Sprintf("jail%d", j), BannedIPs: banned})
	}
	f2b := &Fail2banStatus{Available: true, Running: true, Jails: jails}
	var decisions []CrowdSecDecision
	for i := range 500 {
		decisions = append(decisions, CrowdSecDecision{ID: int64(i), Origin: "crowdsec", Scope: "Ip",
			Value: fmt.Sprintf("10.%d.%d.%d", i%6, i%250, i%200+1), Type: "ban"})
	}
	started := time.Now()
	v := MergeBlocks(f2b, decisions, true, nil)
	if took := time.Since(started); took > 500*time.Millisecond {
		t.Errorf("12,500 entries took %s", took)
	}
	if !v.Truncated || len(v.Entries) != maxBlockEntries || v.Covered == 0 {
		t.Errorf("truncated=%v entries=%d covered=%d", v.Truncated, len(v.Entries), v.Covered)
	}
}

func TestMergeBlocksSaysWhichEnginesWereNotRead(t *testing.T) {
	v := MergeBlocks(&Fail2banStatus{Available: true}, nil, false, nil)
	if len(v.Entries) != 0 || v.Engines[0].Read || v.Engines[0].Note != "not running" || v.Engines[1].Read || v.Engines[2].Read || v.Engines[2].Note != "no firewall" {
		t.Fatalf("view=%+v", v)
	}
	if v := MergeBlocks(nil, nil, true, nil); v.Engines[0].Note != "not installed" || !v.Engines[1].Read {
		t.Fatalf("view=%+v", v)
	}
}

func TestBlockPrefixCanonicalisesMappedAndHostForms(t *testing.T) {
	for in, want := range map[string]string{
		"::ffff:203.0.113.9":   "203.0.113.9",
		"203.0.113.9/32":       "203.0.113.9",
		"203.0.113.77/24":      "203.0.113.0/24",
		"::ffff:192.0.2.0/120": "192.0.2.0/24",
		"2001:db8::1":          "2001:db8::1",
	} {
		p, ok := refusedPrefix(in)
		if !ok || blockValue(p) != want {
			t.Errorf("%s=%v,%v want %s", in, blockValue(p), ok, want)
		}
	}
	for _, bad := range []string{"Anywhere", "", "203.0.113.9/40"} {
		if _, ok := refusedPrefix(bad); ok {
			t.Errorf("accepted %q", bad)
		}
	}
}

// Raw iptables names its chain where ufw says IN, and its catch-all rules
// are from 0.0.0.0/0: the INPUT drop of an address is merged, the catch-all
// is not a range that covers every address.
func TestMergeBlocksReadsIptablesInputDropsAndSkipsCatchAlls(t *testing.T) {
	fw := &FirewallStatus{Available: true, Rules: []Rule{
		{Number: 1, Action: "DROP", Direction: "INPUT", From: "198.51.100.23"},
		{Number: 2, Action: "DROP", Direction: "INPUT", From: "0.0.0.0/0"},
		{Number: 3, Action: "REJECT", Direction: "INPUT", From: "::/0"},
		{Number: 4, Action: "DROP", Direction: "OUTPUT", From: "0.0.0.0/0", To: "192.0.2.9"},
	}}
	f2b := &Fail2banStatus{Available: true, Running: true, Jails: []Jail{{Name: "sshd", BannedIPs: []string{"203.0.113.9"}}}}
	v := MergeBlocks(f2b, nil, false, fw)
	if v.Distinct != 2 || v.Covered != 0 {
		t.Fatalf("distinct %d covered %d: %+v", v.Distinct, v.Covered, v.Entries)
	}
	for _, e := range v.Entries {
		if e.Value == "198.51.100.23" && e.Sources[0].Ref != "1" {
			t.Errorf("drop = %+v", e)
		}
		if len(e.CoveredBy) > 0 {
			t.Errorf("%s covered by %v", e.Value, e.CoveredBy)
		}
	}
}

func TestBanTimesLandOnTheJailThatHoldsTheAddress(t *testing.T) {
	f2b := &Fail2banStatus{Available: true, Running: true, Jails: []Jail{
		{Name: "sshd", BannedIPs: []string{"203.0.113.9", "2001:db8::7"}},
		{Name: "nginx", BannedIPs: []string{"203.0.113.9"}},
	}}
	v := MergeBlocks(f2b, nil, false, nil)
	since := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	v.AddBanTimes(map[string]map[string]JailBan{
		"sshd": {
			"203.0.113.9": {IP: "203.0.113.9", Since: since, Until: since.Add(10 * time.Minute)},
			"2001:db8::7": {IP: "2001:db8::7", Since: since, Permanent: true},
		},
	})
	for _, e := range v.Entries {
		for _, src := range e.Sources {
			switch {
			case e.Value == "203.0.113.9" && src.Ref == "sshd":
				if src.Since != "2026-12-11T12:00:00Z" || src.Until != "2026-12-11T12:10:00Z" {
					t.Errorf("sshd times = %+v", src)
				}
			case e.Value == "203.0.113.9" && src.Ref == "nginx":
				// Another jail's hold on the same address keeps its own times.
				if src.Since != "" || src.Until != "" {
					t.Errorf("nginx took sshd's times: %+v", src)
				}
			case e.Value == "2001:db8::7":
				if !src.Permanent || src.Until != "" {
					t.Errorf("permanent = %+v", src)
				}
			}
		}
	}
}
