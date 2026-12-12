package netsec

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The crowdsec-v<version>-* fixtures were captured from the
// crowdsecurity/crowdsec images run in a throwaway container with a test
// log, two bouncers added by hand (one that pulled once, one that never
// did) and bans, a captcha and a range added with cscli. v1.4.6 is the
// version Debian 12, Debian 13, Ubuntu 24.04 and 26.04 package. API keys
// were removed and container addresses replaced with documentation ones.

var crowdsecVersions = []string{"1.4.6", "1.5.5", "1.6.4", "1.8.3"}

func fixtureIfAny(t *testing.T, name string) (string, bool) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		return "", false
	}
	return string(b), true
}

func TestCrowdSecVersionAndLAPIOnEveryVersion(t *testing.T) {
	for _, version := range crowdsecVersions {
		t.Run(version, func(t *testing.T) {
			out := testdata(t, "crowdsec-v"+version+"-version.txt")
			if m := crowdsecVersionRe.FindStringSubmatch(out); m == nil || m[1] != version {
				t.Fatalf("version = %v", m)
			}
			l := parseLAPIStatus(testdata(t, "crowdsec-v"+version+"-lapi.txt"), nil)
			if !l.Reachable || l.URL != "http://0.0.0.0:8080" || l.Error != "" {
				t.Fatalf("lapi = %+v", l)
			}
		})
	}
	l := parseLAPIStatus("Loaded credentials from /etc/crowdsec/local_api_credentials.yaml\nTrying to authenticate with username localhost on http://127.0.0.1:8080/\nlevel=fatal msg=\"failed to authenticate to Local API (LAPI): dial tcp 127.0.0.1:8080: connect: connection refused\"\n", errors.New("exit status 1"))
	if l.Reachable || l.URL != "http://127.0.0.1:8080" || !strings.Contains(l.Error, "connection refused") || strings.Contains(l.Error, "level=") {
		t.Fatalf("unreachable lapi = %+v", l)
	}
}

// Every version prints revoked and no valid: every bouncer used to read as
// having an invalid key. 1.4 and 1.5 date a bouncer's last pull at its
// creation where it never pulled; 1.6 prints null.
func TestCrowdSecBouncersOnEveryVersion(t *testing.T) {
	for _, version := range crowdsecVersions {
		t.Run(version, func(t *testing.T) {
			raw := testdata(t, "crowdsec-v"+version+"-bouncers.txt")
			if strings.Contains(raw, `"valid"`) {
				t.Fatal("the fixture has a valid field; it was captured to have none")
			}
			b, err := parseCrowdSecBouncers(raw)
			if err != nil || len(b) != 2 {
				t.Fatalf("bouncers = %+v, %v", b, err)
			}
			fw, nginx := b[0], b[1]
			if fw.Name != "jd-test-firewall-bouncer" || !fw.Valid || fw.Revoked || fw.LastPull == "" || fw.IPAddress != "127.0.0.1" {
				t.Fatalf("firewall = %+v", fw)
			}
			if nginx.Name != "jd-test-nginx-bouncer" || !nginx.Valid || nginx.LastPull != "" {
				t.Fatalf("never pulled = %+v", nginx)
			}
			if strings.Contains(fmt.Sprintf("%+v", b), "redacted") {
				t.Fatal("an API key reached the view")
			}
		})
	}
	b, _ := parseCrowdSecBouncers(`[{"name":"old","revoked":true,"last_pull":null},{"name":"legacy","valid":false}]`)
	if b[1].Valid || !b[1].Revoked || b[0].Valid {
		t.Fatalf("revoked = %+v", b)
	}
}

