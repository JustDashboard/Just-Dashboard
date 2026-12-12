package netsec

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"gopkg.in/yaml.v3"
)

// The engine around the decisions: which CrowdSec runs and since when, whether
// its local API answers, whether it shares with and takes from the community,
// what it reads, and what its hub items are. Each is one cscli call or one
// file, read in parallel with the decisions; a call that fails leaves its part
// out rather than failing the page. What each cscli version prints was
// captured from the crowdsecurity/crowdsec images v1.4.6 (Debian's and
// Ubuntu's package), v1.5.5, v1.6.4 and v1.8.3; the fixtures are in testdata.

// crowdsecConfigDir is where the acquisition and the firewall bouncer's
// configuration are, and crowdsecLogRoot what the log candidates' paths are
// under; variables so tests point them at their own files.
var (
	crowdsecConfigDir = "/etc/crowdsec"
	crowdsecLogRoot   = ""
)

// CrowdSecLAPI is the local API the engine, cscli and every bouncer talk to.
type CrowdSecLAPI struct {
	// URL is the address cscli reached it at.
	URL       string `json:"url,omitempty"`
	Reachable bool   `json:"reachable"`
	Error     string `json:"error,omitempty"`
}

// CrowdSecConsole is the engine's link to CrowdSec's central API and console.
type CrowdSecConsole struct {
	// Registered is the engine holding Central API credentials: it receives
	// the community blocklist and shares its own signals. A host set up
	// offline has none.
	Registered bool `json:"registered"`
	// EnrolledKnown is this cscli saying whether the engine is enrolled in
	// the console (1.7 and later); older ones do not.
	EnrolledKnown bool `json:"enrolledKnown"`
	Enrolled      bool `json:"enrolled"`
}

// CrowdSecCounts are the decisions in force by where they came from. `cscli
// decisions list` shows only this engine's own and manual ones; the community
// blocklist and subscribed lists, often tens of thousands of addresses, are
// counted here from the engine's metrics instead.
type CrowdSecCounts struct {
	Local     int `json:"local"`
	Manual    int `json:"manual"`
	Community int `json:"community"`
	Lists     int `json:"lists"`
	Other     int `json:"other"`
	// ListNames are the subscribed blocklists with decisions in force.
	ListNames []string `json:"listNames"`
}

// CrowdSecAcquisition is one source the engine reads, as configured, with
// what it has read since the engine started.
type CrowdSecAcquisition struct {
	// Source is file, journalctl, docker, syslog and so on; Target the paths
	// or the journal filter.
	Source string `json:"source"`
	Target string `json:"target"`
	// Type is the label parsers match on (syslog, nginx).
	Type string `json:"type,omitempty"`
	File string `json:"file"`
	// Exists is some file matching the path existing, for a file source.
	Exists   *bool `json:"exists,omitempty"`
	Read     bool  `json:"read"`
	Lines    int   `json:"lines"`
	Parsed   int   `json:"parsed"`
	Unparsed int   `json:"unparsed"`
}

// CrowdSecLogGap is a service log on this host the engine does not turn
// into detections: nothing reads it, or what reads it has no parser.
type CrowdSecLogGap struct {
	Service    string `json:"service"`
	Log        string `json:"log"`
	Collection string `json:"collection"`
	// Problem is unread (no acquisition names it) or unparsed (read, and the
	// collection with its parser is not installed).
	Problem string `json:"problem"`
}

// CrowdSecHubItem is one installed hub item that is not as the hub has it.
type CrowdSecHubItem struct {
	Kind    string `json:"kind"`
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
	// Status is outdated (the hub has a newer one), tainted (edited by hand,
	// so an upgrade will not touch it) or local (not from the hub).
	Status string `json:"status"`
}

// CrowdSecHub is what is installed from the hub.
type CrowdSecHub struct {
	Collections []string          `json:"collections"`
	Scenarios   int               `json:"scenarios"`
	Parsers     int               `json:"parsers"`
	Attention   []CrowdSecHubItem `json:"attention"`
}

