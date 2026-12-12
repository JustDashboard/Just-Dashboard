package netsec

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Installing Suricata leaves it watching whatever interface the package
// guessed, with no rules until somebody runs suricata-update, and stopped on
// Debian (RUN=no). The page walks the rest of the way: which interface it
// captures and whether that capture is seeing packets, when the rules were
// last fetched and fetching them again, starting it, and — read only — what
// an inline (IPS) deployment's queue rules do when Suricata is not there to
// answer, which is the one property that decides whether IPS can cut the
// host off.

var (
	suricataYAML    = "/etc/suricata/suricata.yaml"
	suricataSources = "/var/lib/suricata/update/sources"
)

// SuricataCapture is the newest stats event: whether the capture sees
// packets at all.
type SuricataCapture struct {
	At             string `json:"at"`
	Uptime         int64  `json:"uptimeSeconds"`
	KernelPackets  uint64 `json:"kernelPackets"`
	KernelDrops    uint64 `json:"kernelDrops"`
	DecoderPackets uint64 `json:"decoderPackets"`
}

// SuricataInterfaces is where capture is configured and what the host offers
// instead.
type SuricataInterfaces struct {
	// Configured are the interfaces Suricata captures on: the one its command
	// line names, or suricata.yaml's af-packet entries without the "default"
	// template.
	Configured []string `json:"configured"`
	// Source is where Configured is written: suricata.yaml, or the
	// environment file and variable the unit reads (OPTIONS in
	// /etc/sysconfig/suricata), or the unit itself.
	Source string `json:"source,omitempty"`
	// Candidates are the host's interfaces that are up and not loopback.
	Candidates []string `json:"candidates"`
	// Host is every interface but loopback with what it carries, for the
	// choice.
	Host []HostInterface `json:"host"`
	// Missing are configured interfaces the host does not have, and Down
	// configured ones that exist and are down: either captures nothing.
	Missing []string `json:"missing,omitempty"`
	Down    []string `json:"down,omitempty"`
	// Editable says the interface can be changed from here; Reason says why
	// not where it cannot.
	Editable bool   `json:"editable"`
	Reason   string `json:"reason,omitempty"`
}

// HostInterface is one of the host's interfaces as the choice shows it: up or
// down, its addresses, whether the default route leaves through it, and what
// it is (the network, containers, the tailnet, a VPN).
type HostInterface struct {
	Name         string   `json:"name"`
	Up           bool     `json:"up"`
	Addresses    []string `json:"addresses"`
	DefaultRoute bool     `json:"defaultRoute,omitempty"`
	Kind         string   `json:"kind"`
}

// SuricataRules is the rule set: the files suricata.yaml loads, how many
// rules are enabled in them, when they were written and by what.
type SuricataRules struct {
	// File is the first rule file, kept for callers that know one.
	File  string             `json:"file"`
	Dir   string             `json:"dir,omitempty"`
	Files []SuricataRuleFile `json:"files"`
	// UpdatedAt is the newest rule file's time.
	UpdatedAt string   `json:"updatedAt,omitempty"`
	Sources   []string `json:"sources"`
	// Updater says suricata-update is installed.
	Updater bool `json:"updater"`
	// Unloaded is a rule file suricata-update wrote that suricata.yaml does
	// not load: Ubuntu 22.04's Suricata reads /etc/suricata/rules while
	// suricata-update writes /var/lib/suricata/rules, and the fetched rules
	// then sit unused.
	Unloaded string `json:"unloaded,omitempty"`
	loaded   *int
}

// SuricataRuleFile is one file suricata.yaml loads.
type SuricataRuleFile struct {
	Path   string `json:"path"`
	Exists bool   `json:"exists"`
	Rules  int    `json:"rules"`
}

// NFQueueRule is one rule sending packets to a userspace queue.
type NFQueueRule struct {
	Source string `json:"source"`
	Chain  string `json:"chain"`
	Queue  string `json:"queue"`
	// Bypass is fail-open: with nothing reading the queue the kernel
	// accepts the packet instead of dropping it.
	Bypass bool   `json:"bypass"`
	Rule   string `json:"rule"`
}

