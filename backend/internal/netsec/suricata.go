package netsec

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

// Suricata watches the traffic itself rather than a log: rules matched against
// packets, written as alerts to eve.json. As an IDS it reports; as an IPS it
// sits in an nfqueue and drops. The page shows which, what it has been
// matching lately, and whether the rules loaded at all — a Suricata with an
// empty ruleset is running and detecting nothing.

// Debian's layout, and the fallback where Suricata cannot say where things
// are (suricata_layout.go). Variables so tests point them at their own files.
var (
	suricataEvePath     = "/var/log/suricata/eve.json"
	suricataDefaultFile = "/etc/default/suricata"
	suricataRulesFile   = "/var/lib/suricata/rules/suricata.rules"
)

// eveTail is how much of the end of eve.json is read. Two megabytes is some
// thousands of alerts on a busy host and a few milliseconds' work to parse;
// the file itself is gigabytes. Where the current file is shorter (it was
// just rotated) the rest is read from the end of the one before it.
const eveTail = 2 << 20

// maxSuricataAlerts is how many alerts are returned, newest first, and
// maxSuricataSignatures how many distinct signatures.
const (
	maxSuricataAlerts     = 200
	maxSuricataSignatures = 200
)

// SuricataAlert is one rule match. The packet payload eve.json may carry is
// left behind on purpose: it is somebody's traffic.
type SuricataAlert struct {
	Time        string `json:"time"`
	SrcIP       string `json:"srcIp"`
	SrcPort     int    `json:"srcPort,omitempty"`
	DestIP      string `json:"destIp"`
	DestPort    int    `json:"destPort,omitempty"`
	Proto       string `json:"proto,omitempty"`
	AppProto    string `json:"appProto,omitempty"`
	Signature   string `json:"signature"`
	SignatureID int    `json:"signatureId"`
	Rev         int    `json:"rev,omitempty"`
	Category    string `json:"category,omitempty"`
	// Severity is Suricata's: 1 is the most severe.
	Severity int `json:"severity"`
	// Action is allowed, or blocked where Suricata is dropping.
	Action string `json:"action,omitempty"`
}

// SuricataSeverity counts alerts at one severity.
type SuricataSeverity struct {
	Severity int    `json:"severity"`
	Label    string `json:"label"`
	Count    int    `json:"count"`
}

// SuricataSignature counts one rule's alerts in the part of the log read:
// how often it fired, from how many sources, when first and last, and how
// many of its packets were dropped.
type SuricataSignature struct {
	Signature   string `json:"signature"`
	SignatureID int    `json:"signatureId"`
	Category    string `json:"category,omitempty"`
	Severity    int    `json:"severity"`
	Count       int    `json:"count"`
	Sources     int    `json:"sources"`
	Blocked     int    `json:"blocked,omitempty"`
	FirstSeen   string `json:"firstSeen,omitempty"`
	LastSeen    string `json:"lastSeen,omitempty"`
}

// SuricataLog is what was read of eve.json and what the file is like: how
// big, when last written, which stretch of time the read covers and whether
// anything rotates it.
type SuricataLog struct {
	Path    string `json:"path"`
	Size    int64  `json:"size"`
	ModTime string `json:"modTime,omitempty"`
	// From and To are the oldest and newest event read; Partial is the read
	// having started inside the file, so older events exist that were not.
	From    string `json:"from,omitempty"`
	To      string `json:"to,omitempty"`
	Partial bool   `json:"partial"`
	// Rotated is a rotated copy beside it (eve.json.1, eve.json.1.gz), and
	// Logrotate a logrotate rule naming Suricata.
	Rotated   bool `json:"rotated"`
	Logrotate bool `json:"logrotate"`
}

// SuricataRefusedFile is an environment file systemd will not read, and
// Stops whether that keeps the service from starting.
type SuricataRefusedFile struct {
	Path  string `json:"path"`
	Stops bool   `json:"stops"`
}