// CrowdSecFirewallMode is the firewall bouncer's configured backend and
// whether this host has the tool it drives.
type CrowdSecFirewallMode struct {
	Config string `json:"config"`
	Mode   string `json:"mode"`
	// Missing is the program the mode needs and the host lacks.
	Missing string `json:"missing,omitempty"`
}

var (
	crowdsecVersionRe = regexp.MustCompile(`(?m)version:\s*v?(\d+\.\d+\.\d+)`)
	lapiURLRe         = regexp.MustCompile(`\bon (https?://\S+?)/?\s*$`)
)

// crowdsecHubCache keeps the hub listing for a while: it reads every
// installed item's file and does not change between two polls.
var crowdsecHubCache struct {
	sync.Mutex
	at  time.Time
	hub *CrowdSecHub
}

const crowdsecHubTTL = 5 * time.Minute

// forgetCrowdSecHub drops the cached listing after the page changed the hub.
func forgetCrowdSecHub() {
	crowdsecHubCache.Lock()
	crowdsecHubCache.hub = nil
	crowdsecHubCache.Unlock()
}

// readCrowdSecEngine fills the engine's parts of the view, each command in
// parallel; the decisions, alerts and bouncers are read beside it.
func readCrowdSecEngine(ctx context.Context, v *CrowdSecView, counts *CrowdSecCounts, acquired *map[string]acquisitionMetric) {
	var wg sync.WaitGroup
	var mu sync.Mutex
	do := func(f func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			f()
		}()
	}
	do(func() {
		if out, err := run(ctx, "cscli", "version"); err == nil {
			if m := crowdsecVersionRe.FindStringSubmatch(out); m != nil {
				mu.Lock()
				v.Version = m[1]
				mu.Unlock()
			}
		}
	})
	do(func() {
		lapi := parseLAPIStatus(run(ctx, "cscli", "lapi", "status"))
		mu.Lock()
		v.LAPI = lapi
		mu.Unlock()
	})
	do(func() {
		out, err := run(ctx, "cscli", "console", "status", "-o", "json")
		c := parseConsoleStatus(out, err)
		mu.Lock()
		v.Console = c
		mu.Unlock()
	})
	do(func() {
		out, err := run(ctx, "cscli", "metrics", "-o", "json")
		if err != nil {
			return
		}
		m, ok := parseCrowdSecMetrics(out)
		if !ok {
			return
		}
		mu.Lock()
		*counts = m.counts
		*acquired = m.acquisition
		mu.Unlock()
	})
	do(func() {
		hub := readCrowdSecHub(ctx)
		mu.Lock()
		v.Hub = hub
		mu.Unlock()
	})
	wg.Wait()
}

// parseLAPIStatus reads `cscli lapi status`: the URL it tried, and whether it
// got in. Every version prints the same sentence on success, 1.4 with a log
// prefix on each line.
func parseLAPIStatus(out string, err error) *CrowdSecLAPI {
	l := &CrowdSecLAPI{}
	for _, line := range strings.Split(out, "\n") {
		if strings.Contains(line, "Trying to authenticate") {
			line = strings.TrimSuffix(strings.TrimSpace(line), `"`)
			if m := lapiURLRe.FindStringSubmatch(line); m != nil {
				l.URL = m[1]
			}
		}
	}
	l.Reachable = err == nil && strings.Contains(out, "You can successfully interact with Local API")
	if !l.Reachable {
		l.Error = lastMeaningfulLine(out)
		if l.Error == "" && err != nil {
			l.Error = err.Error()
		}
	}
	return l
}

// lastMeaningfulLine is the last line of cscli's output with its log prefix
// taken off: where it failed, that is the reason.
func lastMeaningfulLine(out string) string {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := strings.TrimSpace(lines[i])
		if line == "" {
			continue
		}
		if _, msg, ok := strings.Cut(line, `msg="`); ok {
			line = strings.TrimSuffix(strings.TrimSpace(msg), `"`)
			if j := strings.Index(line, `" `); j >= 0 {
				line = line[:j]
			}
		}
		var j struct {
			Msg string `json:"msg"`
		}
		if json.Unmarshal([]byte(line), &j) == nil && j.Msg != "" {
			line = j.Msg
		}
		return firstLine(line)
	}
	return ""
}