// SuricataInline is the inline deployment's evidence. It is read, never
// written: changing a queue rule changes what reaches every port of the host,
// the dashboard's included.
type SuricataInline struct {
	Queues []NFQueueRule `json:"queues"`
	// FailOpen is every queue rule bypassing when Suricata is not reading.
	FailOpen bool   `json:"failOpen"`
	Words    string `json:"words"`
	Error    string `json:"error,omitempty"`
}

// suricataInterfaces says where Suricata captures, whether that can be
// changed from here, and what the host has.
func suricataInterfaces(svc suricataService, layout suricataLayout, mode string) SuricataInterfaces {
	host := hostInterfaces()
	in := SuricataInterfaces{Configured: []string{}, Candidates: []string{}, Host: []HostInterface{}}
	for _, h := range host {
		if h.Up {
			in.Candidates = append(in.Candidates, h.Name)
		}
		// A container's end of a veth pair is one container's traffic, and a
		// host with forty of them would bury the choice.
		if h.Kind != "virtual" {
			in.Host = append(in.Host, h)
		}
	}
	switch {
	case svc.Iface != "":
		in.Configured = []string{svc.Iface}
		in.Source = "the service's command line"
		if svc.IfaceFile != "" {
			in.Source = svc.IfaceVar + " in " + svc.IfaceFile
		}
	default:
		in.Configured = append(in.Configured, layout.AfPacket...)
		in.Source = "suricata.yaml"
	}
	for _, name := range in.Configured {
		found := false
		for _, h := range host {
			if h.Name == name {
				found = true
				if !h.Up {
					in.Down = append(in.Down, name)
				}
			}
		}
		if !found && len(host) > 0 {
			in.Missing = append(in.Missing, name)
		}
	}
	switch {
	// A move restarts a running Suricata, and systemd refuses that start
	// while the unit's settings file is refused: the put-back's restart is
	// refused too, and the engine was left stopped.
	case svc.Refused != "" && svc.RefusedStops:
		in.Reason = "Held until the settings file systemd refuses is fixed."
	case mode == "ips" && svc.Queue:
		in.Reason = "Inline mode reads a netfilter queue, not an interface."
	case svc.Iface != "" && svc.IfaceFile == "":
		in.Reason = "The service names its interface on its own command line, which overrides suricata.yaml."
	case svc.Iface != "":
		in.Editable = true
	case svc.Capture != "" && svc.Capture != "af-packet":
		in.Reason = "Suricata captures with " + svc.Capture + ", which this page does not change."
	case len(in.Configured) == 0:
		in.Reason = "suricata.yaml has no af-packet interface to change."
	default:
		if _, err := os.Stat(hostPath(suricataConfigOf(svc))); err != nil {
			in.Reason = suricataConfigOf(svc) + " could not be read"
		} else {
			in.Editable = true
		}
	}
	return in
}

func suricataConfigOf(svc suricataService) string {
	if svc.Config != "" {
		return svc.Config
	}
	return suricataYAML
}

// hostInterfaces is a variable so tests stand in their own host.
var hostInterfaces = readHostInterfaces

// readHostInterfaces lists the host's interfaces with what each is: the
// backend shares the host's network namespace, so its own view is the
// host's. The default route and the kind are read as the host network
// reading reads them (netinfo.go).
func readHostInterfaces() []HostInterface {
	out := []HostInterface{}
	ifaces, err := net.Interfaces()
	if err != nil {
		return out
	}
	root := "/proc"
	if hostProc := os.Getenv("HOST_PROC"); hostProc != "" {
		root = hostProc
	}
	route4, _ := os.ReadFile(filepath.Join(root, "net", "route"))
	route6, _ := os.ReadFile(filepath.Join(root, "net", "ipv6_route"))
	defaults := defaultRouteInterfaces(route4, route6)
	kinds := readInterfaceKinds()
	for _, i := range ifaces {
		h := HostInterface{Name: i.Name, Up: i.Flags&net.FlagUp != 0, Addresses: []string{}, DefaultRoute: defaults[i.Name], Kind: kinds.of(i.Name)}
		if h.Kind == "loopback" || i.Flags&net.FlagLoopback != 0 {
			continue
		}
		if addrs, err := i.Addrs(); err == nil {
			for _, a := range addrs {
				if p, err := netip.ParsePrefix(a.String()); err == nil && !p.Addr().IsLinkLocalUnicast() {
					h.Addresses = append(h.Addresses, p.Addr().String())
				}
			}
		}
		// IPv4 first: it is the address a reader recognises.
		sort.SliceStable(h.Addresses, func(a, b int) bool {
			return strings.Contains(h.Addresses[a], ".") && !strings.Contains(h.Addresses[b], ".")
		})
		out = append(out, h)
	}
	sort.SliceStable(out, func(a, b int) bool {
		if out[a].DefaultRoute != out[b].DefaultRoute {
			return out[a].DefaultRoute
		}
		if ra, rb := KindRank(out[a].Kind), KindRank(out[b].Kind); ra != rb {
			return ra < rb
		}
		return out[a].Name < out[b].Name
	})
	return out
}