// SuricataView is what the page draws.
type SuricataView struct {
	Installed bool   `json:"installed"`
	Active    bool   `json:"active"`
	Version   string `json:"version,omitempty"`
	// ActiveSince is when the service last started, zero where it is not
	// running or systemd did not say.
	ActiveSince time.Time `json:"activeSince,omitzero"`
	// Mode is ips where Suricata sits in the packet path, ids otherwise;
	// ModeSource says where that was read from, because it is a reading of the
	// configuration and not something Suricata reports about itself, and
	// InlineVia how it is inline: nfqueue or af-packet.
	Mode       string `json:"mode"`
	ModeSource string `json:"modeSource,omitempty"`
	InlineVia  string `json:"inlineVia,omitempty"`
	// Refused is an environment file the unit names that systemd refuses
	// whole, because a line of it is not valid UTF-8: the engine runs without
	// anything in it, or, where the unit names it without "-", does not start.
	Refused *SuricataRefusedFile `json:"refused,omitempty"`
	// Alerts are the newest first; Scanned is how many alerts the tail held,
	// which is what the counts below are over.
	Alerts        []SuricataAlert     `json:"alerts"`
	Scanned       int                 `json:"scanned"`
	BySeverity    []SuricataSeverity  `json:"bySeverity"`
	TopSignatures []SuricataSignature `json:"topSignatures"`
	// Signatures is every distinct signature in the tail, most frequent first.
	Signatures []SuricataSignature `json:"signatures"`
	// RulesLoaded is the number of enabled rules in the rule files, absent
	// where none could be read.
	RulesLoaded *int   `json:"rulesLoaded,omitempty"`
	LogPath     string `json:"logPath"`
	// LogRefused is why eve.json was not read: it is outside the log roots the
	// dashboard may read. LogError is any other reason it was not.
	LogRefused string       `json:"logRefused,omitempty"`
	LogError   string       `json:"logError,omitempty"`
	Log        *SuricataLog `json:"log,omitempty"`
	// Layout says where the paths above were read from: Suricata's own
	// --dump-config, or Debian's defaults where it could not answer.
	Layout string `json:"layout,omitempty"`
	// Install is how to get Suricata onto this distribution, where it is not.
	Install *InstallHint `json:"install,omitempty"`

	// The setup the page walks an operator through after installing: what
	// the newest stats event says the capture sees (nil where eve.json holds
	// none or could not be read), where it captures, where the rules came
	// from, and the queue rules an inline deployment depends on.
	Capture    *SuricataCapture   `json:"capture,omitempty"`
	Interfaces SuricataInterfaces `json:"interfaces"`
	Rules      SuricataRules      `json:"rules"`
	Inline     SuricataInline     `json:"inline"`
}

var versionRe = regexp.MustCompile(`(?i)version\s+(\S+)`)

// Suricata reads the service's state and its recent alerts. allow is the log
// roots' check: eve.json is read only through it, so the file is subject to
// the same limits as every other log the dashboard shows. It returns the path
// to read, which may be the same path with its links resolved.
func (s *Service) Suricata(ctx context.Context, allow func(path string) (string, error)) (*SuricataView, error) {
	v := &SuricataView{
		Alerts: []SuricataAlert{}, BySeverity: []SuricataSeverity{}, TopSignatures: []SuricataSignature{},
		Signatures: []SuricataSignature{}, LogPath: suricataEvePath,
	}
	if !hasTool("suricata") {
		hint := SuricataInstallHint()
		v.Install = &hint
		return v, nil
	}
	v.Installed = true
	v.Active, v.ActiveSince = unitActiveSince(ctx, "suricata")
	if out, err := run(ctx, "suricata", "-V"); err == nil {
		if m := versionRe.FindStringSubmatch(out); m != nil {
			v.Version = m[1]
		}
	}
	svc := readSuricataService(ctx)
	if svc.Refused != "" {
		v.Refused = &SuricataRefusedFile{Path: svc.Refused, Stops: svc.RefusedStops}
	}
	layout := readSuricataLayout(ctx, svc.Config)
	v.Layout = layout.Source
	v.Mode, v.ModeSource, v.InlineVia = suricataModeOf(svc, layout)
	v.Rules = suricataRules(layout)
	v.RulesLoaded = v.Rules.loaded
	if layout.Eve != "" {
		v.LogPath = layout.Eve
	}

	setup := func(eve []byte) {
		v.Capture = latestCapture(eve)
		v.Interfaces = suricataInterfaces(svc, layout, v.Mode)
		v.Inline = readInline(ctx)
	}
	if layout.Eve == "" {
		v.LogError = layout.EveNote
		setup(nil)
		return v, nil
	}
	if allow == nil {
		v.LogRefused = "no log roots are configured"
		setup(nil)
		return v, nil
	}
	path, err := allow(layout.Eve)
	if err != nil {
		v.LogRefused = err.Error()
		setup(nil)
		return v, nil
	}
	data, log, err := readEve(path)
	if err != nil {
		if os.IsNotExist(err) {
			v.LogError = "Suricata has not written " + layout.Eve + " yet"
		} else if errors.Is(err, errHostLevelChanged) {
			// No level of eve.json's path is followed if it is a link
			// (tailFile). In the container that is also a host folder
			// linked out of /var/log, which it cannot follow: say so, and
			// what to change, rather than that something changed.
			v.LogError = "A folder on the way to " + layout.Eve + " is a link, which is not followed; point default-log-dir in suricata.yaml at the folder itself"
		} else {
			v.LogError = err.Error()
		}
		setup(nil)
		return v, nil
	}
	log.Path = layout.Eve
	v.Log = log
	setup(data)
	alerts := parseEveAlerts(data)
	v.Scanned = len(alerts)
	if len(alerts) > 0 {
		v.Log.From, v.Log.To = alerts[0].Time, alerts[len(alerts)-1].Time
	}
	v.BySeverity, v.Signatures = summariseAlerts(alerts)
	v.TopSignatures = v.Signatures[:min(len(v.Signatures), 10)]
	if len(v.Signatures) > maxSuricataSignatures {
		v.Signatures = v.Signatures[:maxSuricataSignatures]
	}
	// The file is in time order, so the newest are at its end.
	for i := len(alerts) - 1; i >= 0 && len(v.Alerts) < maxSuricataAlerts; i-- {
		v.Alerts = append(v.Alerts, alerts[i])
	}
	return v, nil
}