// parseConsoleStatus reads `cscli console status -o json`. 1.7 and later
// print whether the engine is enrolled; earlier ones print only the sharing
// options; any of them refuses with "no configuration for Central API" where
// the engine has no Central API credentials. nil is an answer that says
// none of this.
func parseConsoleStatus(out string, err error) *CrowdSecConsole {
	if strings.Contains(strings.ToLower(out), "no configuration for central api") {
		return &CrowdSecConsole{}
	}
	if err != nil {
		return nil
	}
	body := jsonFrom(out)
	var s struct {
		Console *struct {
			Enrolled   bool `json:"enrolled"`
			Registered bool `json:"registered"`
		} `json:"console"`
	}
	if body == "" || json.Unmarshal([]byte(body), &s) != nil {
		return nil
	}
	if s.Console == nil {
		// The sharing options alone: Central API is configured, enrolment
		// is not said.
		return &CrowdSecConsole{Registered: true}
	}
	// registered in 1.8's answer is the console's own registration, false
	// until enrolled; the Central API credentials are what reaching this far
	// already proved.
	return &CrowdSecConsole{Registered: true, EnrolledKnown: true, Enrolled: s.Console.Enrolled}
}

type acquisitionMetric struct{ reads, parsed, unparsed int }

type crowdsecMetrics struct {
	counts      CrowdSecCounts
	acquisition map[string]acquisitionMetric
}

// parseCrowdSecMetrics reads `cscli metrics -o json`. 1.5 and later print one
// object keyed by section; 1.4 prints its sections as nine objects one after
// another with no keys, in a fixed order.
func parseCrowdSecMetrics(out string) (crowdsecMetrics, bool) {
	m := crowdsecMetrics{acquisition: map[string]acquisitionMetric{}, counts: CrowdSecCounts{ListNames: []string{}}}
	body := jsonFrom(out)
	if body == "" {
		return m, false
	}
	dec := json.NewDecoder(strings.NewReader(body))
	var objects []json.RawMessage
	for {
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return m, false
		}
		objects = append(objects, raw)
	}
	var acquisition, decisions json.RawMessage
	switch {
	case len(objects) == 1:
		var keyed map[string]json.RawMessage
		if json.Unmarshal(objects[0], &keyed) != nil {
			return m, false
		}
		acquisition, decisions = keyed["acquisition"], keyed["decisions"]
		if decisions == nil {
			return m, false
		}
	case len(objects) >= 8:
		// acquisition, parsers, buckets, lapi, lapi-bouncer, lapi-machine,
		// lapi-decisions, decisions, alerts.
		acquisition, decisions = objects[0], objects[7]
	default:
		return m, false
	}
	var acq map[string]map[string]int
	if json.Unmarshal(acquisition, &acq) == nil {
		for source, n := range acq {
			m.acquisition[source] = acquisitionMetric{reads: n["reads"], parsed: n["parsed"], unparsed: n["unparsed"]}
		}
	}
	var byReason map[string]map[string]map[string]int
	if json.Unmarshal(decisions, &byReason) != nil {
		return m, false
	}
	lists := map[string]bool{}
	for _, origins := range byReason {
		for origin, actions := range origins {
			n := 0
			for _, c := range actions {
				n += c
			}
			switch {
			case origin == "crowdsec":
				m.counts.Local += n
			case origin == "cscli" || origin == "cscli-import" || origin == "console":
				m.counts.Manual += n
			case origin == "CAPI":
				m.counts.Community += n
			case strings.HasPrefix(origin, "lists:"):
				m.counts.Lists += n
				lists[strings.TrimPrefix(origin, "lists:")] = true
			case origin == "lists":
				m.counts.Lists += n
			default:
				m.counts.Other += n
			}
		}
	}
	for name := range lists {
		m.counts.ListNames = append(m.counts.ListNames, name)
	}
	sort.Strings(m.counts.ListNames)
	return m, true
}