// hostCandidates are the host's interfaces that are up.
func hostCandidates() []string {
	out := []string{}
	for _, h := range hostInterfaces() {
		if h.Up {
			out = append(out, h.Name)
		}
	}
	return out
}

var afPacketItemRe = regexp.MustCompile(`^(\s*-\s*interface:\s*)(\S+)(.*)$`)

// afPacketInterfaces lists the interfaces under suricata.yaml's top-level
// af-packet key, in order, leaving out the "default" template.
func afPacketInterfaces(yaml string) []string {
	out := []string{}
	inSection := false
	for _, line := range strings.Split(yaml, "\n") {
		if topLevelKey(line) {
			inSection = strings.HasPrefix(line, "af-packet:")
			continue
		}
		if !inSection {
			continue
		}
		if m := afPacketItemRe.FindStringSubmatch(line); m != nil && m[2] != "default" {
			out = append(out, strings.Trim(m[2], `"'`))
		}
	}
	return out
}

func topLevelKey(line string) bool {
	return line != "" && line[0] != ' ' && line[0] != '\t' && line[0] != '#' && line[0] != '-' && strings.Contains(line, ":")
}

// setAfPacketInterface rewrites the first non-default af-packet interface,
// line for line, so every comment and every other setting of the file stays
// as the operator left it.
func setAfPacketInterface(yaml, iface string) (string, string, error) {
	lines := strings.Split(yaml, "\n")
	inSection := false
	for i, line := range lines {
		if topLevelKey(line) {
			inSection = strings.HasPrefix(line, "af-packet:")
			continue
		}
		if !inSection {
			continue
		}
		m := afPacketItemRe.FindStringSubmatch(line)
		if m == nil || m[2] == "default" {
			continue
		}
		lines[i] = m[1] + iface + m[3]
		return strings.Join(lines, "\n"), strings.Trim(m[2], `"'`), nil
	}
	return "", "", fmt.Errorf("suricata.yaml has no af-packet interface to change")
}

// execArgv is the argv of `systemctl show -p ExecStart`.
func execArgv(out string) string {
	_, after, ok := strings.Cut(out, "argv[]=")
	if !ok {
		return ""
	}
	argv, _, _ := strings.Cut(after, " ;")
	return argv
}

// suricataUpdateOutput is where suricata-update writes by default.
var suricataUpdateOutput = "/var/lib/suricata/rules/suricata.rules"

func suricataRules(layout suricataLayout) SuricataRules {
	r := SuricataRules{Dir: layout.RuleDir, Files: []SuricataRuleFile{}, Sources: []string{}, Updater: hasTool("suricata-update")}
	if len(layout.RuleFiles) > 0 {
		r.File = layout.RuleFiles[0]
	}
	var newest time.Time
	loaded, any := 0, false
	for _, path := range layout.RuleFiles {
		f := SuricataRuleFile{Path: path}
		if n, mod, err := countRuleFile(path); err == nil {
			f.Exists, f.Rules = true, n
			loaded += n
			any = true
			if mod.After(newest) {
				newest = mod
			}
		}
		r.Files = append(r.Files, f)
	}
	if any {
		r.loaded = &loaded
	}
	if !newest.IsZero() {
		r.UpdatedAt = newest.UTC().Format(time.RFC3339)
	}
	// suricata-update's own output, newer than anything loaded, is rules
	// fetched and then never read. Once an update writes where suricata.yaml
	// loads, the old copy is the older one and stops being reported.
	if !slices.Contains(layout.RuleFiles, suricataUpdateOutput) {
		if st, err := os.Stat(hostPath(suricataUpdateOutput)); err == nil && st.ModTime().After(newest) {
			r.Unloaded = suricataUpdateOutput
		}
	}
	entries, err := listDirNoWait(hostPath(suricataSources), suricataSourcesMax)
	if err != nil {
		return r
	}
	for _, e := range entries {
		if name := e.Name(); strings.HasSuffix(name, ".yaml") {
			r.Sources = append(r.Sources, strings.ReplaceAll(strings.TrimSuffix(name, ".yaml"), "-", "/"))
		}
	}
	sort.Strings(r.Sources)
	return r
}