func TestCrowdSecMetricsOnEveryVersion(t *testing.T) {
	for _, version := range crowdsecVersions {
		t.Run(version, func(t *testing.T) {
			m, ok := parseCrowdSecMetrics(testdata(t, "crowdsec-v"+version+"-metrics.txt"))
			if !ok {
				t.Fatal("metrics not read")
			}
			// One detection and four bans by hand; no Central API in the
			// container, so nothing from the community.
			c := m.counts
			if c.Local != 1 || c.Manual != 4 || c.Community != 0 || c.Lists != 0 || c.Other != 0 {
				t.Fatalf("counts = %+v", c)
			}
			a, ok := m.acquisition["file:/var/log/test/auth.log"]
			if !ok || a.reads != 8 || a.parsed != 8 {
				t.Fatalf("acquisition = %+v", m.acquisition)
			}
		})
	}
	// The community blocklist and a subscribed list, as an engine with the
	// Central API reports them.
	m, ok := parseCrowdSecMetrics(`{"decisions":{"http:scan":{"CAPI":{"ban":15002}},"ssh:bruteforce":{"CAPI":{"ban":4100},"crowdsec":{"ban":3}},"firehol_l1":{"lists:firehol_l1":{"ban":900}}}}`)
	if !ok || m.counts.Community != 19102 || m.counts.Local != 3 || m.counts.Lists != 900 || fmt.Sprint(m.counts.ListNames) != "[firehol_l1]" {
		t.Fatalf("counts = %+v", m.counts)
	}
	for _, bad := range []string{"", "not json", `{"acquisition":{}}`, "{}{}"} {
		if _, ok := parseCrowdSecMetrics(bad); ok {
			t.Fatalf("read %q", bad)
		}
	}
}

func TestCrowdSecHubOnEveryVersion(t *testing.T) {
	for _, version := range crowdsecVersions {
		out, ok := fixtureIfAny(t, "crowdsec-v"+version+"-hub.txt")
		if !ok {
			continue
		}
		t.Run(version, func(t *testing.T) {
			h := parseCrowdSecHub(out)
			if h == nil || !containsString(h.Collections, "crowdsecurity/linux") || !containsString(h.Collections, "crowdsecurity/sshd") || h.Scenarios < 2 || h.Parsers < 6 {
				t.Fatalf("hub = %+v", h)
			}
			// 1.5.5's image installs items the hub has since replaced:
			// cscli marks them update-available, and the page offers Upgrade.
			outdated := 0
			for _, item := range h.Attention {
				if item.Status != "outdated" {
					t.Fatalf("attention = %+v", item)
				}
				outdated++
			}
			if want := map[string]int{"1.5.5": 3}[version]; outdated != want {
				t.Fatalf("%d outdated, want %d: %+v", outdated, want, h.Attention)
			}
		})
	}
	h := parseCrowdSecHub(`{"collections":[{"name":"crowdsecurity/nginx","local_version":"0.1","status":"enabled,update-available"}],"parsers":[{"name":"me/custom","status":"enabled,local"},{"name":"crowdsecurity/sshd-logs","local_version":"2.0","status":"enabled,tainted"}],"scenarios":[{"name":"crowdsecurity/http-probing","status":"update-available"}]}`)
	if h == nil || len(h.Attention) != 3 || h.Attention[0].Status != "outdated" || h.Attention[0].Kind != "collection" || h.Attention[1].Status != "tainted" || h.Attention[2].Name != "crowdsecurity/http-probing" {
		t.Fatalf("attention = %+v", h)
	}
}