// readCrowdSecHub lists the installed hub items, kept for crowdsecHubTTL.
func readCrowdSecHub(ctx context.Context) *CrowdSecHub {
	crowdsecHubCache.Lock()
	if crowdsecHubCache.hub != nil && time.Since(crowdsecHubCache.at) < crowdsecHubTTL {
		h := crowdsecHubCache.hub
		crowdsecHubCache.Unlock()
		return h
	}
	crowdsecHubCache.Unlock()
	out, err := run(ctx, "cscli", "hub", "list", "-o", "json")
	if err != nil {
		return nil
	}
	h := parseCrowdSecHub(out)
	if h == nil {
		return nil
	}
	crowdsecHubCache.Lock()
	crowdsecHubCache.at, crowdsecHubCache.hub = time.Now(), h
	crowdsecHubCache.Unlock()
	return h
}

// parseCrowdSecHub reads `cscli hub list -o json`: installed items by kind,
// each with a status that is "enabled" and, where it applies, a comma and
// update-available, tainted or local.
func parseCrowdSecHub(out string) *CrowdSecHub {
	body := jsonFrom(out)
	var raw map[string][]struct {
		Name    string `json:"name"`
		Version string `json:"local_version"`
		Status  string `json:"status"`
	}
	if body == "" || json.Unmarshal([]byte(body), &raw) != nil {
		return nil
	}
	h := &CrowdSecHub{Collections: []string{}, Attention: []CrowdSecHubItem{}}
	kinds := make([]string, 0, len(raw))
	for kind := range raw {
		kinds = append(kinds, kind)
	}
	sort.Strings(kinds)
	for _, kind := range kinds {
		for _, item := range raw[kind] {
			switch kind {
			case "collections":
				h.Collections = append(h.Collections, item.Name)
			case "scenarios":
				h.Scenarios++
			case "parsers":
				h.Parsers++
			}
			status := strings.ToLower(item.Status)
			var word string
			switch {
			case strings.Contains(status, "tainted"):
				word = "tainted"
			case strings.Contains(status, "update-available"), strings.Contains(status, "outdated"):
				word = "outdated"
			case strings.Contains(status, "local"):
				word = "local"
			}
			if word != "" && word != "local" {
				h.Attention = append(h.Attention, CrowdSecHubItem{Kind: strings.TrimSuffix(kind, "s"), Name: item.Name, Version: item.Version, Status: word})
			}
		}
	}
	sort.Strings(h.Collections)
	return h
}

// acquisitionDoc is one document of an acquisition file.
type acquisitionDoc struct {
	Source    string   `yaml:"source"`
	Filename  string   `yaml:"filename"`
	Filenames []string `yaml:"filenames"`
	Journal   []string `yaml:"journalctl_filter"`
	Container []string `yaml:"container_name"`
	Labels    struct {
		Type string `yaml:"type"`
	} `yaml:"labels"`
}

// crowdsecAcquisitionConfig is where config.yaml says the engine reads its
// acquisition: one file (acquisition_path, acquis.yaml by default) and every
// .yaml and .yml file of a directory (acquisition_dir). Debian's 1.4.6 names
// /etc/crowdsec/acquis.d and ships no such directory; a configuration that
// names no directory reads none, and a file written into acquis.d there is
// never read. known is config.yaml having been read.
func crowdsecAcquisitionConfig() (path, dir string, known bool) {
	path = filepath.Join(crowdsecConfigDir, "acquis.yaml")
	b, err := readHostFile(filepath.Join(crowdsecConfigDir, "config.yaml"), 1<<20)
	if err != nil {
		return path, filepath.Join(crowdsecConfigDir, "acquis.d"), false
	}
	var c struct {
		Service struct {
			Path string `yaml:"acquisition_path"`
			Dir  string `yaml:"acquisition_dir"`
		} `yaml:"crowdsec_service"`
	}
	if yaml.Unmarshal(b, &c) != nil {
		return path, filepath.Join(crowdsecConfigDir, "acquis.d"), false
	}
	if p := strings.TrimSpace(c.Service.Path); p != "" {
		path = p
	}
	return path, strings.TrimSpace(c.Service.Dir), true
}