// suricataSourcesMax bounds the listing of suricata-update's sources, as
// every read of the page's poll is: a host enables a handful, and on the RHEL
// family /var/lib/suricata is the suricata account's to fill.
var suricataSourcesMax = 4096

// latestCapture reads the newest stats event in the tail.
func latestCapture(eve []byte) *SuricataCapture {
	var newest *SuricataCapture
	sc := bufio.NewScanner(bytes.NewReader(eve))
	sc.Buffer(make([]byte, 0, 64<<10), 4<<20)
	for sc.Scan() {
		line := sc.Bytes()
		if !bytes.Contains(line, []byte(`"stats"`)) {
			continue
		}
		var e struct {
			Timestamp string `json:"timestamp"`
			EventType string `json:"event_type"`
			Stats     struct {
				Uptime  int64 `json:"uptime"`
				Capture struct {
					KernelPackets uint64 `json:"kernel_packets"`
					KernelDrops   uint64 `json:"kernel_drops"`
				} `json:"capture"`
				Decoder struct {
					Pkts uint64 `json:"pkts"`
				} `json:"decoder"`
			} `json:"stats"`
		}
		if json.Unmarshal(line, &e) != nil || e.EventType != "stats" {
			continue
		}
		newest = &SuricataCapture{At: eveTime(e.Timestamp), Uptime: e.Stats.Uptime, KernelPackets: e.Stats.Capture.KernelPackets,
			KernelDrops: e.Stats.Capture.KernelDrops, DecoderPackets: e.Stats.Decoder.Pkts}
	}
	return newest
}

// readInline reads every rule that sends packets to a queue.
func readInline(ctx context.Context) SuricataInline {
	in := SuricataInline{Queues: []NFQueueRule{}}
	var problems []string
	for _, tool := range []string{"iptables-save", "ip6tables-save"} {
		if !hasTool(tool) {
			continue
		}
		out, err := run(ctx, tool)
		if err != nil {
			problems = append(problems, tool+": "+firstLine(out+" "+err.Error()))
			continue
		}
		in.Queues = append(in.Queues, parseIptablesQueues(out, tool)...)
	}
	if hasTool("nft") {
		if out, err := run(ctx, "nft", "-j", "list", "ruleset"); err != nil {
			problems = append(problems, "nft: "+firstLine(out+" "+err.Error()))
		} else {
			in.Queues = append(in.Queues, parseNFTQueues(out)...)
		}
	}
	if len(problems) > 0 {
		in.Error = strings.Join(problems, "; ")
	}
	in.FailOpen = len(in.Queues) > 0
	for _, q := range in.Queues {
		in.FailOpen = in.FailOpen && q.Bypass
	}
	switch {
	case len(in.Queues) == 0:
		in.Words = "No rule sends packets to a queue, so nothing waits on Suricata: inline mode would inspect nothing, and its absence drops nothing."
	case in.FailOpen:
		in.Words = "Every queue rule bypasses when nothing reads the queue: if Suricata stops, traffic passes uninspected rather than stopping."
	default:
		in.Words = "A queue rule without bypass drops what it queues whenever Suricata is not reading — a stopped or restarting Suricata then cuts that traffic, the dashboard's included if it is queued."
	}
	return in
}

var queueNumRe = regexp.MustCompile(`--queue-(?:num|balance)\s+(\S+)`)

func parseIptablesQueues(out, tool string) []NFQueueRule {
	var rules []NFQueueRule
	for _, line := range strings.Split(out, "\n") {
		if !strings.HasPrefix(line, "-A ") || !strings.Contains(line, "-j NFQUEUE") {
			continue
		}
		fields := strings.Fields(line)
		r := NFQueueRule{Source: tool, Chain: fields[1], Queue: "0", Bypass: strings.Contains(line, "--queue-bypass"), Rule: line}
		if m := queueNumRe.FindStringSubmatch(line); m != nil {
			r.Queue = m[1]
		}
		rules = append(rules, r)
	}
	return rules
}