func TestCrowdSecConsoleOnEveryVersion(t *testing.T) {
	tests := []struct {
		fixture string
		want    *CrowdSecConsole
	}{
		// Without Central API credentials 1.4 to 1.6 refuse outright.
		{"crowdsec-v1.4.6-console.txt", &CrowdSecConsole{}},
		{"crowdsec-v1.6.4-console.txt", &CrowdSecConsole{}},
		{"crowdsec-v1.8.3-console.txt", &CrowdSecConsole{Registered: true, EnrolledKnown: true}},
	}
	for _, tc := range tests {
		c := parseConsoleStatus(testdata(t, tc.fixture), errors.New("exit status 1"))
		if tc.fixture == "crowdsec-v1.8.3-console.txt" {
			c = parseConsoleStatus(testdata(t, tc.fixture), nil)
		}
		if c == nil || *c != *tc.want {
			t.Errorf("%s: %+v", tc.fixture, c)
		}
	}
	if c := parseConsoleStatus(`{"custom":true,"manual":false,"tainted":true}`, nil); c == nil || !c.Registered || c.EnrolledKnown {
		t.Fatalf("sharing options only = %+v", c)
	}
	if c := parseConsoleStatus("level=fatal msg=\"unknown command\"", errors.New("exit status 1")); c != nil {
		t.Fatalf("an unknown answer = %+v", c)
	}
}

// Decisions and alerts read the same on every version; a manual ban is an
// alert of its own and says so.
func TestCrowdSecDecisionsAndAlertsOnEveryVersion(t *testing.T) {
	for _, version := range []string{"1.4.6", "1.6.4"} {
		t.Run(version, func(t *testing.T) {
			d, alerts, err := parseDecisionAlerts(testdata(t, "crowdsec-v"+version+"-decisions.txt"), crowdsecNow())
			if err != nil || len(d) != 5 || alerts != 5 {
				t.Fatalf("decisions = %d over %d alerts, %v", len(d), alerts, err)
			}
			scopes := map[string]int{}
			for _, x := range d {
				scopes[x.Scope]++
				if x.Simulated || x.Until == "" {
					t.Fatalf("decision = %+v", x)
				}
			}
			// cscli decisions add --scope country is a decision a firewall
			// bouncer cannot install.
			if scopes["Ip"] != 3 || scopes["Range"] != 1 || scopes["Country"] != 1 {
				t.Fatalf("scopes = %v", scopes)
			}
			a, err := parseCrowdSecAlerts(testdata(t, "crowdsec-v"+version+"-alerts.txt"))
			if err != nil || len(a) != 5 {
				t.Fatalf("alerts = %+v, %v", a, err)
			}
			manual := 0
			for _, x := range a {
				if x.Manual {
					manual++
				} else if x.Scenario != "crowdsecurity/ssh-bf" || x.Type != "ban" || x.EventsCount < 1 {
					t.Fatalf("detection = %+v", x)
				}
			}
			if manual != 4 {
				t.Fatalf("manual = %d", manual)
			}
		})
	}
	d, _ := parseCrowdSecDecisionsUncapped(`[{"id":1,"scenario":"x","decisions":[{"id":9,"scope":"Ip","value":"203.0.113.4","type":"ban","duration":"1h","simulated":true}]}]`, crowdsecNow())
	if len(d) != 1 || !d[0].Simulated {
		t.Fatalf("simulated = %+v", d)
	}
}

func TestCrowdSecCapIsCountedInAlerts(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	var b strings.Builder
	b.WriteString("[")
	for i := 1; i <= maxDecisions; i++ {
		if i > 1 {
			b.WriteString(",")
		}
		fmt.Fprintf(&b, `{"id":%d,"scenario":"s","decisions":[{"id":%d,"scope":"Ip","value":"198.51.100.%d","type":"ban","duration":"1h"}]}`, i, i, i%250+1)
	}
	b.WriteString("]")
	h.replies["cscli decisions list -o json --limit 500"] = b.String()
	h.replies["cscli alerts list"] = "null"
	h.replies["cscli bouncers list"] = "null"
	v, _ := New().CrowdSec(t.Context())
	if len(v.Decisions) != maxDecisions || !v.DecisionsCapped {
		t.Fatalf("%d decisions, capped %v", len(v.Decisions), v.DecisionsCapped)
	}
	h.replies["cscli decisions list -o json --limit 500"] = `[{"id":1,"decisions":[{"id":1,"scope":"Ip","value":"198.51.100.1","type":"ban","duration":"1h"}]}]`
	if v, _ := New().CrowdSec(t.Context()); v.DecisionsCapped {
		t.Fatal("one decision was called capped")
	}
}

