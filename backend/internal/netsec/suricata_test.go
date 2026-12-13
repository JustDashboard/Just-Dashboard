package netsec

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

// suricataHost lays a Suricata out in a temporary directory and stands a
// recorded systemctl and suricata behind run. dir holds eve.json, the rules
// file and the defaults file; none of the real ones is read.
type suricataHost struct {
	t        *testing.T
	dir      string
	execs    string
	active   string
	version  string
	iptables string
	nft      string
	// dump is `suricata --dump-config`; empty answers with an error, as a
	// Suricata too old or broken to load its configuration does.
	dump string
	// interfaces is the host the interface choice sees.
	interfaces []HostInterface
	journal    string
}

func newSuricataHost(t *testing.T) *suricataHost {
	t.Helper()
	h := &suricataHost{t: t, dir: t.TempDir(), active: "active\n", version: "This is Suricata version 7.0.8 RELEASE\n", nft: `{"nftables": []}`}
	h.execs = testdata(t, "suricata-execstart-ids.txt")
	h.interfaces = []HostInterface{
		{Name: "eth0", Up: true, Addresses: []string{"192.0.2.10"}, DefaultRoute: true, Kind: "physical"},
		{Name: "ens4", Up: true, Addresses: []string{"198.51.100.7"}, Kind: "physical"},
		{Name: "tailscale0", Up: true, Addresses: []string{"100.64.0.3"}, Kind: "tunnel"},
		{Name: "docker0", Up: true, Addresses: []string{"172.17.0.1"}, Kind: "bridge"},
		{Name: "veth1a2b3c", Up: true, Addresses: []string{}, Kind: "virtual"},
		{Name: "eth9", Up: false, Addresses: []string{}, Kind: "physical"},
	}
	prevRun, prevHas, prevIfaces, prevSettle := run, hasTool, hostInterfaces, suricataSettle
	prevEve, prevDefault, prevRules := suricataEvePath, suricataDefaultFile, suricataRulesFile
	prevYAML, prevSources, prevOutput, prevRotate := suricataYAML, suricataSources, suricataUpdateOutput, logrotateDir
	suricataEvePath = filepath.Join(h.dir, "eve.json")
	suricataDefaultFile = filepath.Join(h.dir, "default-suricata")
	suricataRulesFile = filepath.Join(h.dir, "suricata.rules")
	suricataYAML = filepath.Join(h.dir, "suricata.yaml")
	suricataSources = filepath.Join(h.dir, "sources")
	suricataUpdateOutput = filepath.Join(h.dir, "suricata.rules")
	logrotateDir = filepath.Join(h.dir, "logrotate.d")
	suricataSettle = 0
	hostInterfaces = func() []HostInterface { return h.interfaces }
	forgetSuricataLayout()
	run = func(_ context.Context, name string, args ...string) (string, error) {
		switch call := name + " " + strings.Join(args, " "); call {
		case "systemctl is-active suricata":
			return h.active, nil
		case "systemctl show -p ActiveState -p ActiveEnterTimestamp suricata":
			return "ActiveState=" + strings.TrimSpace(h.active) + "\nActiveEnterTimestamp=Thu 2026-12-10 08:14:31 UTC\n", nil
		case "suricata -V":
			return h.version, nil
		case "systemctl show -p ExecStart -p EnvironmentFiles -p Environment suricata":
			// The unit's -c names the test's own suricata.yaml, never the host's.
			return strings.ReplaceAll(h.execs, "/etc/suricata/suricata.yaml", suricataYAML), nil
		case "suricata --dump-config -c " + suricataYAML:
			if h.dump == "" {
				return "", errors.New("exit status 1")
			}
			return h.dump, nil
		case "journalctl -u suricata -n 12 --no-pager -o cat":
			return h.journal, nil
		case "iptables-save ":
			return h.iptables, nil
		case "ip6tables-save ":
			return "", nil
		case "nft -j list ruleset":
			return h.nft, nil
		default:
			t.Errorf("unexpected command: %s", call)
			return "", fmt.Errorf("unexpected command: %s", call)
		}
	}
	hasTool = func(string) bool { return true }
	t.Cleanup(func() {
		run, hasTool, hostInterfaces, suricataSettle = prevRun, prevHas, prevIfaces, prevSettle
		suricataEvePath, suricataDefaultFile, suricataRulesFile = prevEve, prevDefault, prevRules
		suricataYAML, suricataSources, suricataUpdateOutput, logrotateDir = prevYAML, prevSources, prevOutput, prevRotate
		forgetSuricataLayout()
	})
	return h
}

func (h *suricataHost) file(name, content string) {
	h.t.Helper()
	if err := os.WriteFile(filepath.Join(h.dir, name), []byte(content), 0o644); err != nil {
		h.t.Fatal(err)
	}
}

// allowAll is the log roots' check admitting every path.
func allowAll(path string) (string, error) { return path, nil }