// readCrowdSecAcquisition reads the acquisition file and directory
// config.yaml names and joins each source with what the engine's metrics say
// it has read.
func readCrowdSecAcquisition(metrics map[string]acquisitionMetric) []CrowdSecAcquisition {
	path, dir, _ := crowdsecAcquisitionConfig()
	files := []string{path}
	if dir != "" {
		files = append(files, crowdsecAcquisitionFiles(dir)...)
	}
	out := []CrowdSecAcquisition{}
	for _, file := range files {
		b, err := readHostFile(file, 1<<20)
		if err != nil {
			continue
		}
		dec := yaml.NewDecoder(bytes.NewReader(b))
		for {
			var doc acquisitionDoc
			if err := dec.Decode(&doc); err != nil {
				break
			}
			a := acquisitionOf(doc, file)
			if a.Source == "" {
				continue
			}
			a.Lines, a.Parsed, a.Unparsed, a.Read = acquisitionRead(a, doc, metrics)
			out = append(out, a)
		}
	}
	return out
}

// crowdsecAcquisitionFiles is each .yaml and .yml file of the acquisition
// directory, by its name in that directory, sorted. The directory is listed
// where its links lead on the host (resolveHostOpen), as the page's own write
// into it goes: listed through this process's links, an acquis.d that is a
// link to /opt/... listed nothing, and the file the page had just written
// there read as never written.
//
// The listing is bounded, as every read of the engines' poll is: at most
// crowdsecAcquisitionMaxEntries entries are taken from the directory, and the
// first crowdsecAcquisitionMaxFiles files by name are read, each up to 1 MiB.
func crowdsecAcquisitionFiles(dir string) []string {
	_, open, err := resolveHostOpen(dir)
	if err != nil {
		return nil
	}
	d, err := os.Open(open)
	if err != nil {
		return nil
	}
	entries, _ := d.ReadDir(crowdsecAcquisitionMaxEntries)
	d.Close()
	var out []string
	for _, e := range entries {
		name := e.Name()
		if strings.HasSuffix(name, ".yaml") || strings.HasSuffix(name, ".yml") {
			out = append(out, filepath.Join(dir, name))
		}
	}
	sort.Strings(out)
	if len(out) > crowdsecAcquisitionMaxFiles {
		out = out[:crowdsecAcquisitionMaxFiles]
	}
	return out
}

// crowdsecAcquisitionMaxEntries and crowdsecAcquisitionMaxFiles bound the
// acquisition directory's listing: CrowdSec's own installs hold a handful.
var (
	crowdsecAcquisitionMaxEntries = 4096
	crowdsecAcquisitionMaxFiles   = 256
)

func acquisitionOf(doc acquisitionDoc, file string) CrowdSecAcquisition {
	a := CrowdSecAcquisition{Source: doc.Source, Type: doc.Labels.Type, File: file}
	paths := doc.Filenames
	if doc.Filename != "" {
		paths = append([]string{doc.Filename}, paths...)
	}
	if a.Source == "" && len(paths) > 0 {
		a.Source = "file"
	}
	switch a.Source {
	case "file":
		a.Target = strings.Join(paths, " ")
		exists := false
		// The dashboard's container mounts /var/log at its own path.
		for _, p := range paths {
			if m, _ := filepath.Glob(crowdsecLogRoot + p); len(m) > 0 {
				exists = true
			}
		}
		a.Exists = &exists
	case "journalctl":
		a.Target = strings.Join(doc.Journal, " ")
	case "docker":
		a.Target = strings.Join(doc.Container, " ")
	}
	return a
}

// acquisitionRead sums the metrics of the sources an acquisition covers:
// file:<path> for each file a glob matched, journalctl:journalctl-<filter>
// for a journal filter.
func acquisitionRead(a CrowdSecAcquisition, doc acquisitionDoc, metrics map[string]acquisitionMetric) (lines, parsed, unparsed int, read bool) {
	for key, n := range metrics {
		kind, target, _ := strings.Cut(key, ":")
		hit := false
		switch {
		case a.Source == "file" && kind == "file":
			for _, p := range strings.Fields(a.Target) {
				if ok, _ := filepath.Match(p, target); ok || p == target {
					hit = true
				}
			}
		case a.Source == "journalctl" && kind == "journalctl":
			for _, f := range doc.Journal {
				if strings.Contains(target, f) {
					hit = true
				}
			}
		case a.Source == kind:
			hit = true
		}
		if hit {
			lines, parsed, unparsed, read = lines+n.reads, parsed+n.parsed, unparsed+n.unparsed, true
		}
	}
	return
}