// 1.5 and 1.8 as captured with bans, a captcha, an IPv6 address, a range and
// a country added by hand: the same shape as 1.4 and 1.6, every one manual.
func TestCrowdSecManualDecisionsOnEveryVersion(t *testing.T) {
	for _, version := range []string{"1.5.5", "1.8.3"} {
		t.Run(version, func(t *testing.T) {
			d, alerts, err := parseDecisionAlerts(testdata(t, "crowdsec-v"+version+"-manual-decisions.txt"), crowdsecNow())
			if err != nil || len(d) != 5 || alerts != 5 {
				t.Fatalf("decisions = %d over %d alerts, %v", len(d), alerts, err)
			}
			scopes, types := map[string]int{}, map[string]int{}
			for _, x := range d {
				scopes[x.Scope]++
				types[x.Type]++
				if x.Origin != "cscli" || x.Until == "" || x.ID < 1 {
					t.Fatalf("decision = %+v", x)
				}
			}
			if scopes["Ip"] != 3 || scopes["Range"] != 1 || scopes["Country"] != 1 || types["captcha"] != 1 || types["ban"] != 4 {
				t.Fatalf("scopes %v types %v", scopes, types)
			}
			if got := fmt.Sprint(DecisionsCovering(d, "203.0.113.9")); len(got) < 3 {
				t.Fatalf("the range covers nothing: %s", got)
			}
			if len(DecisionsCovering(d, "2001:db8::7")) != 1 {
				t.Fatal("the IPv6 ban covers nothing")
			}
			a, err := parseCrowdSecAlerts(testdata(t, "crowdsec-v"+version+"-manual-alerts.txt"))
			if err != nil || len(a) != 5 {
				t.Fatalf("alerts = %+v, %v", a, err)
			}
			for _, x := range a {
				if !x.Manual {
					t.Fatalf("a ban by hand read as a detection: %+v", x)
				}
			}
		})
	}
	if c := parseConsoleStatus(testdata(t, "crowdsec-v1.5.5-console.txt"), errors.New("exit status 1")); c == nil || *c != (CrowdSecConsole{}) {
		t.Fatalf("1.5.5 console = %+v", c)
	}
}