func parseNFTQueues(out string) []NFQueueRule {
	var doc struct {
		Nftables []map[string]json.RawMessage `json:"nftables"`
	}
	if json.Unmarshal([]byte(out), &doc) != nil {
		return nil
	}
	var rules []NFQueueRule
	for _, item := range doc.Nftables {
		raw, ok := item["rule"]
		if !ok {
			continue
		}
		var r struct {
			Family, Table, Chain string
			Expr                 []map[string]json.RawMessage `json:"expr"`
		}
		if json.Unmarshal(raw, &r) != nil {
			continue
		}
		for _, e := range r.Expr {
			q, ok := e["queue"]
			if !ok {
				continue
			}
			var queue struct {
				Num   json.RawMessage `json:"num"`
				Flags json.RawMessage `json:"flags"`
			}
			if json.Unmarshal(q, &queue) != nil {
				continue
			}
			rules = append(rules, NFQueueRule{Source: "nftables", Chain: r.Family + " " + r.Table + " " + r.Chain,
				Queue: nftQueueNum(queue.Num), Bypass: strings.Contains(string(queue.Flags), "bypass"),
				Rule: "queue " + nftQueueNum(queue.Num) + " " + strings.Trim(string(queue.Flags), `"[]`)})
		}
	}
	return rules
}

// nftQueueNum reads "num": 0 or "num": {"range": [1, 3]}.
func nftQueueNum(raw json.RawMessage) string {
	var n int
	if json.Unmarshal(raw, &n) == nil {
		return strconv.Itoa(n)
	}
	var r struct {
		Range []int `json:"range"`
	}
	if json.Unmarshal(raw, &r) == nil && len(r.Range) == 2 {
		return fmt.Sprintf("%d:%d", r.Range[0], r.Range[1])
	}
	if len(raw) == 0 {
		return "0"
	}
	return string(raw)
}

// Everything below changes the host: the capture interface, the rule set and
// the service's state. Each is a fixed argv, and each is checked by
// Suricata's own parser or service state before it is reported done.

var suricataIfaceRe = regexp.MustCompile(`^[A-Za-z0-9_.:@-]{1,15}$`)

// SuricataInterfacePlan is a validated interface change: the file the
// interface is written in (suricata.yaml, or the environment file the unit
// reads it from) and the content it will have.
type SuricataInterfacePlan struct {
	Interface string
	Previous  string
	// File is the file that changes.
	File string
	// onHost is where File's links lead on the host, and open where this
	// process writes it: the file the page read, and the one systemd and
	// Suricata read, so a link stays a link.
	onHost, open string
	content      string
	original     []byte
	mode         os.FileMode
	// uid and gid are the file's owner, kept by the write as its mode is:
	// Rocky 9's /etc/sysconfig/suricata is suricata:root 0600.
	uid, gid int
	config   string
}

// PlanSuricataInterface validates an interface change. Nothing is written.
func (s *Service) PlanSuricataInterface(ctx context.Context, iface string) (*SuricataInterfacePlan, error) {
	iface = strings.TrimSpace(iface)
	if !suricataIfaceRe.MatchString(iface) {
		return nil, fmt.Errorf("%q is not an interface name", iface)
	}
	if !hasTool("suricata") {
		return nil, fmt.Errorf("suricata is not installed on this host")
	}
	svc := readSuricataService(ctx)
	layout := readSuricataLayout(ctx, svc.Config)
	mode, _, _ := suricataModeOf(svc, layout)
	setup := suricataInterfaces(svc, layout, mode)
	if !setup.Editable {
		return nil, fmt.Errorf("%s", setup.Reason)
	}
	if !slices.Contains(setup.Candidates, iface) {
		return nil, fmt.Errorf("%s is not an interface that is up on this host", iface)
	}
	plan := &SuricataInterfacePlan{Interface: iface, config: suricataConfigOf(svc)}
	if svc.IfaceFile != "" {
		plan.File = svc.IfaceFile
	} else {
		plan.File = suricataConfigOf(svc)
	}
	// Read where the host's links lead, as the page read it: opened at this
	// process's own path, an absolute link (/etc/default/suricata into
	// /usr/share) led into the dashboard's container, and the rename that
	// writes it would have put a file in the link's place.
	onHost, open, err := resolveHostOpen(plan.File)
	if err != nil {
		return nil, err
	}
	f, st, err := openHostResolved(onHost, open)
	if err != nil {
		return nil, err
	}
	original, err := readAtMost(f, plan.File, suricataConfigMax)
	f.Close()
	if err != nil {
		return nil, err
	}
	plan.onHost, plan.open = onHost, open
	plan.original, plan.mode, plan.uid, plan.gid = original, st.Mode().Perm(), -1, -1
	if sys, ok := st.Sys().(*syscall.Stat_t); ok {
		plan.uid, plan.gid = int(sys.Uid), int(sys.Gid)
	}
	if svc.IfaceFile != "" {
		plan.content, err = setEnvInterface(string(original), svc.IfaceVar, svc.Iface, iface)
		plan.Previous = svc.Iface
	} else {
		plan.content, plan.Previous, err = setAfPacketInterface(string(original), iface)
	}
	if err != nil {
		return nil, err
	}
	if plan.Previous == iface {
		return nil, fmt.Errorf("Suricata already captures on %s", iface)
	}
	return plan, nil
}