// unitActiveSince reads whether a unit runs and since when, in one call.
func unitActiveSince(ctx context.Context, unit string) (bool, time.Time) {
	out, err := run(ctx, "systemctl", "show", "-p", "ActiveState", "-p", "ActiveEnterTimestamp", unit)
	if err != nil && strings.TrimSpace(out) == "" {
		return false, time.Time{}
	}
	var active bool
	var since time.Time
	for _, line := range strings.Split(out, "\n") {
		key, value, _ := strings.Cut(strings.TrimSpace(line), "=")
		switch key {
		case "ActiveState":
			active = value == "active" || value == "reloading"
		case "ActiveEnterTimestamp":
			since = systemdTime(value)
		}
	}
	if !active {
		since = time.Time{}
	}
	return active, since
}

// systemdTime reads systemctl show's "Thu 2026-12-10 08:14:31 UTC".
func systemdTime(value string) time.Time {
	value = strings.TrimSpace(value)
	if value == "" || value == "n/a" {
		return time.Time{}
	}
	for _, layout := range []string{"Mon 2006-01-02 15:04:05 MST", "Mon 2006-01-02 15:04:05 -0700", "Mon 2006-01-02 15:04:05.000000 MST"} {
		if t, err := time.Parse(layout, value); err == nil {
			return t.UTC()
		}
	}
	return time.Time{}
}

// suricataModeOf says whether Suricata is dropping or only watching, and
// how.
//
// The service's own command line decides first, with the environment files
// it reads expanded: it is what runs. Debian's package ships
// /etc/default/suricata with LISTENMODE=nfqueue beside a unit that starts
// `suricata --af-packet` and never reads that file, so trusting the file
// first called every stock install an IPS; the RHEL family's unit reads
// /etc/sysconfig/suricata, whose OPTIONS carry `-i eth0` or `-q 0`. The
// defaults file decides only where systemd did not answer. af-packet is
// inline too where suricata.yaml sets copy-mode: ips.
func suricataModeOf(svc suricataService, layout suricataLayout) (mode, source, via string) {
	if svc.Read || svc.Capture != "" {
		switch {
		case svc.Queue:
			return "ips", svc.QueueFrom, "nfqueue"
		case svc.Capture == "af-packet" && svc.Iface == "" && layout.AfPacketIPS:
			return "ips", "copy-mode: ips in suricata.yaml", "af-packet"
		case svc.Capture != "":
			source := "the service's command line"
			if svc.IfaceVar != "" && svc.IfaceFile != "" {
				source = svc.IfaceVar + " in " + svc.IfaceFile
			}
			return "ids", source, ""
		}
	}
	if b, err := readHostFile(suricataDefaultFile, envFileMax); err == nil && !svc.Read {
		sc := bufio.NewScanner(bytes.NewReader(b))
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			key, value, ok := strings.Cut(line, "=")
			if !ok || strings.TrimSpace(key) != "LISTENMODE" {
				continue
			}
			value = strings.ToLower(strings.Trim(strings.TrimSpace(value), `"'`))
			switch value {
			case "nfqueue":
				return "ips", "LISTENMODE in " + suricataDefaultFile, "nfqueue"
			case "af-packet", "pcap", "pfring", "netmap":
				return "ids", "LISTENMODE in " + suricataDefaultFile, ""
			}
		}
	}
	return "ids", "default", ""
}

