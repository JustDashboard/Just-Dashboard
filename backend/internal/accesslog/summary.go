package accesslog

import (
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Filter is one question asked of the request record. It is the same struct
// for the table, the readings and the chart, so narrowing to "5xx on /api in
// the last hour" cannot mean three different things in three places — which is
// how the old log page's filter came to apply to the tail and not the search.
type Filter struct {
	Since   time.Time
	Until   time.Time
	Methods []string
	Classes []string
	Status  []int
	Path    string
	Host    string
	Client  string
	// Agent is a family as the Agents list names it (`AgentFamily`), and
	// Referer a site as Came from names it: what those lists rank is what a
	// press on one of their rows narrows to.
	Agent   string
	Referer string
	// Release keeps the requests one release answered, on a route that
	// records which did (Entry.Release).
	Release string
	MinMs   float64
	MaxMs   float64
	// PagesOnly keeps the requests a person would call a page view and drops
	// the ones a page load brings with it: framework prefetches, scripts,
	// styles, icons, manifests. A modern front end asks for six things per
	// click, and a log that shows all six is a log nobody can read for what
	// people actually opened.
	PagesOnly bool
	// Who keeps one side of the audience: WhoPeople the requests a person's
	// browser made (IsPerson), WhoBots everything else. Empty keeps both.
	Who string
	// Limit bounds the rows returned, newest first. The readings above the
	// table are still computed over everything in the window: a page showing
	// the last 200 requests must not report a p95 of only those 200.
	Limit int
	// FiguresOnly leaves out what a card, an alert or a scrape never shows:
	// the rows, the ranked tables, the audience and each column's visitors.
	// The totals, the timings and the columns are the same either way, and
	// the tables are most of what a request costs to count.
	FiguresOnly bool
}

// assetExtensions are what a page load fetches alongside the document.
var assetExtensions = map[string]bool{
	".js": true, ".mjs": true, ".css": true, ".map": true, ".json": true,
	".png": true, ".jpg": true, ".jpeg": true, ".gif": true, ".svg": true, ".ico": true,
	".webp": true, ".avif": true, ".woff": true, ".woff2": true, ".ttf": true, ".otf": true,
	".webmanifest": true, ".txt": true, ".xml": true, ".mp4": true, ".webm": true, ".pdf": true,
}

// IsPage reports whether a request is a page view rather than something a
// page view dragged in. Next.js prefetches carry `_rsc=`; every framework's
// build output lives under a handful of prefixes; the rest is decided by the
// extension. HEAD and OPTIONS are never a person.
func IsPage(e Entry) bool {
	switch e.Method {
	case "HEAD", "OPTIONS":
		return false
	}
	if strings.Contains(e.Query, "_rsc=") || strings.Contains(e.Query, "__nextDataReq") {
		return false
	}
	for _, prefix := range []string{"/_next/", "/_nuxt/", "/static/", "/assets/", "/_astro/", "/build/", "/__vite", "/.well-known/"} {
		if strings.HasPrefix(e.Path, prefix) {
			return false
		}
	}
	if i := strings.LastIndexByte(e.Path, '.'); i >= 0 && i > strings.LastIndexByte(e.Path, '/') {
		if assetExtensions[strings.ToLower(e.Path[i:])] {
			return false
		}
	}
	return true
}

// probePaths are what scanners ask every host for. A request for one of these
// that the site refused is not a visitor with a typo; it is somebody trying
// doors, and the client that tries several is worth naming.
var probePaths = []string{
	"/.env", "/.git", "/.aws", "/.ssh", "/.docker", "/.vscode",
	"/wp-login.php", "/wp-admin", "/wp-content", "/wp-includes", "/xmlrpc.php", "/wp-config",
	"/phpmyadmin", "/pma", "/adminer", "/mysql", "/phpinfo",
	"/cgi-bin", "/vendor/phpunit", "/actuator", "/console", "/boaform", "/hnap1",
	"/config.json", "/config.yml", "/config.php", "/backup", "/dump.sql", "/database.sql",
	"/etc/passwd", "/server-status", "/telescope", "/_ignition", "/debug",
}

// IsProbe reports whether a refused request looks like a scanner's probe.
func IsProbe(e Entry) bool {
	if e.Status < 400 {
		return false
	}
	lower := strings.ToLower(e.Path)
	for _, probe := range probePaths {
		if strings.HasPrefix(lower, probe) {
			return true
		}
	}
	// A refused request for a PHP or ASP page on a site that serves neither
	// is the commonest probe of all.
	for _, ext := range []string{".php", ".asp", ".aspx", ".jsp", ".cgi", ".sh", ".bak", ".sql"} {
		if strings.HasSuffix(lower, ext) {
			return true
		}
	}
	return false
}

// The two sides of the audience Filter.Who narrows to.
const (
	WhoPeople = "people"
	WhoBots   = "bots"
)

// IsPerson reports whether a request is one a person's browser made: an agent
// that says it is a browser ("Mozilla/", which every browser still sends), is
// not a program that says it is one (IsBot), on a request that is not a
// scanner's probe. Everything else — a crawler, a script, a scanner wearing a
// browser's agent, a client that sent no agent at all — is the other side.
// This is stricter than Audience's request split, which counts an absent
// agent as a person's so a format that records none is not read as all bots;
// a filter has to put every request on one side, and the side a request with
// nothing to say for itself goes on is not the people's.
func IsPerson(e Entry) bool {
	return hasFold(e.UserAgent, "mozilla/") && !IsBot(e.UserAgent) && !IsProbe(e)
}

// hasFold is a case-insensitive Contains for an ASCII needle, without the
// lowercased copy of the haystack strings.ToLower makes: it runs on every
// request a filter reads.
func hasFold(s, lowerNeedle string) bool {
	n := len(lowerNeedle)
	for i := 0; i+n <= len(s); i++ {
		j := 0
		for ; j < n; j++ {
			c := s[i+j]
			if 'A' <= c && c <= 'Z' {
				c += 'a' - 'A'
			}
			if c != lowerNeedle[j] {
				break
			}
		}
		if j == n {
			return true
		}
	}
	return false
}

// Match reports whether one request answers the question.
func (f Filter) Match(e Entry) bool {
	if !f.Since.IsZero() && e.at < f.Since.UnixNano() {
		return false
	}
	if !f.Until.IsZero() && e.at > f.Until.UnixNano() {
		return false
	}
	if len(f.Methods) > 0 && !containsFold(f.Methods, e.Method) {
		return false
	}
	if len(f.Classes) > 0 && !containsFold(f.Classes, e.Class()) {
		return false
	}
	if len(f.Status) > 0 {
		found := false
		for _, want := range f.Status {
			if want == e.Status {
				found = true
				break
			}
		}
		if !found {
			return false
		}
	}
	if f.Path != "" && !strings.Contains(strings.ToLower(e.Path), strings.ToLower(f.Path)) {
		return false
	}
	if f.Host != "" && !strings.EqualFold(f.Host, e.Host) {
		return false
	}
	if f.Release != "" && f.Release != e.Release {
		return false
	}
	if f.Client != "" && !strings.HasPrefix(e.RemoteIP, f.Client) {
		return false
	}
	if f.Agent != "" && !strings.EqualFold(f.Agent, AgentFamily(e.UserAgent)) {
		return false
	}
	if f.Referer != "" && !strings.EqualFold(f.Referer, refererHost(e.Referer, e.Host)) {
		return false
	}
	// "Pages" is what people opened: a document, and not a scanner's refused
	// probe for one — a script asking for /wp-login.php on a site that has
	// none is not a visit.
	if f.PagesOnly && (!IsPage(e) || IsProbe(e)) {
		return false
	}
	if f.Who != "" && (f.Who == WhoPeople) != IsPerson(e) {
		return false
	}
	if f.MinMs > 0 || f.MaxMs > 0 {
		if !e.timed {
			return false
		}
		if f.MinMs > 0 && e.duration < f.MinMs {
			return false
		}
		if f.MaxMs > 0 && e.duration > f.MaxMs {
			return false
		}
	}
	return true
}

func containsFold(list []string, value string) bool {
	for _, item := range list {
		if strings.EqualFold(item, value) {
			return true
		}
	}
	return false
}

// Facet is one value of a dimension with its share of the window. Errors rides
// along with the count because "the busiest path" and "the path that is
// failing" are the same table read two ways, and splitting them into two
// panels made the reader compare rows across a gap.
type Facet struct {
	Value  string   `json:"value"`
	Count  int      `json:"count"`
	Errors int      `json:"errors"`
	Bytes  int64    `json:"bytes,omitempty"`
	P95    *float64 `json:"p95,omitempty"`
	// Refused is how many were answered 4xx, and Probes how many of those
	// looked like a scanner's. On a client both together are the difference
	// between a visitor who followed a dead link and a script trying doors.
	Refused int `json:"refused,omitempty"`
	Probes  int `json:"probes,omitempty"`
}

// Bucket is one column of the request chart, counted by status family so a
// wall of red is visible without reading a single row.
type Bucket struct {
	Start  string         `json:"start"`
	Total  int            `json:"total"`
	Counts map[string]int `json:"counts"`
	P95    *float64       `json:"p95,omitempty"`
	// Bytes is what the column's answers sent, so the page's Served reading
	// can carry its hour as a line the way the request count does.
	Bytes int64 `json:"bytes"`
	// Visitors is the distinct people who opened a page in the column (see
	// Audience), so the chart can draw people over time beside the requests.
	// Two columns' visitors are not additive: one person who stayed across
	// both is in each.
	Visitors int `json:"visitors"`
}

// Latency is the distribution, not an average. A mean response time is the one
// number that hides the problem: a p50 of 30ms with a p99 of 9s is a service
// that feels broken to one user in a hundred and looks perfect in the mean.
type Latency struct {
	P50  float64 `json:"p50"`
	P75  float64 `json:"p75"`
	P90  float64 `json:"p90"`
	P95  float64 `json:"p95"`
	P99  float64 `json:"p99"`
	Max  float64 `json:"max"`
	Mean float64 `json:"mean"`
}

// Summary is everything the page draws above and beside the rows.
type Summary struct {
	Total   int            `json:"total"`
	Scanned int            `json:"scanned"`
	Classes map[string]int `json:"classes"`
	// ErrorRate and ClientErrorRate are shares of the window, 0–1. Two
	// separate readings because they are two different people's problem: 5xx
	// is the deployment's, 4xx is usually the caller's.
	ErrorRate       float64  `json:"errorRate"`
	ClientErrorRate float64  `json:"clientErrorRate"`
	Bytes           int64    `json:"bytes"`
	Latency         *Latency `json:"latency,omitempty"`
	// PerMinute is the arrival rate across the window rather than a count, so
	// the figure means the same thing whichever range is chosen.
	PerMinute float64 `json:"perMinute"`

	// Pages is how many of the requests were page views rather than what a
	// page view dragged in — the number a person means by "visits".
	Pages int `json:"pages"`

	Methods  []Facet `json:"methods"`
	Statuses []Facet `json:"statuses"`
	Paths    []Facet `json:"paths"`
	Hosts    []Facet `json:"hosts"`
	Clients  []Facet `json:"clients"`
	Agents   []Facet `json:"agents"`
	// Referers are the sites traffic arrived from, by host; a page's own
	// links to itself are not a source.
	Referers []Facet `json:"referers"`
	// Probes are the refused paths that look like scanning, and Scanners the
	// clients that asked for several of them.
	Probes   []Facet `json:"probes"`
	Scanners []Facet `json:"scanners"`
	// EdgeRules is how many requests each of the route's edge rules
	// decided in the window, every rule that decided one listed.
	EdgeRules []Facet `json:"edgeRules"`

	// Audience is who the traffic was: the people among it, apart from the
	// crawlers and scanners the tables above count alongside them.
	Audience Audience `json:"audience"`

	Buckets       []Bucket `json:"buckets"`
	BucketSeconds int      `json:"bucketSeconds"`

	First *string `json:"first,omitempty"`
	Last  *string `json:"last,omitempty"`
	// Truncated reports that the scan hit its own bound rather than the end of
	// the record, so a figure drawn from it can say it is a floor.
	Truncated bool `json:"truncated"`
}

// Result is one answer: the rows to render and the readings over the whole
// window they were taken from.
type Result struct {
	Entries []Entry `json:"entries"`
	Summary Summary `json:"summary"`
	Format  Format  `json:"format,omitempty"`
	Slowest []Entry `json:"slowest,omitempty"`
	Recent  []Entry `json:"-"`
}

// buckets is the column count of the request chart, matching the log
// histogram beside it so the two read as one instrument.
const buckets = 60

// latencyCap bounds what the percentile estimate remembers. Every sample is
// eight bytes, and an unbounded window over a busy month would otherwise be
// held in memory to answer one number. Past it the sample is a uniform one of
// the whole window (keepLatency), so a week's p95 is the week's and not its
// first few days'.
const latencyCap = 250_000

// facetCap bounds the distinct values of a dimension. A path with a request id
// in it produces a new key per request; without a bound, the top-paths table is
// a memory leak that happens to render.
const facetCap = 20_000

// Collector folds a stream of requests into one answer in a single pass. It is
// fed rather than handed a slice because the caller is reading a file it must
// not hold in memory twice.
type Collector struct {
	filter  Filter
	entries []Entry
	// newest replaces entries when the collector is fed several records one
	// after another (KeepNewest): "the last fed" is then the last record's
	// tail, not the newest requests.
	newest  *newestRows
	total   int
	scanned int

	classes  map[string]int
	methods  map[string]*Facet
	statuses map[int]*Facet
	paths    map[string]*Facet
	hosts    map[string]*Facet
	clients  map[string]*Facet
	agents   map[string]*Facet
	referers map[string]*Facet
	probes   map[string]*Facet
	edge     map[string]*Facet
	// pathLatencies is a bounded sample per path, so the top-paths table can
	// say which route is slow rather than only that one is. Bounded twice:
	// per path, and in how many paths are sampled at all, because a path
	// with an id in it is a new key per request.
	pathLatencies map[string][]float64
	pages         int
	audience      audienceTally
	// agentsRead and referersRead remember what a user agent and a referer
	// were read as: one browser's ten thousand requests in a week are one
	// agent to recognise, and recognising it is most of what a request
	// costs to count.
	agentsRead   map[string]agentReading
	referersRead map[refererKey]string

	latencies []float64
	// timed counts every timed request, of which latencies is a sample once
	// there are more than latencyCap; sample is the generator that picks it.
	timed  int
	sample uint64
	sum    float64
	max    float64
	bytes  int64
	// slowRows is the running top-N by duration, ordered slowest first.
	slowRows []Entry

	// first and last are unix nanoseconds; zero means nothing seen yet.
	first, last int64
	byMinute    map[int64]*minuteBucket
	truncated   bool
	format      Format
}

type minuteBucket struct {
	counts    map[string]int
	total     int
	bytes     int64
	latencies []float64
	// visitors are the ids of the visitors who opened a page this minute,
	// bounded by minuteVisitorsCap.
	visitors map[uint32]struct{}
}

func NewCollector(f Filter) *Collector {
	if f.Limit <= 0 || f.Limit > 5000 {
		f.Limit = 500
	}
	return &Collector{
		filter: f, classes: map[string]int{},
		methods: map[string]*Facet{}, statuses: map[int]*Facet{},
		paths: map[string]*Facet{}, hosts: map[string]*Facet{},
		clients: map[string]*Facet{}, agents: map[string]*Facet{},
		referers: map[string]*Facet{}, probes: map[string]*Facet{}, edge: map[string]*Facet{},
		pathLatencies: map[string][]float64{},
		byMinute:      map[int64]*minuteBucket{},
		audience:      newAudienceTally(),
		agentsRead:    map[string]agentReading{},
		referersRead:  map[refererKey]string{},
	}
}

// agentReading is what a user agent says about who sent it.
type agentReading struct {
	family string
	bot    bool
}

// readAgent is AgentFamily and IsBot of agent, remembered for the window.
func (c *Collector) readAgent(agent string) agentReading {
	if got, ok := c.agentsRead[agent]; ok {
		return got
	}
	got := agentReading{family: AgentFamily(agent), bot: IsBot(agent)}
	if len(c.agentsRead) < facetCap {
		c.agentsRead[agent] = got
	}
	return got
}

// refererKey is a referer with the host it was sent to, which decides whether
// it names an outside site or the site's own.
type refererKey struct{ referer, host string }

// readReferer is refererHost, remembered for the window.
func (c *Collector) readReferer(referer, host string) string {
	if referer == "" {
		return ""
	}
	key := refererKey{referer: referer, host: host}
	if got, ok := c.referersRead[key]; ok {
		return got
	}
	got := refererHost(referer, host)
	if len(c.referersRead) < facetCap {
		c.referersRead[key] = got
	}
	return got
}

// Format records which spelling the file turned out to be in, so the page can
// explain an absent latency column instead of drawing an empty one.
func (c *Collector) Format(f Format) { c.format = f }

// Truncated marks that the scan stopped early.
func (c *Collector) Truncated() { c.truncated = true }

func (c *Collector) Feed(e Entry) {
	c.scanned++
	if !c.filter.Match(e) {
		return
	}
	c.total++
	class := e.Class()
	c.classes[class]++
	c.bytes += e.Size

	if c.first == 0 || e.at < c.first {
		c.first = e.at
	}
	if e.at > c.last {
		c.last = e.at
	}

	failed := e.Status >= 500
	refused := e.Status >= 400 && e.Status < 500
	probe := IsProbe(e)
	page := IsPage(e) && !probe
	if page {
		c.pages++
	}
	if e.timed {
		c.sum += e.duration
		if e.duration > c.max {
			c.max = e.duration
		}
		c.keepLatency(e.duration)
	}
	minute := e.at / int64(time.Minute)
	bucket := c.byMinute[minute]
	if bucket == nil {
		bucket = &minuteBucket{counts: map[string]int{}}
		c.byMinute[minute] = bucket
	}
	bucket.total++
	bucket.counts[class]++
	bucket.bytes += e.Size
	if e.timed && len(bucket.latencies) < 4096 {
		bucket.latencies = append(bucket.latencies, e.duration)
	}
	if c.filter.FiguresOnly {
		return
	}

	source := c.readReferer(e.Referer, e.Host)
	agent := c.readAgent(e.UserAgent)
	c.bump(c.methods, e.Method, e, failed, refused, probe)
	c.bump(c.paths, e.Path, e, failed, refused, probe)
	c.bump(c.hosts, e.Host, e, failed, refused, probe)
	c.bump(c.clients, e.RemoteIP, e, failed, refused, probe)
	c.bump(c.agents, agent.family, e, failed, refused, probe)
	c.bump(c.referers, source, e, failed, refused, probe)
	if probe {
		c.bump(c.probes, e.Path, e, failed, refused, probe)
	}
	if e.EdgeRule != "" {
		c.bump(c.edge, e.EdgeRule, e, failed, refused, probe)
	}
	if e.timed {
		if samples, ok := c.pathLatencies[e.Path]; ok || len(c.pathLatencies) < pathSampleKeys {
			if len(samples) < pathSamplesEach {
				c.pathLatencies[e.Path] = append(samples, e.duration)
			}
		}
	}
	if facet, ok := c.statuses[e.Status]; ok {
		facet.Count++
		if failed {
			facet.Errors++
		}
	} else if len(c.statuses) < facetCap {
		c.statuses[e.Status] = &Facet{Value: strconv.Itoa(e.Status), Count: 1, Errors: boolInt(failed)}
	}

	c.keepSlowest(e)
	c.feedAudience(e, page, failed, refused, agent.bot, source, bucket)

	if c.newest != nil {
		c.newest.keep(e)
		return
	}
	// The rows are the newest N, so the window slides rather than filling up
	// and then ignoring everything after it — a table that stopped at the
	// oldest 500 requests of a day is the opposite of what a log is for.
	c.entries = append(c.entries, e)
	if len(c.entries) > c.filter.Limit*2 {
		c.entries = append(c.entries[:0], c.entries[len(c.entries)-c.filter.Limit:]...)
	}
}

// keepLatency adds one duration to the percentile sample. Up to latencyCap
// every one is kept; after that each replaces a kept one with the chance that
// keeps the sample uniform over everything seen (reservoir sampling), so the
// percentiles of a window too long to hold are estimates over all of it —
// within a fraction of a percent at this size — rather than exact figures for
// its oldest part. The generator is seeded the same for every collector, so
// one window read twice gives one answer.
func (c *Collector) keepLatency(ms float64) {
	c.timed++
	if len(c.latencies) < latencyCap {
		c.latencies = append(c.latencies, ms)
		return
	}
	// splitmix64: a generator of a few lines whose low bits are as good as
	// its high ones, which a modulo needs.
	c.sample += 0x9e3779b97f4a7c15
	z := c.sample
	z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9
	z = (z ^ (z >> 27)) * 0x94d049bb133111eb
	z ^= z >> 31
	if j := z % uint64(c.timed); j < latencyCap {
		c.latencies[j] = ms
	}
}

func (c *Collector) bump(into map[string]*Facet, key string, e Entry, failed, refused, probe bool) {
	if key == "" {
		return
	}
	facet, ok := into[key]
	if !ok {
		if len(into) >= facetCap {
			c.truncated = true
			return
		}
		facet = &Facet{Value: key}
		into[key] = facet
	}
	facet.Count++
	facet.Bytes += e.Size
	facet.Errors += boolInt(failed)
	facet.Refused += boolInt(refused)
	facet.Probes += boolInt(probe)
}

const (
	pathSampleKeys  = 2000
	pathSamplesEach = 128
)

// refererHost reduces a referer to the site it names, and drops the site's
// own — a link followed within the site is navigation, not a source.
func refererHost(referer, own string) string {
	if referer == "" || referer == "-" {
		return ""
	}
	parsed, err := url.Parse(referer)
	if err != nil || parsed.Host == "" {
		return ""
	}
	host := strings.ToLower(parsed.Hostname())
	if own != "" && strings.EqualFold(host, hostOnly(own)) {
		return ""
	}
	return host
}

func hostOnly(host string) string {
	if i := strings.LastIndexByte(host, ':'); i > 0 && !strings.Contains(host, "]") {
		return host[:i]
	}
	return host
}

func boolInt(v bool) int {
	if v {
		return 1
	}
	return 0
}

// AgentFamily reduces a user agent to something a column can hold. The full
// string is kept on the row; grouping by it would give a table where every
// Chrome point release is its own client.
func AgentFamily(agent string) string {
	if agent == "" {
		return ""
	}
	switch {
	case strings.Contains(agent, "Googlebot"):
		return "Googlebot"
	case strings.Contains(agent, "bingbot"):
		return "bingbot"
	case strings.Contains(agent, "Edg/"):
		return "Edge"
	case strings.Contains(agent, "Chrome/") && !strings.Contains(agent, "Chromium"):
		return "Chrome"
	case strings.Contains(agent, "Firefox/"):
		return "Firefox"
	case strings.Contains(agent, "Safari/"):
		return "Safari"
	case strings.HasPrefix(agent, "curl/"):
		return "curl"
	case strings.Contains(agent, "bot") || strings.Contains(agent, "Bot") || strings.Contains(agent, "spider"):
		return "Other bots"
	}
	if i := strings.IndexAny(agent, "/ "); i > 0 {
		return agent[:i]
	}
	return agent
}

// botMarks are what an automated client puts in its user agent, lowercased. A
// crawler says so — "bot", "spider", a "+https://…" page about itself — a
// scanner names its tool, and a script sends its HTTP library's default. A
// person's browser does none of these, which is what lets "traffic nobody
// opened" be answered without a list of every crawler ever written. The tool
// names are the ones on this project's own public hosts' logs.
var botMarks = []string{
	"bot", "crawl", "spider", "slurp", "scan", "+http", "facebookexternalhit", "whatsapp",
	"curl/", "wget", "python-", "go-http-client", "okhttp", "java/", "httpclient", "libwww",
	"axios", "node-fetch", "undici", "httpx", "aiohttp", "scrapy", "postman", "headlesschrome",
	"zgrab", "nmap", "nikto", "sqlmap", "nuclei", "censys", "l9explore", "l9tcpid",
	"feroxbuster", "libredtail",
}

// IsBot reports whether a user agent is a program rather than a person's
// browser: a crawler, a scanner, or a script. An absent agent answers false,
// because a format that records none — Apache's common log — would otherwise
// read as nothing but bots.
func IsBot(agent string) bool {
	if agent == "" {
		return false
	}
	lower := strings.ToLower(agent)
	for _, mark := range botMarks {
		if strings.Contains(lower, mark) {
			return true
		}
	}
	return false
}

func (c *Collector) Result() *Result {
	out := &Result{Summary: Summary{
		Total: c.total, Scanned: c.scanned, Classes: c.classes,
		Bytes: c.bytes, Truncated: c.truncated,
	}, Format: c.format}

	out.Entries = c.rows()

	if c.total > 0 {
		out.Summary.ErrorRate = float64(c.classes["5xx"]) / float64(c.total)
		out.Summary.ClientErrorRate = float64(c.classes["4xx"]) / float64(c.total)
	}
	if c.first != 0 {
		first := time.Unix(0, c.first).UTC().Format(time.RFC3339Nano)
		last := time.Unix(0, c.last).UTC().Format(time.RFC3339Nano)
		out.Summary.First, out.Summary.Last = &first, &last
		if minutes := time.Duration(c.last - c.first).Minutes(); minutes >= 1 {
			out.Summary.PerMinute = float64(c.total) / minutes
		} else if c.total > 0 {
			out.Summary.PerMinute = float64(c.total)
		}
	}
	if len(c.latencies) > 0 {
		sort.Float64s(c.latencies)
		out.Summary.Latency = &Latency{
			P50: percentile(c.latencies, 0.50), P75: percentile(c.latencies, 0.75),
			P90: percentile(c.latencies, 0.90), P95: percentile(c.latencies, 0.95),
			P99: percentile(c.latencies, 0.99), Max: c.max,
			// Over every timed request: the sum is, where the sample may not be.
			Mean: c.sum / float64(c.timed),
		}
	}

	out.Summary.Pages = c.pages
	out.Summary.Methods = rank(c.methods, 8)
	out.Summary.Paths = rank(c.paths, 12)
	for i := range out.Summary.Paths {
		if samples := c.pathLatencies[out.Summary.Paths[i].Value]; len(samples) > 0 {
			sorted := append([]float64(nil), samples...)
			sort.Float64s(sorted)
			p95 := percentile(sorted, 0.95)
			out.Summary.Paths[i].P95 = &p95
		}
	}
	out.Summary.Hosts = rank(c.hosts, 8)
	out.Summary.Clients = rank(c.clients, 10)
	out.Summary.Agents = rank(c.agents, 8)
	out.Summary.Referers = rank(c.referers, 10)
	out.Summary.Probes = rank(c.probes, 10)
	// Every rule that decided anything, not a top few: a route has at most
	// 32 and the page reads each one's line.
	out.Summary.EdgeRules = rank(c.edge, 40)
	out.Summary.Scanners = rankScanners(c.clients)
	out.Summary.Audience = c.audience.reading()
	out.Summary.Statuses = rankStatuses(c.statuses)
	out.Summary.Buckets, out.Summary.BucketSeconds = c.histogram()
	out.Slowest = c.slowest()
	return out
}

// rows is the newest Limit requests, newest first: a request log is read
// from the top, and the row the reader wants is almost always the most
// recent one.
func (c *Collector) rows() []Entry {
	if c.newest != nil {
		return c.newest.sorted()
	}
	entries := c.entries
	if len(entries) > c.filter.Limit {
		entries = entries[len(entries)-c.filter.Limit:]
	}
	out := make([]Entry, 0, len(entries))
	for i := len(entries) - 1; i >= 0; i-- {
		out = append(out, entries[i])
	}
	return out
}

// slowest is the tail of the distribution as rows rather than a number. A p99
// of nine seconds says something is slow; this says which route it was.
//
// Kept as a running top-N during the scan rather than sorted out of the row
// buffer at the end: the buffer holds only the newest `Limit` requests, so
// reading it would have answered "the slowest of the last 500" — and the
// slowest request of the day is almost never in the last 500.
func (c *Collector) slowest() []Entry {
	out := make([]Entry, len(c.slowRows))
	copy(out, c.slowRows)
	return out
}

const slowestKept = 5

// keepSlowest inserts into an already-ordered short list. At five entries an
// insertion is cheaper than a heap and reads as what it is.
func (c *Collector) keepSlowest(e Entry) {
	if !e.timed {
		return
	}
	at := sort.Search(len(c.slowRows), func(i int) bool {
		return c.slowRows[i].duration < e.duration
	})
	if at >= slowestKept {
		return
	}
	if len(c.slowRows) < slowestKept {
		c.slowRows = append(c.slowRows, Entry{})
	}
	copy(c.slowRows[at+1:], c.slowRows[at:])
	c.slowRows[at] = e
}

// histogram lays the per-minute counts onto a fixed column count over the
// window, widening the column rather than adding columns so a day and an hour
// draw the same instrument at different resolutions. It returns the columns'
// width in seconds beside them: the summary said 60 whatever the window, so a
// day's chart claimed each of its 24-minute points was one minute.
func (c *Collector) histogram() ([]Bucket, int) {
	if len(c.byMinute) == 0 {
		return []Bucket{}, 60
	}
	from := time.Unix(0, c.first).UTC().Truncate(time.Minute)
	to := time.Unix(0, c.last).UTC().Truncate(time.Minute)
	if !c.filter.Since.IsZero() {
		from = c.filter.Since.Truncate(time.Minute)
	}
	if !c.filter.Until.IsZero() && c.filter.Until.After(from) {
		to = c.filter.Until.Truncate(time.Minute)
	}
	if to.Before(from) {
		from, to = to, from
	}
	span := to.Sub(from)
	if span < time.Minute {
		span = time.Minute
	}
	// A whole number of minutes wide, so a column boundary is a clock instant
	// the reader can go and find in the rows below it.
	width := time.Duration(math.Ceil(span.Minutes()/buckets)) * time.Minute
	if width < time.Minute {
		width = time.Minute
	}
	// Past an hour a column is a whole number of hours that divides a day —
	// three for a week, a day for a month — and starts on such a boundary in
	// UTC, so a week's columns begin at 00:00, 03:00, 06:00 rather than every
	// 2 h 48 min from whenever the window happened to be asked. The width
	// leaves room for the part-column the boundary adds before the window.
	if width > time.Hour {
		width = dayDivisor(span / (buckets - 1))
		// The zero time is a UTC midnight, so a divisor of a day truncates to
		// the same boundaries every day.
		from = from.Truncate(width)
		span = to.Sub(from)
	}
	count := int(span/width) + 1
	// A window a whole number of columns long touches one more column than
	// it has: "the last hour" asked at 12:00:40 runs from 11:00:40, so it
	// spans 11:00 through 12:00. The column that goes is the oldest, which
	// the window only clips, whenever nothing asked for an end or the window
	// starts partway into it — the newest is the minute happening now, and
	// dropping it drew a 5xx the readings had already counted nowhere on the
	// chart or the minute strip. A window asked for whole, both ends on the
	// minute, keeps its own start.
	if count > buckets {
		if c.filter.Until.IsZero() || from.Before(c.filter.Since) {
			from = from.Add(time.Duration(count-buckets) * width)
		}
		count = buckets
	}
	out := make([]Bucket, count)
	// Samples live beside the columns for the length of this pass only: a
	// bucket travels to the browser as its p95, and shipping the raw samples
	// would be a megabyte per chart.
	samples := make([][]float64, count)
	// People are unioned rather than summed: a visitor who stays through a
	// column's several minutes is one person in it. Like the samples, the sets
	// last for this pass only.
	people := make([]map[uint32]struct{}, count)
	for i := range out {
		out[i] = Bucket{Start: from.Add(time.Duration(i) * width).Format(time.RFC3339), Counts: map[string]int{}}
	}
	for minute, bucket := range c.byMinute {
		at := time.Unix(minute*60, 0).UTC()
		offset := int(at.Sub(from) / width)
		if offset < 0 || offset >= count {
			continue
		}
		out[offset].Total += bucket.total
		out[offset].Bytes += bucket.bytes
		for class, n := range bucket.counts {
			out[offset].Counts[class] += n
		}
		samples[offset] = append(samples[offset], bucket.latencies...)
		if len(bucket.visitors) > 0 && people[offset] == nil {
			people[offset] = make(map[uint32]struct{}, len(bucket.visitors))
		}
		for id := range bucket.visitors {
			people[offset][id] = struct{}{}
		}
	}
	for i := range out {
		out[i].Visitors = len(people[i])
		if len(samples[i]) == 0 {
			continue
		}
		sort.Float64s(samples[i])
		p95 := percentile(samples[i], 0.95)
		out[i].P95 = &p95
	}
	return out, int(width / time.Second)
}

// dayDivisor is the narrowest whole number of hours dividing a day that is at
// least d wide, or whole days past one.
func dayDivisor(d time.Duration) time.Duration {
	for _, hours := range []time.Duration{1, 2, 3, 4, 6, 8, 12, 24} {
		if hours*time.Hour >= d {
			return hours * time.Hour
		}
	}
	day := 24 * time.Hour
	return (d + day - 1) / day * day
}

// Percentile is percentile's nearest-rank reading over values in any order,
// for a caller holding a sample of its own: the deployment engine's traffic
// replay compares a candidate's p95 with the record's over the same
// requests, and the two must be the one percentile the page shows.
func Percentile(values []float64, q float64) float64 {
	sorted := append([]float64(nil), values...)
	sort.Float64s(sorted)
	return percentile(sorted, q)
}

// percentile reads the nearest-rank value of an already-sorted sample. Nearest
// rank rather than interpolation because a latency percentile that reports a
// duration no request actually took is a number an operator cannot go and find
// in the rows.
func percentile(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(q*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func rank(from map[string]*Facet, limit int) []Facet {
	out := make([]Facet, 0, len(from))
	for _, facet := range from {
		out = append(out, *facet)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Value < out[j].Value
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out
}

// rankScanners names the clients that tried several doors. Three probes is
// the bar: one is a typo and two a curious person; three is a list.
func rankScanners(clients map[string]*Facet) []Facet {
	out := make([]Facet, 0)
	for _, facet := range clients {
		if facet.Probes >= 3 {
			out = append(out, *facet)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Probes != out[j].Probes {
			return out[i].Probes > out[j].Probes
		}
		return out[i].Value < out[j].Value
	})
	if len(out) > 10 {
		out = out[:10]
	}
	return out
}

func rankStatuses(from map[int]*Facet) []Facet {
	out := make([]Facet, 0, len(from))
	for _, facet := range from {
		out = append(out, *facet)
	}
	// By code rather than by count: a status column is read as a scale, and
	// sorting it by popularity puts 500 above 200 on a bad afternoon and below
	// it on a good one.
	sort.Slice(out, func(i, j int) bool { return out[i].Value < out[j].Value })
	if len(out) > 16 {
		out = out[:16]
	}
	return out
}

// ClientClass is what kind of client a request came from, in one word the
// request pages and a trace both use: "scanner" for a probe of a path no
// application serves, "bot" for a program that says it is one, "browser" for
// a person's browser and "client" for anything else that sent an agent — an
// SDK, a mobile app's HTTP stack. An absent agent is "unknown".
func ClientClass(e Entry) string {
	switch {
	case IsProbe(e):
		return "scanner"
	case IsBot(e.UserAgent):
		return "bot"
	case deviceOf(e.UserAgent) != "":
		return "browser"
	case e.UserAgent != "":
		return "client"
	}
	return "unknown"
}