// setEnvInterface rewrites the interface after -i, --af-packet= or --pcap= in
// one variable of an environment file, leaving every other line and word as
// it was.
func setEnvInterface(body, name, old, iface string) (string, error) {
	re := regexp.MustCompile(`(^|[\s"'])(-i\s+|--af-packet=|--pcap=)` + regexp.QuoteMeta(old) + `($|[\s"'])`)
	lines := strings.Split(body, "\n")
	for i, line := range lines {
		key, _, ok := strings.Cut(strings.TrimPrefix(strings.TrimSpace(line), "export "), "=")
		if !ok || strings.TrimSpace(key) != name || !re.MatchString(line) {
			continue
		}
		lines[i] = re.ReplaceAllString(line, "${1}${2}"+iface+"${3}")
		return strings.Join(lines, "\n"), nil
	}
	return "", fmt.Errorf("%s does not name %s in a way this page can change", name, old)
}

// ApplySuricataInterface writes the change, tests the configuration with
// `suricata -T`, puts the file back on failure, and restarts a running
// Suricata onto it — restoring the previous interface if it does not come
// back. The environment file is not something -T reads, so for it the
// restart is the test.
func (s *Service) ApplySuricataInterface(ctx context.Context, plan *SuricataInterfacePlan, out LineWriter) error {
	path := plan.open
	if path == "" {
		path = hostPath(plan.File)
	}
	if plan.onHost != "" && plan.onHost != plan.File {
		out.Status("Writing %s, where %s leads", plan.onHost, plan.File)
	} else {
		out.Status("Writing %s", plan.File)
	}
	// The plan was read when the request came; what is there now is
	// written over only while it is still what was read, so an edit made
	// in between, by hand or by another move, is not lost.
	if now, err := suricataFileNow(plan, path); err != nil || !bytes.Equal(now, plan.original) {
		return fmt.Errorf("%s changed since the page read it, so nothing was written; open the page again to see it as it is", plan.File)
	}
	if err := writeFileKeepingOwner(path, []byte(plan.content), plan.mode, plan.uid, plan.gid); err != nil {
		return err
	}
	forgetSuricataLayout()
	// The put-back is made only over the job's own change: the test and
	// the restart take minutes, and an edit made meanwhile stays.
	restore := func(why string) error {
		out.Status("%s — putting the previous file back", why)
		defer forgetSuricataLayout()
		if now, err := suricataFileNow(plan, path); err != nil || !bytes.Equal(now, []byte(plan.content)) {
			return fmt.Errorf("%s was changed by something else meanwhile and was left as it is", plan.File)
		}
		return writeFileKeepingOwner(path, plan.original, plan.mode, plan.uid, plan.gid)
	}
	out.Status("Testing the configuration with suricata -T")
	if text, err := runLong(ctx, 2*time.Minute, "suricata", "-T", "-c", plan.config); err != nil {
		lines(out, text)
		if rerr := restore("Rejected"); rerr != nil {
			return fmt.Errorf("suricata rejected the configuration and restoring it failed: %w", rerr)
		}
		return fmt.Errorf("suricata rejected the configuration; the previous interface %s was kept", plan.Previous)
	}
	// Read back as the page reads it: a drop-in's Environment=, an include
	// in suricata.yaml or a second af-packet entry can still name the old
	// interface, and a move that changed a file and not the capture is not
	// one.
	// The old interface still named beside the new one is no move either:
	// Suricata captures on both, and on one the server lacks it fails to
	// start. Nothing read back is not taken for a move.
	if now := suricataCapturesOn(ctx); !slices.Contains(now, plan.Interface) || slices.Contains(now, plan.Previous) {
		why := "Suricata would still capture on " + strings.Join(now, ", ")
		if len(now) == 0 {
			why = "Where Suricata captures could not be read back"
		}
		if rerr := restore(why); rerr != nil {
			return fmt.Errorf("%s did not move the capture and restoring it failed: %w", plan.File, rerr)
		}
		if len(now) == 0 {
			return fmt.Errorf("%s was changed and where Suricata captures could not be read back, so the file was put back", plan.File)
		}
		return fmt.Errorf("%s was changed and Suricata would still capture on %s: something else names its interface, so the file was put back",
			plan.File, strings.Join(now, ", "))
	}
	active, _ := run(ctx, "systemctl", "is-active", "suricata")
	if strings.TrimSpace(active) != "active" {
		out.Status("Suricata is not running; it captures on %s when it starts", plan.Interface)
		return nil
	}
	out.Status("Restarting Suricata onto %s", plan.Interface)
	if text, err := runLong(ctx, 2*time.Minute, "systemctl", "restart", "suricata"); err != nil || !settledActive(ctx) {
		lines(out, text)
		if rerr := restore("Suricata did not come back"); rerr != nil {
			return fmt.Errorf("suricata did not restart on %s and restoring the file failed: %w", plan.Interface, rerr)
		}
		if _, err := runLong(ctx, 2*time.Minute, "systemctl", "restart", "suricata"); err != nil || !settledActive(ctx) {
			return fmt.Errorf("suricata did not restart on %s, and did not come back on %s either", plan.Interface, plan.Previous)
		}
		return fmt.Errorf("suricata did not restart on %s; it is back on %s", plan.Interface, plan.Previous)
	}
	out.Status("Suricata captures on %s", plan.Interface)
	return nil
}