func TestSuricataReadsStateAndAlerts(t *testing.T) {
	h := newSuricataHost(t)
	h.file("eve.json", testdata(t, "suricata-eve.json"))
	h.file("suricata.rules", testdata(t, "suricata-rules.txt"))
	h.file("default-suricata", testdata(t, "suricata-default-afpacket.txt"))

	var asked []string
	v, err := New().Suricata(t.Context(), func(path string) (string, error) {
		asked = append(asked, path)
		return path, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(asked) != 1 || asked[0] != suricataEvePath {
		t.Fatalf("eve.json was read through the roots' check: %v", asked)
	}
	if !v.Installed || !v.Active || v.Version != "7.0.8" || v.Mode != "ids" || v.LogRefused != "" || v.LogError != "" {
		t.Fatalf("view = %+v", v)
	}
	if v.RulesLoaded == nil || *v.RulesLoaded != 3 {
		t.Fatalf("rules = %v", v.RulesLoaded)
	}

	// Five alerts among the flow, dns and stats events, newest first.
	if v.Scanned != 5 || len(v.Alerts) != 5 {
		t.Fatalf("%d alerts scanned, %d listed", v.Scanned, len(v.Alerts))
	}
	newest := v.Alerts[0]
	if newest.Time != "2026-10-07T08:06:00Z" || newest.SrcIP != "203.0.113.9" || newest.SrcPort != 51530 ||
		newest.DestIP != "198.51.100.4" || newest.DestPort != 22 || newest.Proto != "TCP" || newest.AppProto != "ssh" ||
		newest.Signature != "ET SCAN Potential SSH Scan" || newest.SignatureID != 2001219 || newest.Severity != 2 || newest.Action != "allowed" {
		t.Fatalf("newest = %+v", newest)
	}
	oldest := v.Alerts[4]
	if oldest.Time != "2026-10-07T08:01:10.5Z" {
		t.Fatalf("oldest = %+v", oldest)
	}
	var order []int
	for _, a := range v.Alerts {
		order = append(order, a.SignatureID)
	}
	// The file holds, oldest first: ssh, ssh, ja3 (blocked), http, ssh.
	if fmt.Sprint(order) != "[2001219 2100498 2024897 2001219 2001219]" {
		t.Fatalf("order = %v", order)
	}
	if v.Alerts[2].Action != "blocked" {
		t.Fatalf("an IPS drop is reported as %q", v.Alerts[2].Action)
	}

	if fmt.Sprint(v.BySeverity) != "[{1 high 1} {2 medium 3} {3 low 1}]" {
		t.Fatalf("by severity = %v", v.BySeverity)
	}
	if len(v.TopSignatures) != 3 || v.TopSignatures[0].SignatureID != 2001219 || v.TopSignatures[0].Count != 3 ||
		v.TopSignatures[0].Category != "Attempted Information Leak" {
		t.Fatalf("top = %+v", v.TopSignatures)
	}
}

// The payload eve.json carries is somebody's traffic; it does not reach the page.
func TestSuricataAlertsCarryNoPayload(t *testing.T) {
	alerts := parseEveAlerts([]byte(testdata(t, "suricata-eve.json")))
	for _, a := range alerts {
		if strings.Contains(fmt.Sprintf("%+v", a), "secret") {
			t.Fatalf("payload leaked into %+v", a)
		}
	}
}

func TestSuricataStopsAtTheNewestTwoHundred(t *testing.T) {
	h := newSuricataHost(t)
	var b strings.Builder
	for i := 1; i <= 250; i++ {
		fmt.Fprintf(&b, `{"timestamp":"2026-10-07T08:00:00.000000+0000","event_type":"alert","src_ip":"203.0.113.9","dest_ip":"198.51.100.4","proto":"TCP","alert":{"signature_id":%d,"signature":"rule %d","severity":3}}`+"\n", i, i)
	}
	h.file("eve.json", b.String())
	v, _ := New().Suricata(t.Context(), allowAll)
	if v.Scanned != 250 || len(v.Alerts) != 200 || v.Alerts[0].SignatureID != 250 || v.Alerts[199].SignatureID != 51 {
		t.Fatalf("scanned %d, listed %d, first %d", v.Scanned, len(v.Alerts), v.Alerts[0].SignatureID)
	}
	if len(v.TopSignatures) != 10 || len(v.Signatures) != 200 {
		t.Fatalf("top signatures = %d, signatures = %d", len(v.TopSignatures), len(v.Signatures))
	}
}

func TestSuricataReadsOnlyTheTailOfAHugeLog(t *testing.T) {
	h := newSuricataHost(t)
	// More than the tail's size of early, distinct alerts, then three recent
	// ones. Only the end of the file may be read, and the line the cut lands
	// in the middle of is dropped.
	line := func(id int) string {
		return fmt.Sprintf(`{"timestamp":"2026-10-07T08:00:00.000000+0000","event_type":"alert","src_ip":"203.0.113.9","dest_ip":"198.51.100.4","proto":"TCP","alert":{"signature_id":%d,"signature":"old rule %d","severity":3},"padding":"%s"}`+"\n", id, id, strings.Repeat("x", 900))
	}
	var b strings.Builder
	for i := 1; b.Len() < eveTail+(256<<10); i++ {
		b.WriteString(line(i))
	}
	total := strings.Count(b.String(), "\n")
	for i := 1; i <= 3; i++ {
		b.WriteString(line(900000 + i))
	}
	h.file("eve.json", b.String())

	v, _ := New().Suricata(t.Context(), allowAll)
	if v.LogError != "" || len(v.Alerts) != 200 || v.Alerts[0].SignatureID != 900003 || v.Alerts[2].SignatureID != 900001 {
		t.Fatalf("view = %+v", v)
	}
	if v.Scanned >= total || v.Scanned < 1000 {
		t.Fatalf("scanned %d of %d: the tail is not the whole file", v.Scanned, total+3)
	}
	if v.Log == nil || !v.Log.Partial || v.Log.Size <= eveTail || v.Log.To != v.Alerts[0].Time {
		t.Fatalf("log = %+v", v.Log)
	}
}

// eve.json is read only where the log roots say it may be.
func TestSuricataRefusedPath(t *testing.T) {
	h := newSuricataHost(t)
	h.file("eve.json", testdata(t, "suricata-eve.json"))
	v, err := New().Suricata(t.Context(), func(path string) (string, error) {
		return "", fmt.Errorf("path %q is outside the configured log roots", path)
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(v.LogRefused, "outside the configured log roots") || len(v.Alerts) != 0 || v.Scanned != 0 || !v.Active {
		t.Fatalf("view = %+v", v)
	}
	// The state that does not come from the log is still reported.
	if v.Version != "7.0.8" || v.Mode != "ids" {
		t.Fatalf("view = %+v", v)
	}
	v, _ = New().Suricata(t.Context(), nil)
	if v.LogRefused == "" {
		t.Fatal("no check at all must not mean no limit")
	}
}

func TestSuricataLogNotWrittenYet(t *testing.T) {
	newSuricataHost(t)
	v, _ := New().Suricata(t.Context(), allowAll)
	if !strings.Contains(v.LogError, "has not written") || v.LogRefused != "" || v.Alerts == nil {
		t.Fatalf("view = %+v", v)
	}
	if v.RulesLoaded != nil {
		t.Fatalf("a missing rule file read as %d rules", *v.RulesLoaded)
	}
}

func TestSuricataMode(t *testing.T) {
	tests := []struct {
		name         string
		defaults     string
		execStart    string
		wantMode     string
		wantContains string
	}{
		// Debian's own files: LISTENMODE=nfqueue beside a unit that runs
		// --af-packet and never reads it. What runs is IDS.
		{"debian's defaults beside its af-packet unit", "suricata-default-debian.txt", "suricata-execstart-ids.txt", "ids", "command line"},
		// A unit whose variables come from a file not named or not read says
		// nothing certain, and the defaults file answers.
		{"a queue on the command line beats the defaults", "suricata-default-afpacket.txt", "suricata-execstart-ips.txt", "ips", "command line"},
		{"no command line, defaults say nfqueue", "suricata-default-nfqueue.txt", "", "ips", "LISTENMODE"},
		{"a unit expanding the defaults", "suricata-default-nfqueue.txt", "suricata-execstart-variables.txt", "ips", "LISTENMODE"},
		{"no defaults file, -q on the command line", "", "suricata-execstart-ips.txt", "ips", "command line"},
		{"no defaults file, af-packet on the command line", "", "suricata-execstart-ids.txt", "ids", "command line"},
		{"nothing says", "", "", "ids", "default"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			h := newSuricataHost(t)
			if tc.defaults != "" {
				h.file("default-suricata", testdata(t, tc.defaults))
			}
			h.execs = ""
			if tc.execStart != "" {
				h.execs = testdata(t, tc.execStart)
			}
			mode, source, _ := suricataModeOf(readSuricataService(t.Context()), suricataDefaultLayout())
			if mode != tc.wantMode || !strings.Contains(source, tc.wantContains) {
				t.Fatalf("mode %q from %q", mode, source)
			}
		})
	}
	// A pidfile is not a queue.
	h := newSuricataHost(t)
	h.execs = "ExecStart={ argv[]=/usr/bin/suricata -c /etc/suricata/suricata.yaml --pidfile /run/q.pid ; }"
	if mode, _, _ := suricataModeOf(readSuricataService(t.Context()), suricataDefaultLayout()); mode != "ids" {
		t.Fatalf("mode = %q", mode)
	}
	// af-packet in copy-mode ips drops without a queue.
	layout := suricataDefaultLayout()
	layout.AfPacketIPS = true
	h.execs = testdata(t, "suricata-execstart-ids.txt")
	if mode, source, via := suricataModeOf(readSuricataService(t.Context()), layout); mode != "ips" || via != "af-packet" || !strings.Contains(source, "copy-mode") {
		t.Fatalf("mode %q via %q from %q", mode, via, source)
	}
}

func TestSuricataNotInstalledOrStopped(t *testing.T) {
	h := newSuricataHost(t)
	h.active = "inactive\n"
	v, _ := New().Suricata(t.Context(), allowAll)
	if !v.Installed || v.Active {
		t.Fatalf("view = %+v", v)
	}
	hasTool = func(string) bool { return false }
	called := false
	v, err := New().Suricata(t.Context(), func(p string) (string, error) { called = true; return p, nil })
	if err != nil || v.Installed || called || v.Alerts == nil {
		t.Fatalf("view = %+v, %v, %v", v, err, called)
	}
}

func TestEveTime(t *testing.T) {
	for in, want := range map[string]string{
		"2026-10-07T08:06:00.123456+0000": "2026-10-07T08:06:00.123456Z",
		"2026-10-07T10:06:00.000000+0200": "2026-10-07T08:06:00Z",
		"2026-10-07T08:06:00Z":            "2026-10-07T08:06:00Z",
		"yesterday":                       "yesterday",
	} {
		if got := eveTime(in); got != want {
			t.Errorf("eveTime(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestTailFileOnAMissingFile(t *testing.T) {
	if _, err := tailFile(filepath.Join(t.TempDir(), "nope"), 10); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("error = %v", err)
	}
}

func TestSuricataActiveSinceAndSignatures(t *testing.T) {
	h := newSuricataHost(t)
	h.file("eve.json", testdata(t, "suricata-eve.json"))
	v, _ := New().Suricata(t.Context(), allowAll)
	if v.ActiveSince.Format("2006-01-02T15:04:05Z07:00") != "2026-12-10T08:14:31Z" {
		t.Fatalf("since = %v", v.ActiveSince)
	}
	ssh := v.Signatures[0]
	if ssh.SignatureID != 2001219 || ssh.Count != 3 || ssh.Sources < 1 || ssh.FirstSeen == "" || ssh.LastSeen != "2026-10-07T08:06:00Z" || ssh.FirstSeen > ssh.LastSeen {
		t.Fatalf("signature = %+v", ssh)
	}
	var blocked int
	for _, s := range v.Signatures {
		blocked += s.Blocked
	}
	if blocked != 1 {
		t.Fatalf("blocked = %d", blocked)
	}
	if v.Log == nil || v.Log.Partial || v.Log.From == "" || v.Log.From > v.Log.To || v.Log.Logrotate {
		t.Fatalf("log = %+v", v.Log)
	}
	h.active = "inactive\n"
	if v, _ := New().Suricata(t.Context(), allowAll); !v.ActiveSince.IsZero() {
		t.Fatalf("a stopped Suricata has a start time: %v", v.ActiveSince)
	}
}

// A file rotated a moment ago leaves the current one short: the end of the
// copy before it is read too, so the page does not empty at every rotation.
func TestSuricataReadsAcrossARotation(t *testing.T) {
	h := newSuricataHost(t)
	alert := func(id int, at string) string {
		return fmt.Sprintf(`{"timestamp":"%s","event_type":"alert","src_ip":"203.0.113.9","dest_ip":"198.51.100.4","proto":"TCP","alert":{"signature_id":%d,"signature":"rule %d","severity":2,"action":"allowed"}}`+"\n", at, id, id)
	}
	h.file("eve.json.1", alert(1, "2026-12-10T07:00:00.000000+0000")+alert(2, "2026-12-10T07:30:00.000000+0000"))
	h.file("eve.json", alert(3, "2026-12-10T08:00:00.000000+0000"))
	if err := os.MkdirAll(filepath.Join(h.dir, "logrotate.d"), 0o755); err != nil {
		t.Fatal(err)
	}
	h.file("logrotate.d/suricata", "/var/log/suricata/*.json {\n  daily\n}\n")
	v, _ := New().Suricata(t.Context(), allowAll)
	if v.Scanned != 3 || v.Alerts[0].SignatureID != 3 || v.Alerts[2].SignatureID != 1 {
		t.Fatalf("scanned %d, alerts %+v", v.Scanned, v.Alerts)
	}
	if !v.Log.Rotated || !v.Log.Logrotate || v.Log.From != "2026-12-10T07:00:00Z" {
		t.Fatalf("log = %+v", v.Log)
	}

	// The copy beside eve.json is never checked against the log roots, and
	// the account that owns the log directory (suricata's, on the RHEL
	// family) can put a link there: it is not read wherever it leads.
	outside := filepath.Join(t.TempDir(), "elsewhere")
	if err := os.WriteFile(outside, []byte(alert(9, "2026-12-10T07:10:00.000000+0000")), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(h.dir, "eve.json.1")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(h.dir, "eve.json.1")); err != nil {
		t.Fatal(err)
	}
	if v, _ := New().Suricata(t.Context(), allowAll); v.Scanned != 1 || v.Alerts[0].SignatureID != 3 {
		t.Fatalf("read through a link beside eve.json: scanned %d, alerts %+v", v.Scanned, v.Alerts)
	}
}

// eve.json's path comes from the log roots' check with its links resolved, so
// a level of it that is a link now was put there since: on the RHEL family
// the suricata account owns /var/log/suricata, and on Ubuntu the syslog
// account's group can swap /var/log/suricata itself. No level is followed.
func TestEveIsNeverReadThroughALevelSwappedForALink(t *testing.T) {
	h := newSuricataHost(t)
	if err := os.MkdirAll(filepath.Join(h.dir, "elsewhere"), 0o755); err != nil {
		t.Fatal(err)
	}
	h.file("elsewhere/eve.json", `{"timestamp":"2026-12-10T08:00:00.000000+0000","event_type":"alert","src_ip":"203.0.113.9","dest_ip":"198.51.100.4","proto":"TCP","alert":{"signature_id":5,"signature":"rule 5","severity":2,"action":"allowed"}}`+"\n")
	if err := os.Symlink(filepath.Join(h.dir, "elsewhere"), filepath.Join(h.dir, "swapped")); err != nil {
		t.Fatal(err)
	}
	// allowAll hands the path back as asked, as the check would have handed
	// back a path whose directory was swapped after it resolved it.
	suricataEvePath = filepath.Join(h.dir, "swapped", "eve.json")
	forgetSuricataLayout()
	v, _ := New().Suricata(t.Context(), allowAll)
	if v.Scanned != 0 || len(v.Alerts) != 0 {
		t.Fatalf("read through a level that is a link: scanned %d, alerts %+v", v.Scanned, v.Alerts)
	}
	// The page says what is there and what to change, not that a level
	// changed: in the container a host folder linked out of /var/log reads
	// the same way, and nothing changed.
	if !strings.Contains(v.LogError, "is a link") || !strings.Contains(v.LogError, "default-log-dir") || strings.Contains(v.LogError, "resolved") {
		t.Fatalf("the reason given: %q", v.LogError)
	}
	suricataEvePath = filepath.Join(h.dir, "elsewhere", "eve.json")
	forgetSuricataLayout()
	if v, _ := New().Suricata(t.Context(), allowAll); v.Scanned != 1 {
		t.Fatalf("the same file at its own path: scanned %d (%s)", v.Scanned, v.LogError)
	}
}

// A host path is the host's while the host's root is mounted: the
// container's file of the same name is not, wherever the container has its
// own (its /usr, its /var/lib).
func TestHostPathNeverTakesTheContainersFileWhileTheHostIsMounted(t *testing.T) {
	host := t.TempDir()
	if err := os.MkdirAll(host+"/etc", 0o755); err != nil {
		t.Fatal(err)
	}
	prev := hostRoots
	hostRoots = []string{"", host}
	t.Cleanup(func() { hostRoots = prev })
	if got := hostPath("/etc"); got != host+"/etc" {
		t.Fatalf("/etc = %q, want the host's", got)
	}
	if got := hostPath("/usr"); got != host+"/usr" {
		t.Fatalf("a path the host does not have = %q, want it under the host's root", got)
	}
	hostRoots = []string{"", filepath.Join(host, "absent")}
	if got := hostPath("/etc"); got != "/etc" {
		t.Fatalf("without a host root = %q, want the own root's", got)
	}
}

// A host link is followed as on the host, inside the host's root: stated at
// /host with the link left in, an absolute one led into this process's own
// files, so Set-up called a suricata.yaml kept elsewhere on the host "could
// not be read" while the interface write read it.
func TestHostPathFollowsAHostLinkInsideTheHostsRoot(t *testing.T) {
	host := t.TempDir()
	// A folder this machine has nowhere, so the link leads nowhere outside
	// the host's root.
	kept := "/jd-suricata-kept-" + filepath.Base(host)
	if err := os.MkdirAll(host+kept, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(host+kept+"/suricata.yaml", []byte("%YAML 1.1\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(host+"/etc/suricata", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(kept+"/suricata.yaml", host+"/etc/suricata/suricata.yaml"); err != nil {
		t.Fatal(err)
	}
	prev := hostRoots
	hostRoots = []string{"", host}
	t.Cleanup(func() { hostRoots = prev })
	got := hostPath("/etc/suricata/suricata.yaml")
	if got != host+kept+"/suricata.yaml" {
		t.Fatalf("a host link = %q, want where it leads under the host's root", got)
	}
	if _, err := os.Stat(got); err != nil {
		t.Fatalf("the file the link leads to on the host is not there: %v", err)
	}
	// A link that leads nowhere on the host is not there: it is named where
	// it leads under the host's root, not at the link, which a stat would
	// follow to this machine's /etc/passwd.
	if err := os.Symlink("/etc/passwd", host+"/etc/suricata/gone.yaml"); err != nil {
		t.Fatal(err)
	}
	got = hostPath("/etc/suricata/gone.yaml")
	if got != host+"/etc/passwd" {
		t.Fatalf("a link to nothing on the host = %q", got)
	}
	if _, err := os.Stat(got); err == nil {
		t.Fatalf("a link to nothing on the host was found at %q", got)
	}
	// Nothing at all: named under the host's root as asked.
	if got := hostPath("/etc/suricata/never.yaml"); got != host+"/etc/suricata/never.yaml" {
		t.Fatalf("a path that is nowhere = %q", got)
	}
}

// A logrotate entry that is a link is followed as on the host, inside the
// host's root: followed from this process it led into the container's files.
func TestLogrotateEntriesAreFollowedOnTheHost(t *testing.T) {
	host := t.TempDir()
	outside := filepath.Join(t.TempDir(), "ids")
	if err := os.WriteFile(outside, []byte("/var/log/suricata/*.json {\n  daily\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(host+"/etc/logrotate.d", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, host+"/etc/logrotate.d/ids"); err != nil {
		t.Fatal(err)
	}
	prevRoots, prevDir := hostRoots, logrotateDir
	hostRoots, logrotateDir = []string{"", host}, "/etc/logrotate.d"
	t.Cleanup(func() { hostRoots, logrotateDir = prevRoots, prevDir })
	if logrotateNamesSuricata() {
		t.Fatal("a link was followed into this process's own files")
	}
	if err := os.Remove(host + "/etc/logrotate.d/ids"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(host+"/etc/logrotate.d/ids", []byte("/var/log/suricata/*.json {\n  daily\n}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !logrotateNamesSuricata() {
		t.Fatal("the host's own entry was not read")
	}
}

// suricata-update's sources live under /var/lib/suricata, which is the
// suricata account's on the RHEL family: it can fill the directory, or put a
// pipe, or a link to one, where it was. The listing is bounded, as every read
// of the page's poll is, and only a directory is opened.
func TestSuricataSourcesAreListedOnlyFromADirectory(t *testing.T) {
	dir := t.TempDir()
	fifo := filepath.Join(dir, "fifo")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skipf("no FIFOs here: %v", err)
	}
	link := filepath.Join(dir, "sources")
	if err := os.Symlink(fifo, link); err != nil {
		t.Fatal(err)
	}
	prevSources, prevMax, prevHas := suricataSources, suricataSourcesMax, hasTool
	t.Cleanup(func() { suricataSources, suricataSourcesMax, hasTool = prevSources, prevMax, prevHas })
	hasTool = func(string) bool { return false }
	for _, p := range []string{fifo, link} {
		suricataSources = p
		var r SuricataRules
		openerFinishesInTestTime(t, fifo, func() { r = suricataRules(suricataLayout{}) })
		if len(r.Sources) != 0 {
			t.Fatalf("sources read from %s: %v", p, r.Sources)
		}
	}
	real := filepath.Join(dir, "real")
	if err := os.Mkdir(real, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := range 10 {
		if err := os.WriteFile(filepath.Join(real, fmt.Sprintf("et-open-%d.yaml", i)), nil, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	suricataSources, suricataSourcesMax = real, 3
	if r := suricataRules(suricataLayout{}); len(r.Sources) != 3 {
		t.Fatalf("a bound of 3 listed %d: %v", len(r.Sources), r.Sources)
	}
	suricataSourcesMax = 4096
	if r := suricataRules(suricataLayout{}); len(r.Sources) != 10 || r.Sources[0] != "et/open/0" {
		t.Fatalf("sources = %v", r.Sources)
	}
}

func TestSuricataRulesFilesAndUnloadedOutput(t *testing.T) {
	h := newSuricataHost(t)
	if err := os.MkdirAll(filepath.Join(h.dir, "etc-rules"), 0o755); err != nil {
		t.Fatal(err)
	}
	h.dump = "default-log-dir = " + h.dir + "/\ndefault-rule-path = " + h.dir + "/etc-rules\nrule-files.0 = suricata.rules\nrule-files.1 = local.rules\n"
	h.file("etc-rules/suricata.rules", testdata(t, "suricata-rules.txt"))
	h.file("suricata.rules", "alert tcp any any -> any any (sid:9;)\n")
	// suricata-update's output written after the loaded file: fetched, unread.
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(filepath.Join(h.dir, "suricata.rules"), later, later); err != nil {
		t.Fatal(err)
	}
	v, _ := New().Suricata(t.Context(), allowAll)
	if v.Layout != "suricata --dump-config" && !strings.Contains(v.Layout, "dump-config") {
		t.Fatalf("layout = %q", v.Layout)
	}
	if len(v.Rules.Files) != 2 || !v.Rules.Files[0].Exists || v.Rules.Files[1].Exists || v.RulesLoaded == nil || *v.RulesLoaded != 3 {
		t.Fatalf("rules = %+v", v.Rules)
	}
	if v.Rules.Unloaded != filepath.Join(h.dir, "suricata.rules") {
		t.Fatalf("unloaded = %q", v.Rules.Unloaded)
	}

	// An update writes where suricata.yaml loads.
	calls := longHost(t, h, nil, func(call string) {
		if strings.HasPrefix(call, "suricata-update") {
			h.file("etc-rules/suricata.rules", testdata(t, "suricata-rules.txt")+"alert tcp any any -> any any (sid:10;)\n")
		}
	})
	if err := New().UpdateSuricataRules(t.Context(), &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if (*calls)[0] != "suricata-update -o "+filepath.Join(h.dir, "etc-rules") {
		t.Fatalf("calls = %q", *calls)
	}
	// Once the loaded file is the newer, the old output is not reported.
	if err := os.Chtimes(filepath.Join(h.dir, "suricata.rules"), time.Unix(0, 0), time.Unix(0, 0)); err != nil {
		t.Fatal(err)
	}
	if v, _ := New().Suricata(t.Context(), allowAll); v.Rules.Unloaded != "" {
		t.Fatalf("unloaded = %q", v.Rules.Unloaded)
	}
}

func TestSuricataRuleLookup(t *testing.T) {
	h := newSuricataHost(t)
	h.file("suricata.rules", "# rules\n"+
		`alert ssh any any -> $HOME_NET 22 (msg:"ET SCAN Potential SSH Scan \"slow\""; flow:to_server; flags:S,12; threshold: type both, track by_src, count 5, seconds 120; reference:url,doc.emergingthreats.net/2001219; reference:cve,2021-44228; classtype:attempted-recon; sid:2001219; rev:20; metadata:created_at 2010_07_30;)`+"\n"+
		`# drop tcp any any -> any any (msg:"disabled one"; sid:2001220; rev:2;)`+"\n")
	r, err := New().SuricataRule(t.Context(), 2001219)
	if err != nil {
		t.Fatal(err)
	}
	if r.Rev != 20 || r.Classtype != "attempted-recon" || r.Action != "alert" || !r.Enabled || r.Message != `ET SCAN Potential SSH Scan "slow"` || r.File != suricataRulesFile || r.Line == 0 {
		t.Fatalf("rule = %+v", r)
	}
	if len(r.References) != 2 || r.References[0].URL != "https://doc.emergingthreats.net/2001219" || r.References[1].URL != "https://nvd.nist.gov/vuln/detail/CVE-2021-44228" {
		t.Fatalf("references = %+v", r.References)
	}
	if r, err := New().SuricataRule(t.Context(), 2001220); err != nil || r.Enabled || r.Action != "drop" {
		t.Fatalf("disabled rule = %+v, %v", r, err)
	}
	// 200121 is inside 2001219 and 2001220, but no rule has it as its sid.
	if _, err := New().SuricataRule(t.Context(), 200121); !errors.Is(err, ErrRuleNotFound) {
		t.Fatalf("err = %v", err)
	}
	if _, err := New().SuricataRule(t.Context(), 0); err == nil {
		t.Fatal("sid 0 was looked up")
	}
}

// A line longer than any rule is skipped, not the end of the file: the rule
// after it is still found, on its own line number.
func TestSuricataRuleLookupReadsPastAnOverlongLine(t *testing.T) {
	h := newSuricataHost(t)
	h.file("suricata.rules", "# rules\n"+
		"# "+strings.Repeat("x", maxRuleLine+100)+" sid:2001221;\n"+
		`alert tcp any any -> any any (msg:"after the long line"; sid:2001221; rev:1;)`+"\n")
	r, err := New().SuricataRule(t.Context(), 2001221)
	if err != nil {
		t.Fatal(err)
	}
	if r.Message != "after the long line" || r.Line != 3 {
		t.Fatalf("rule = %+v", r)
	}
}

// A rule-files entry, or a link among the rules, that leads out of the rule
// directory and the configuration's is not opened: the route returns a line
// of what it opens.
func TestSuricataRuleLookupStaysInTheRuleDirectories(t *testing.T) {
	h := newSuricataHost(t)
	outside := t.TempDir()
	secret := filepath.Join(outside, "secret.rules")
	if err := os.WriteFile(secret, []byte(`alert ip any any -> any any (msg:"outside"; sid:7700001; rev:1;)`+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secret, suricataRulesFile); err != nil {
		t.Fatal(err)
	}
	if _, err := New().SuricataRule(t.Context(), 7700001); !errors.Is(err, ErrRuleNotFound) {
		t.Fatalf("a linked file outside was read: %v", err)
	}
	// An entry naming a file outside, as --dump-config would print it.
	h.dump = "default-log-dir = /var/log/suricata/\ndefault-rule-path = " + h.dir + "\nrule-files.0 = " + secret + "\n"
	forgetSuricataLayout()
	if _, err := New().SuricataRule(t.Context(), 7700001); !errors.Is(err, ErrRuleNotFound) {
		t.Fatalf("an entry outside was read: %v", err)
	}
	// A link that stays inside is followed, and the rule names the entry.
	if err := os.Remove(suricataRulesFile); err != nil {
		t.Fatal(err)
	}
	h.file("real.rules", `alert ip any any -> any any (msg:"inside"; sid:7700002; rev:3;)`+"\n")
	if err := os.Symlink(filepath.Join(h.dir, "real.rules"), suricataRulesFile); err != nil {
		t.Fatal(err)
	}
	h.dump = ""
	forgetSuricataLayout()
	if r, err := New().SuricataRule(t.Context(), 7700002); err != nil || r.File != suricataRulesFile || r.Rev != 3 {
		t.Fatalf("rule = %+v, %v", r, err)
	}
}

// A rule directory the host links absolutely (/etc/suricata/rules ->
// /usr/share/suricata/rules) resolves inside the host's root, not in the
// dashboard's own filesystem, so its files are found and counted. A link
// never leaves the host's root, by ".." or by an absolute target, and what
// it reaches must still be inside the rule directories.
func TestSuricataRuleFileThroughAnAbsoluteLinkInTheHostRoot(t *testing.T) {
	root := t.TempDir()
	prev := hostRoots
	hostRoots = []string{root}
	t.Cleanup(func() { hostRoots = prev })
	write := func(path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(root+path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(root+path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	link := func(target, path string) {
		t.Helper()
		if err := os.Symlink(target, root+path); err != nil {
			t.Fatal(err)
		}
	}
	write("/usr/share/suricata/rules/et.rules", `alert ip any any -> any any (msg:"linked"; sid:7700003; rev:1;)`+"\n")
	write("/etc/suricata/suricata.yaml", "%YAML 1.1\n")
	write("/etc/shadow-like", `alert ip any any -> any any (msg:"outside"; sid:7700004; rev:1;)`+"\n")
	outside := filepath.Join(t.TempDir(), "outside.rules")
	if err := os.WriteFile(outside, []byte(`alert ip any any -> any any (msg:"off the host"; sid:7700005; rev:1;)`+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	link("/usr/share/suricata/rules", "/etc/suricata/rules")
	link("/../../../../etc/shadow-like", "/usr/share/suricata/rules/up.rules")
	link("../../../../../../../../../../.."+outside, "/usr/share/suricata/rules/relative.rules")
	link("/.."+outside, "/usr/share/suricata/rules/absolute.rules")
	link("/usr/share/suricata/rules/loop-b.rules", "/usr/share/suricata/rules/loop-a.rules")
	link("/usr/share/suricata/rules/loop-a.rules", "/usr/share/suricata/rules/loop-b.rules")

	roots := ruleRoots("/etc/suricata/rules", "/etc/suricata/suricata.yaml")
	file, ok := ruleFileWithin("/etc/suricata/rules/et.rules", roots)
	if !ok || file.open != root+"/usr/share/suricata/rules/et.rules" || file.onHost != "/usr/share/suricata/rules/et.rules" {
		t.Fatalf("roots %q: %+v %v, want the host's file under its root", roots, file, ok)
	}
	if rule, err := findRule(file, 7700003, []byte("7700003")); err != nil || rule == nil || rule.Message != "linked" {
		t.Fatalf("rule %+v, %v", rule, err)
	}
	// What was resolved is opened as resolved: a link put in its place
	// afterwards is not followed.
	link("../../../../etc/shadow-like", "/usr/share/suricata/rules/swapped.rules")
	if rule, err := findRule(resolvedFile{onHost: "/usr/share/suricata/rules/swapped.rules", open: root + "/usr/share/suricata/rules/swapped.rules"}, 7700004, []byte("7700004")); err == nil || rule != nil {
		t.Fatalf("a link at the resolved path was followed: %+v, %v", rule, err)
	}
	if n, _, err := countRuleFile("/etc/suricata/rules/et.rules"); err != nil || n != 1 {
		t.Fatalf("counted %d, %v: a linked file read as missing", n, err)
	}
	// A pipe where a rule file is named is a file that cannot be counted,
	// at once, not a read that waits for a writer.
	if err := syscall.Mkfifo(root+"/usr/share/suricata/rules/piped.rules", 0o600); err != nil {
		t.Fatal(err)
	}
	counted := make(chan error, 1)
	go func() { _, _, err := countRuleFile("/etc/suricata/rules/piped.rules"); counted <- err }()
	select {
	case err := <-counted:
		if err == nil {
			t.Fatal("a pipe was counted as a rule file")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("a pipe at a rule path held the count")
	}
	for _, name := range []string{"up.rules", "relative.rules", "absolute.rules", "loop-a.rules"} {
		if file, ok := ruleFileWithin("/etc/suricata/rules/"+name, roots); ok {
			t.Errorf("%s: opened %+v", name, file)
		}
	}
	// ".." stops at the host's root: the escaping links land inside it.
	if real, err := resolveInRoot(root, "/usr/share/suricata/rules/up.rules"); err != nil || real != "/etc/shadow-like" {
		t.Errorf("up.rules resolved to %q, %v", real, err)
	}
	if _, err := resolveInRoot(root, "/usr/share/suricata/rules/relative.rules"); err == nil {
		t.Error("a relative link left the host's root")
	}
	if _, err := resolveInRoot(root, "/usr/share/suricata/rules/loop-a.rules"); !errors.Is(err, errHostLinkLoop) {
		t.Errorf("a loop: %v", err)
	}
}

// The lookup is one pass over the file whatever it holds: a file whose every
// line contains the id's digits and is no rule of it is read in well under a
// second.
func TestSuricataRuleLookupIsLinear(t *testing.T) {
	h := newSuricataHost(t)
	var b strings.Builder
	line := `alert tcp 203.0.113.11 any -> 203.0.113.111 1111 (msg:"` + strings.Repeat("1;", 40) + `"; sid:11111; rev:1; gid:1;)` + "\n"
	for b.Len() < 24<<20 {
		b.WriteString(line)
	}
	b.WriteString(strings.Repeat("1", maxRuleLine-1) + "\n")
	h.file("suricata.rules", b.String())
	start := time.Now()
	if _, err := New().SuricataRule(t.Context(), 1); !errors.Is(err, ErrRuleNotFound) {
		t.Fatalf("err = %v", err)
	}
	if took := time.Since(start); took > 500*time.Millisecond {
		t.Fatalf("took %s over %d bytes", took, b.Len())
	}
}

func TestStartSuricataShowsWhyItStopped(t *testing.T) {
	h := newSuricataHost(t)
	h.active = "failed\n"
	var asked []string
	prev := runLong
	runLong = func(_ context.Context, _ time.Duration, name string, args ...string) (string, error) {
		call := name + " " + strings.Join(args, " ")
		asked = append(asked, call)
		if name == "journalctl" {
			return "E: af-packet: eth0: failed to find interface", nil
		}
		return "", nil
	}
	t.Cleanup(func() { runLong = prev })
	out := &recordingLines{}
	if err := New().StartSuricata(t.Context(), out); err == nil || !strings.Contains(err.Error(), "journal") {
		t.Fatalf("err = %v", err)
	}
	if fmt.Sprint(out.lines) != "[E: af-packet: eth0: failed to find interface]" || len(asked) != 2 {
		t.Fatalf("lines = %q asked = %q", out.lines, asked)
	}
}