// The engine around the decisions, read in one view: the reads that answer
// fill their part, and the acquisition and the logs nothing reads come from
// the configuration on disk.
func TestCrowdSecViewReadsTheEngine(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["systemctl is-active crowdsec-firewall-bouncer"] = "active\n"
	h.replies["cscli decisions list"] = testdata(t, "crowdsec-v1.6.4-decisions.txt")
	h.replies["cscli alerts list"] = testdata(t, "crowdsec-v1.6.4-alerts.txt")
	h.replies["cscli bouncers list"] = testdata(t, "crowdsec-v1.6.4-bouncers.txt")
	h.replies["cscli version"] = testdata(t, "crowdsec-v1.6.4-version.txt")
	h.replies["cscli lapi status"] = testdata(t, "crowdsec-v1.6.4-lapi.txt")
	h.replies["cscli console status"] = testdata(t, "crowdsec-v1.6.4-console.txt")
	h.errs["cscli console status"] = errors.New("exit status 1")
	h.replies["cscli metrics"] = testdata(t, "crowdsec-v1.6.4-metrics.txt")
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	h.replies["nft -j list tables"] = `{"nftables":[]}`
	h.replies["ipset list -t"] = ""
	h.replies["iptables"] = ""
	h.replies["ip6tables"] = ""

	write := func(root, path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(filepath.Join(root, path)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, path), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write(crowdsecConfigDir, "acquis.yaml", "filenames:\n  - /var/log/auth.log\nlabels:\n  type: syslog\n---\nsource: journalctl\njournalctl_filter:\n  - _SYSTEMD_UNIT=ssh.service\nlabels:\n  type: syslog\n")
	write(crowdsecConfigDir, "acquis.d/nginx.yaml", "filenames:\n  - /var/log/nginx/*.log\nlabels:\n  type: nginx\n")
	write(crowdsecConfigDir, "bouncers/crowdsec-firewall-bouncer.yaml", "mode: iptables\nupdate_frequency: 10s\n")
	write(crowdsecLogRoot, "var/log/auth.log", "")
	write(crowdsecLogRoot, "var/log/nginx/access.log", "")
	write(crowdsecLogRoot, "var/log/traefik/access.log", "")

	v, err := New().CrowdSec(t.Context())
	if err != nil || v.Error != "" {
		t.Fatalf("view = %+v, %v", v, err)
	}
	if v.Version != "1.6.4" || v.ActiveSince.IsZero() || v.LAPI == nil || !v.LAPI.Reachable || v.Console == nil || v.Console.Registered {
		t.Fatalf("engine = %s %v %+v %+v", v.Version, v.ActiveSince, v.LAPI, v.Console)
	}
	if v.Counts == nil || v.Counts.Local != 1 || v.Counts.Manual != 4 {
		t.Fatalf("counts = %+v", v.Counts)
	}
	if v.Hub == nil || len(v.Hub.Collections) != 2 {
		t.Fatalf("hub = %+v", v.Hub)
	}
	if len(v.Acquisition) != 3 || v.Acquisition[0].Source != "file" || v.Acquisition[0].Exists == nil || !*v.Acquisition[0].Exists ||
		v.Acquisition[1].Source != "journalctl" || v.Acquisition[2].Type != "nginx" || v.Acquisition[2].File != filepath.Join(crowdsecConfigDir, "acquis.d", "nginx.yaml") {
		t.Fatalf("acquisition = %+v", v.Acquisition)
	}
	// nginx is read with no nginx collection; traefik is not read at all;
	// sshd is read and parsed.
	if fmt.Sprintf("%v", v.LogGaps) != "[{nginx /var/log/nginx/access.log crowdsecurity/nginx unparsed} {traefik /var/log/traefik/access.log crowdsecurity/traefik unread}]" {
		t.Fatalf("gaps = %v", v.LogGaps)
	}
	if v.FirewallMode == nil || v.FirewallMode.Mode != "iptables" || v.FirewallMode.Missing != "" {
		t.Fatalf("mode = %+v", v.FirewallMode)
	}
}

func TestDecisionsCovering(t *testing.T) {
	d := []CrowdSecDecision{
		{ID: 1, Scope: "Ip", Value: "192.0.2.7"},
		{ID: 2, Scope: "Range", Value: "192.0.2.0/24"},
		{ID: 3, Scope: "Ip", Value: "2001:db8::7"},
		{ID: 4, Scope: "Country", Value: "NL"},
		{ID: 5, Scope: "Range", Value: "2001:db8::/32"},
	}
	for addr, want := range map[string]string{
		"192.0.2.7":        "[1 2]",
		"::ffff:192.0.2.7": "[1 2]",
		"192.0.2.8":        "[2]",
		"2001:db8::7":      "[3 5]",
		"198.51.100.1":     "[]",
		"not an address":   "[]",
	} {
		if got := fmt.Sprint(DecisionsCovering(d, addr)); got != want {
			t.Errorf("%s: %s, want %s", addr, got, want)
		}
	}
}

func TestDeleteDecisionThatWasAlreadyGone(t *testing.T) {
	h := newCscliHost(t, true)
	// What each version prints, captured: an id the local API no longer
	// holds is refused with exit 1 on every one of them.
	for _, version := range crowdsecVersions {
		h.replies["cscli decisions delete"] = testdata(t, "crowdsec-v"+version+"-delete-gone.txt")
		h.errs["cscli decisions delete"] = errors.New("exit status 1")
		if _, err := New().DeleteDecision(t.Context(), 999); !errors.Is(err, ErrDecisionGone) {
			t.Fatalf("%s gone: %v", version, err)
		}
		h.replies["cscli decisions delete"] = testdata(t, "crowdsec-v"+version+"-delete-one.txt")
		h.errs["cscli decisions delete"] = nil
		if _, err := New().DeleteDecision(t.Context(), 4); err != nil {
			t.Fatalf("%s deleted: %v", version, err)
		}
	}
	// A failure that is not the decision being gone stays one.
	h.replies["cscli decisions delete"] = `level=fatal msg="unable to delete decision: Post http://127.0.0.1:8080: connection refused"`
	h.errs["cscli decisions delete"] = errors.New("exit status 1")
	if _, err := New().DeleteDecision(t.Context(), 7); err == nil || errors.Is(err, ErrDecisionGone) {
		t.Fatalf("refused = %v", err)
	}
	h.errs["cscli decisions delete"] = nil
	h.replies["cscli decisions delete"] = "0 decision(s) deleted\n"
	if _, err := New().DeleteDecision(t.Context(), 7); !errors.Is(err, ErrDecisionGone) {
		t.Fatalf("err = %v", err)
	}
	// 1.4 prints the count on a log line.
	h.replies["cscli decisions delete"] = `time="11-12-2026 12:30:49" level=info msg="1 decision(s) deleted"` + "\n"
	if _, err := New().DeleteDecision(t.Context(), 7); err != nil {
		t.Fatalf("err = %v", err)
	}
}

func TestInstallHints(t *testing.T) {
	release := func(id, version, like string) osRelease {
		return parseOSRelease(fmt.Sprintf("ID=%s\nVERSION_ID=\"%s\"\nID_LIKE=\"%s\"\nPRETTY_NAME=\"%s %s\"\n", id, version, like, id, version))
	}
	tests := []struct {
		r                   osRelease
		crowdsec, suricata  bool
		crowdsecCmd, surCmd string
	}{
		{release("debian", "12", ""), true, false, "install.crowdsec.net", "bookworm-backports"},
		{release("debian", "13", ""), true, true, "install.crowdsec.net", ""},
		{release("ubuntu", "22.04", "debian"), false, true, "install.crowdsec.net", "universe"},
		{release("ubuntu", "24.04", "debian"), true, true, "install.crowdsec.net", "universe"},
		{release("rocky", "9.5", "rhel centos fedora"), false, false, "install.crowdsec.net", "dnf install epel-release"},
		{release("rhel", "9.4", "fedora"), false, false, "install.crowdsec.net", "epel-release-latest-9.noarch.rpm"},
		{release("fedora", "43", ""), false, true, "install.crowdsec.net", ""},
		{release("opensuse-tumbleweed", "20261201", "opensuse suse"), false, true, "", ""},
		{release("opensuse-leap", "15.6", "suse opensuse"), false, false, "", ""},
		{release("arch", "", ""), false, false, "", ""},
	}
	for _, tc := range tests {
		c, s := crowdsecInstallHint(tc.r), suricataInstallHint(tc.r)
		if c.InRepos != tc.crowdsec || s.InRepos != tc.suricata || c.Words == "" || s.Words == "" {
			t.Errorf("%s %s: crowdsec %+v suricata %+v", tc.r.id, tc.r.version, c, s)
		}
		if !strings.Contains(strings.Join(c.Commands, " "), tc.crowdsecCmd) || !strings.Contains(strings.Join(s.Commands, " "), tc.surCmd) {
			t.Errorf("%s %s: commands %q %q", tc.r.id, tc.r.version, c.Commands, s.Commands)
		}
		if tc.crowdsecCmd == "" && len(c.Commands) != 0 {
			t.Errorf("%s: crowdsec commands %q", tc.r.id, c.Commands)
		}
	}
}