// UpdateSuricataRules fetches the rule set with suricata-update — which tests
// it with Suricata's own parser before installing it — into the directory
// suricata.yaml loads suricata.rules from, and has a running Suricata reload
// it. suricata-update writes /var/lib/suricata/rules by default, and where
// suricata.yaml loads from elsewhere (Ubuntu 22.04: /etc/suricata/rules) the
// default would leave the new rules unread.
func (s *Service) UpdateSuricataRules(ctx context.Context, out LineWriter) error {
	if !hasTool("suricata-update") {
		return fmt.Errorf("suricata-update is not installed on this host")
	}
	svc := readSuricataService(ctx)
	layout := readSuricataLayout(ctx, svc.Config)
	before := suricataRules(layout)
	args := []string{}
	if dir := suricataUpdateDir(layout); dir != "" && dir != filepath.Dir(suricataUpdateOutput) {
		args = append(args, "-o", dir)
		out.Status("Fetching rules with suricata-update into %s, where suricata.yaml loads them", dir)
	} else {
		out.Status("Fetching rules with suricata-update")
	}
	text, err := runLong(ctx, 10*time.Minute, "suricata-update", args...)
	lines(out, text)
	if err != nil {
		return fmt.Errorf("suricata-update failed; the rules in force are unchanged")
	}
	after := suricataRules(layout)
	if after.loaded == nil {
		return fmt.Errorf("suricata-update finished, and suricata.yaml loads no rule file it wrote")
	}
	was := 0
	if before.loaded != nil {
		was = *before.loaded
	}
	out.Status("%d rules enabled (%+d)", *after.loaded, *after.loaded-was)
	if suricataActive(ctx) {
		out.Status("Reloading the rules into the running Suricata")
		if text, err := runLong(ctx, 2*time.Minute, "systemctl", "reload", "suricata"); err != nil {
			lines(out, text)
			return fmt.Errorf("the rules were updated but the running Suricata did not reload them")
		}
	}
	return nil
}