// countRuleFile counts the enabled rules in one rule file: a line that is not
// blank and not a comment, since a disabled rule is commented out. A rule
// file of the full ET set is tens of megabytes, so the count is kept for as
// long as the file's size and time are unchanged.
func countRuleFile(path string) (int, time.Time, error) {
	// A rule file the host reaches through an absolute link resolves on the
	// host, not in the dashboard's own filesystem, and only a regular file
	// is opened: a pipe at a rule path would have held the engines page's
	// poll, and a device would have been opened by it.
	f, st, err := openHostRegular(path)
	if err != nil {
		return 0, time.Time{}, err
	}
	defer f.Close()
	key := fmt.Sprintf("%s|%d|%d", path, st.Size(), st.ModTime().UnixNano())
	ruleCounts.Lock()
	n, ok := ruleCounts.m[key]
	ruleCounts.Unlock()
	if ok {
		return n, st.ModTime(), nil
	}
	sc := bufio.NewScanner(io.LimitReader(f, maxRuleFileBytes))
	sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
	for sc.Scan() {
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) > 0 && line[0] != '#' {
			n++
		}
	}
	ruleCounts.Lock()
	if len(ruleCounts.m) > 64 {
		ruleCounts.m = map[string]int{}
	}
	ruleCounts.m[key] = n
	ruleCounts.Unlock()
	return n, st.ModTime(), nil
}

// maxRuleFileBytes bounds one rule file's read; the full ET Pro set is under
// a hundred megabytes.
const maxRuleFileBytes = 256 << 20

var ruleCounts = struct {
	sync.Mutex
	m map[string]int
}{m: map[string]int{}}

// tailFile reads the last n bytes of a regular file, from the start of a
// whole line. Nothing else at the path is opened: a pipe left where eve.json
// was would have held the engines page's poll. No level of the path is
// followed if it is a link (openHostResolved from /): the route hands
// eve.json's path with its links resolved and that resolved path checked
// against the log roots, so a link found there now was put there since, and
// the copy beside it (eve.json.1) is never checked against them, so a link
// left there by the account that owns the log directory (suricata's, on the
// RHEL family) would have been read wherever it led. On Ubuntu the syslog
// account's group can swap /var/log/suricata itself.
func tailFile(path string, n int64) ([]byte, error) {
	path = filepath.Clean(path)
	f, st, err := openHostResolved(path, path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	start := st.Size() - n
	if start < 0 {
		start = 0
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return nil, err
	}
	data, err := io.ReadAll(io.LimitReader(f, n+1<<16))
	if err != nil {
		return nil, err
	}
	if start > 0 {
		// The read began in the middle of a line.
		if i := bytes.IndexByte(data, '\n'); i >= 0 {
			data = data[i+1:]
		} else {
			data = nil
		}
	}
	return data, nil
}

// readEve reads the end of eve.json, and where the current file is shorter
// than the budget because it was just rotated, the end of the copy before it
// (eve.json.1), so a fresh rotation does not empty the page. A compressed copy
// is not opened: it is older than anything the budget would reach.
func readEve(path string) ([]byte, *SuricataLog, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, nil, err
	}
	log := &SuricataLog{Path: path, Size: st.Size(), ModTime: st.ModTime().UTC().Format(time.RFC3339)}
	data, err := tailFile(path, eveTail)
	if err != nil {
		return nil, nil, err
	}
	log.Partial = st.Size() > eveTail
	for _, sibling := range []string{path + ".1", path + ".1.gz", path + "-1", path + ".0"} {
		if _, err := os.Stat(sibling); err == nil {
			log.Rotated = true
			break
		}
	}
	log.Logrotate = logrotateNamesSuricata()
	if rest := int64(eveTail) - st.Size(); rest > 64<<10 {
		if prev, err := tailFile(path+".1", rest); err == nil && len(prev) > 0 {
			if st1, err := os.Stat(path + ".1"); err == nil && st1.Size() > rest {
				log.Partial = true
			}
			data = append(prev, data...)
		}
	}
	return data, log, nil
}

// logrotateNamesSuricata reports a logrotate rule for Suricata's logs. The
// Debian and RHEL packages ship /etc/logrotate.d/suricata; a hand-built
// install ships none, and eve.json then grows until the disk is full.
func logrotateNamesSuricata() bool {
	entries, err := os.ReadDir(hostPath(logrotateDir))
	if err != nil {
		return false
	}
	for _, e := range entries {
		if strings.Contains(strings.ToLower(e.Name()), "suricata") {
			return true
		}
		if e.IsDir() {
			continue
		}
		// An entry that is a link is followed as on the host, inside the
		// host's root: followed from here it would lead into the container.
		b, err := readHostFile(filepath.Join(logrotateDir, e.Name()), 64<<10)
		if err == nil && bytes.Contains(b, []byte("suricata")) {
			return true
		}
	}
	return false
}