// crowdsecLogCandidate is a service whose log CrowdSec has a collection for.
type crowdsecLogCandidate struct {
	service    string
	collection string
	files      []string
	// unit is the systemd unit whose journal holds the log where no file
	// does (sshd on a host with no syslog daemon).
	units []string
	tool  string
}

var crowdsecLogCandidates = []crowdsecLogCandidate{
	{"sshd", "crowdsecurity/sshd", []string{"/var/log/auth.log", "/var/log/secure"}, []string{"ssh.service", "sshd.service"}, "sshd"},
	{"nginx", "crowdsecurity/nginx", []string{"/var/log/nginx/access.log", "/var/log/nginx/error.log"}, nil, ""},
	{"apache", "crowdsecurity/apache2", []string{"/var/log/apache2/access.log", "/var/log/httpd/access_log"}, nil, ""},
	{"caddy", "crowdsecurity/caddy", []string{"/var/log/caddy/access.log"}, nil, ""},
	{"traefik", "crowdsecurity/traefik", []string{"/var/log/traefik/access.log", "/var/log/traefik/traefik.log"}, nil, ""},
}

// crowdsecLogGaps names the service logs on this host nothing reads, and
// the read ones whose collection is not installed. A log the dashboard
// cannot see is not named: it says only what it found.
func crowdsecLogGaps(acq []CrowdSecAcquisition, hub *CrowdSecHub) []CrowdSecLogGap {
	gaps := []CrowdSecLogGap{}
	for _, c := range crowdsecLogCandidates {
		log := ""
		for _, f := range c.files {
			if _, err := os.Stat(crowdsecLogRoot + f); err == nil {
				log = f
				break
			}
		}
		journal := false
		if log == "" {
			if c.tool == "" || !hasTool(c.tool) {
				continue
			}
			journal = true
			log = "the journal (" + strings.Join(c.units, " or ") + ")"
		}
		covered := false
		for _, a := range acq {
			switch {
			case !journal && a.Source == "file":
				for _, p := range strings.Fields(a.Target) {
					if ok, _ := filepath.Match(p, log); ok || p == log {
						covered = true
					}
				}
			case journal && a.Source == "journalctl":
				for _, u := range c.units {
					if strings.Contains(a.Target, u) {
						covered = true
					}
				}
			}
		}
		switch {
		case !covered:
			gaps = append(gaps, CrowdSecLogGap{Service: c.service, Log: log, Collection: c.collection, Problem: "unread"})
		case hub != nil && !containsString(hub.Collections, c.collection):
			gaps = append(gaps, CrowdSecLogGap{Service: c.service, Log: log, Collection: c.collection, Problem: "unparsed"})
		}
	}
	return gaps
}

// readFirewallMode reads the firewall bouncer's mode and checks the host has
// what it drives: nftables needs nft, iptables and ipset need ipset (the
// bouncer's iptables mode keeps its addresses in ipset sets).
func readFirewallMode() *CrowdSecFirewallMode {
	for _, name := range []string{"crowdsec-firewall-bouncer.yaml", "cs-firewall-bouncer.yaml"} {
		path := filepath.Join(crowdsecConfigDir, "bouncers", name)
		b, err := readHostFile(path, 1<<20)
		if err != nil {
			continue
		}
		var c struct {
			Mode string `yaml:"mode"`
		}
		if yaml.Unmarshal(b, &c) != nil {
			return &CrowdSecFirewallMode{Config: path}
		}
		f := &CrowdSecFirewallMode{Config: path, Mode: strings.ToLower(strings.TrimSpace(c.Mode))}
		switch f.Mode {
		case "nftables":
			if !hasTool("nft") {
				f.Missing = "nft"
			}
		case "iptables", "ipset":
			if !hasTool("ipset") {
				f.Missing = "ipset"
			} else if f.Mode == "iptables" && !hasTool("iptables") {
				f.Missing = "iptables"
			}
		}
		return f
	}
	return nil
}