// suricataUpdateDir is the directory of the loaded rule file named
// suricata.rules, which is the one file suricata-update writes.
func suricataUpdateDir(layout suricataLayout) string {
	for _, f := range layout.RuleFiles {
		if filepath.Base(f) == "suricata.rules" {
			return filepath.Dir(f)
		}
	}
	return ""
}

// StartSuricata enables and starts the service, and says whether it stayed up.
func (s *Service) StartSuricata(ctx context.Context, out LineWriter) error {
	if !hasTool("suricata") {
		return fmt.Errorf("suricata is not installed on this host")
	}
	out.Status("Enabling and starting suricata")
	if text, err := runLong(ctx, 2*time.Minute, "systemctl", "enable", "--now", "suricata"); err != nil {
		lines(out, text)
		return fmt.Errorf("suricata did not start")
	}
	// A unit that forks reports started before a bad configuration stops it;
	// a moment later is when that shows.
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(suricataSettle):
	}
	if !suricataActive(ctx) {
		if text, err := runLong(ctx, 30*time.Second, "journalctl", "-u", "suricata", "-n", "12", "--no-pager", "-o", "cat"); err == nil {
			lines(out, text)
		}
		return fmt.Errorf("suricata started and then stopped; its journal above says why")
	}
	out.Status("Suricata is running")
	return nil
}

// settledActive is Suricata running a settle after a restart: a unit that
// forks reports started before a capture that cannot open stops it.
func settledActive(ctx context.Context) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(suricataSettle):
	}
	return suricataActive(ctx)
}

// suricataCapturesOn is where Suricata will capture as the page reads it: the
// interface its command line names, with the environment expanded, else
// suricata.yaml's af-packet entries as Suricata resolves them.
func suricataCapturesOn(ctx context.Context) []string {
	forgetSuricataLayout()
	svc := readSuricataService(ctx)
	if svc.Iface != "" {
		return []string{svc.Iface}
	}
	return readSuricataLayout(ctx, svc.Config).AfPacket
}

// suricataSettle is how long a start is given before it is believed.
var suricataSettle = 3 * time.Second

func suricataActive(ctx context.Context) bool {
	out, _ := run(ctx, "systemctl", "is-active", "suricata")
	return strings.TrimSpace(out) == "active"
}

func lines(out LineWriter, text string) {
	for _, l := range strings.Split(strings.TrimSpace(text), "\n") {
		if l != "" {
			out.Line("stdout", l)
		}
	}
}

// runLong runs a host command that may take minutes — a rule download, a
// service restart — with its own deadline. A variable so tests stand a
// transcript behind it.
var runLong = func(ctx context.Context, limit time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	out, err := hostexec.CommandOnHost(ctx, name, args...).CombinedOutput()
	return string(out), err
}

// suricataFileNow is what the file the interface change writes holds now,
// read as the plan read it.
func suricataFileNow(plan *SuricataInterfacePlan, path string) ([]byte, error) {
	var f *os.File
	var err error
	if plan.open != "" {
		f, _, err = openHostResolved(plan.onHost, plan.open)
	} else {
		f, _, err = openRegularNoWait(path, false)
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return readAtMost(f, plan.File, suricataConfigMax)
}

// writeFileKeepingOwner replaces a file through a temporary file beside it,
// with the mode, owner and group it had (-1 leaves an id as the new file has
// it): a file made new is root's, and Rocky 9's /etc/sysconfig/suricata is
// suricata:root 0600.
//
// The owner and mode are set on the open temporary file, never by its name:
// on the RHEL family /etc/suricata, where suricata.yaml is written, is the
// suricata account's, which can put a link in the temporary file's place
// once it is closed, and a chmod by name follows it (to /etc/shadow, say).
func writeFileKeepingOwner(path string, data []byte, mode os.FileMode, uid, gid int) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".jd-suricata-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	err = func() error {
		if _, err := tmp.Write(data); err != nil {
			return err
		}
		if uid >= 0 || gid >= 0 {
			if err := tmp.Chown(uid, gid); err != nil {
				return err
			}
		}
		// After the chown, which clears set-id bits.
		return tmp.Chmod(mode)
	}()
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	suricataTempWritten(tmp.Name())
	return os.Rename(tmp.Name(), path)
}

// suricataTempWritten runs once the temporary file is written and closed,
// before it is renamed over the file, for a test to swap a link in.
var suricataTempWritten = func(string) {}