var logrotateDir = "/etc/logrotate.d"

type eveEvent struct {
	Timestamp string `json:"timestamp"`
	EventType string `json:"event_type"`
	SrcIP     string `json:"src_ip"`
	SrcPort   int    `json:"src_port"`
	DestIP    string `json:"dest_ip"`
	DestPort  int    `json:"dest_port"`
	Proto     string `json:"proto"`
	AppProto  string `json:"app_proto"`
	Alert     *struct {
		Action      string `json:"action"`
		SignatureID int    `json:"signature_id"`
		Rev         int    `json:"rev"`
		Signature   string `json:"signature"`
		Category    string `json:"category"`
		Severity    int    `json:"severity"`
	} `json:"alert"`
}

// parseEveAlerts reads alert events out of eve.json's JSON lines, in file
// order. A line that is not JSON — the first of a tail, the last of a file
// being written — is skipped, as is every event that is not an alert.
func parseEveAlerts(data []byte) []SuricataAlert {
	var out []SuricataAlert
	sc := bufio.NewScanner(bytes.NewReader(data))
	// An alert carrying a packet and its decoded protocol can be tens of
	// kilobytes.
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	for sc.Scan() {
		line := sc.Bytes()
		// Cheap rejection before a JSON parse: most of eve.json is flow, dns
		// and http events.
		if !bytes.Contains(line, []byte(`"alert"`)) {
			continue
		}
		var e eveEvent
		if err := json.Unmarshal(line, &e); err != nil || e.EventType != "alert" || e.Alert == nil {
			continue
		}
		out = append(out, SuricataAlert{
			Time: eveTime(e.Timestamp), SrcIP: e.SrcIP, SrcPort: e.SrcPort, DestIP: e.DestIP, DestPort: e.DestPort,
			Proto: e.Proto, AppProto: e.AppProto, Signature: e.Alert.Signature, SignatureID: e.Alert.SignatureID, Rev: e.Alert.Rev,
			Category: e.Alert.Category, Severity: e.Alert.Severity, Action: e.Alert.Action,
		})
	}
	return out
}

// eveTime turns Suricata's timestamp, 2024-05-01T12:00:00.123456+0000 (a zone
// offset with no colon, which is not RFC 3339), into one a browser parses.
func eveTime(s string) string {
	for _, layout := range []string{"2006-01-02T15:04:05.999999-0700", time.RFC3339Nano} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Format(time.RFC3339Nano)
		}
	}
	return s
}

// summariseAlerts counts the alerts by severity and by signature. The
// alerts are in file order, oldest first, so a signature's first and last
// sight are its first and last alert.
func summariseAlerts(alerts []SuricataAlert) ([]SuricataSeverity, []SuricataSignature) {
	bySev := map[int]int{}
	type sigKey struct {
		id  int
		sig string
	}
	sigs := map[sigKey]*SuricataSignature{}
	sources := map[sigKey]map[string]struct{}{}
	for _, a := range alerts {
		bySev[a.Severity]++
		k := sigKey{a.SignatureID, a.Signature}
		sig := sigs[k]
		if sig == nil {
			sig = &SuricataSignature{Signature: a.Signature, SignatureID: a.SignatureID, Category: a.Category, Severity: a.Severity, FirstSeen: a.Time}
			sigs[k] = sig
			sources[k] = map[string]struct{}{}
		}
		sig.Count++
		sig.LastSeen = a.Time
		if a.Action == "blocked" {
			sig.Blocked++
		}
		// Past a thousand distinct sources the figure is "a thousand or
		// more"; the set is not allowed to grow with a scan's every address.
		if len(sources[k]) < 1000 {
			sources[k][a.SrcIP] = struct{}{}
		}
	}
	sev := []SuricataSeverity{}
	for s, n := range bySev {
		sev = append(sev, SuricataSeverity{Severity: s, Label: severityLabel(s), Count: n})
	}
	sort.Slice(sev, func(i, j int) bool { return sev[i].Severity < sev[j].Severity })
	top := []SuricataSignature{}
	for k, s := range sigs {
		s.Sources = len(sources[k])
		top = append(top, *s)
	}
	sort.Slice(top, func(i, j int) bool {
		if top[i].Count != top[j].Count {
			return top[i].Count > top[j].Count
		}
		return top[i].SignatureID < top[j].SignatureID
	})
	return sev, top
}

func severityLabel(s int) string {
	switch s {
	case 1:
		return "high"
	case 2:
		return "medium"
	case 3:
		return "low"
	}
	return "informational"
}
