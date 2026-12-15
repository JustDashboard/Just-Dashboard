package proxysvc

import (
	"bufio"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// ParseSiteSpec reads a site file back into the form.
//
// Not an nginx parser — a line reader that tracks brace depth and which
// location block it is inside, which is enough for the files this form
// produces and for the great majority of hand-written ones. What it cannot
// promise is that saving the form reproduces the file, so it reports whether
// the file carries our marker: a managed file round-trips, and for anything
// else the UI says plainly that saving will replace what is there.
func ParseSiteSpec(name, content string) (*SiteSpec, bool) {
	p := newSiteParse(name, strings.Contains(content, managedMarker))
	sc := bufio.NewScanner(strings.NewReader(content))
	sc.Buffer(make([]byte, 0, 8192), 1<<20)
	for sc.Scan() {
		p.line(sc.Text())
	}
	p.settle()
	return p.spec, p.managed
}

// siteParse is the reader's state while ParseSiteSpec walks a file, held in
// one place so that each kind of statement can be read by its own method.
type siteParse struct {
	spec    *SiteSpec
	managed bool

	seenDomains          map[string]bool
	depth                int
	location             string
	current              *SiteLocation
	rootLocationUpstream string
	// sleepUpstream is the application's address a sleeping deployment
	// route sets at server level and forwards to through a variable.
	sleepUpstream  string
	rootLocationWS bool
	sawTLSListen   bool
	// HTTP/2 spelled as a listen parameter and as the directive: a file
	// with only the first is one written for an nginx before 1.25.1.
	sawListenHTTP2, sawHTTP2Directive bool
	sawPlainRedirect                  bool
	// A redirecting name served over HTTPS on a site whose own server is
	// plain: the site is TLS, and every served name is a plain-HTTP one.
	sawTLSRedirect bool
	// The names the plain-HTTP markers carry, which the skipped server
	// answers and the site's own server does not.
	plainNames   []string
	sawAccessLog bool
	sawGzip      bool
	sawBuffering bool
	custom       []string
	inCustom     bool
	// Depth of an http-level object at the top of the file (a map, an
	// upstream, a zone). Its contents are its own syntax, not a server's:
	// a map entry or a geo range read as a directive could land in a field.
	objectDepth int
	// Inside the site's maintenance geo, whose entries are the addresses
	// let past it.
	inMaintGeo bool
	limits     *limitParse
	pools      *poolParse
	cache      *cacheParse
	realIP     *realIPParse
	headers    *headersParse
	kinds      *kindParse
	access     *accessParse
	sso        *forwardAuthParse
	// The catch-all's retry settings, which belong to the pool it forwards to.
	rootRetryOn []string
	rootTries   int
}

func newSiteParse(name string, managed bool) *siteParse {
	return &siteParse{
		spec: &SiteSpec{
			Name: name, Kind: "proxy",
			Domains: []string{}, AllowFrom: []string{}, DenyFrom: []string{}, Locations: []SiteLocation{},
		},
		managed:     managed,
		seenDomains: map[string]bool{},
		plainNames:  []string{},
		limits:      newLimitParse(),
		pools:       newPoolParse(),
		cache:       &cacheParse{},
		realIP:      &realIPParse{},
		headers:     &headersParse{},
		kinds:       &kindParse{},
		access:      &accessParse{},
		sso:         &forwardAuthParse{},
	}
}

func (p *siteParse) maintenance() *SiteMaintenance {
	if p.spec.Maintenance == nil {
		p.spec.Maintenance = &SiteMaintenance{BypassFrom: []string{}}
	}
	return p.spec.Maintenance
}

// line handles one line of the file: the markers the renderer writes as
// comments, then each statement on it.
func (p *siteParse) line(line string) {
	spec := p.spec
	raw := strings.TrimSpace(line)
	// Everything after the custom marker belongs to the operator, so it is
	// collected verbatim rather than parsed. Without this the "extra
	// configuration" box was written to the file and silently dropped the
	// next time anybody opened the form and saved — the form's own escape
	// hatch was the one field an edit destroyed.
	if p.inCustom {
		p.custom = append(p.custom, strings.TrimPrefix(line, "    "))
		return
	}
	if raw == customMarker {
		p.inCustom = true
		return
	}
	if m := canonicalMarkerRe.FindStringSubmatch(raw); m != nil && p.depth == 0 {
		spec.Canonical = m[1]
		p.kinds.skipServer = true
		return
	}
	if m := hostRedirectMarkerRe.FindStringSubmatch(raw); m != nil && p.depth == 0 {
		code, _ := strconv.Atoi(m[1])
		spec.HostRedirects = append(spec.HostRedirects, HostRedirect{From: m[2], To: m[3], Code: code, Plain: m[4] == " over plain HTTP"})
		p.sawTLSRedirect = p.sawTLSRedirect || m[4] == " over HTTPS"
		p.kinds.skipServer = true
		return
	}
	if m := plainMarkerRe.FindStringSubmatch(raw); m != nil && p.depth == 0 {
		if !p.seenDomains[m[1]] {
			p.seenDomains[m[1]] = true
			p.plainNames = append(p.plainNames, m[1])
		}
		p.kinds.skipServer = true
		return
	}
	if p.sso.comment(raw) {
		return
	}
	if strings.HasPrefix(raw, stripMarker) {
		if p.current != nil {
			p.current.StripPrefix = true
		}
		return
	}
	// A comment after a statement is not part of it: certbot ends every
	// line it adds with "# managed by Certbot", and read as part of the
	// value that made the certificate path "…/fullchain.pem; # managed
	// by Certbot", which the form then refused to save.
	raw = strings.TrimSpace(stripComment(raw))
	if raw == "" {
		return
	}
	// A line may carry several statements — `location / { proxy_pass
	// http://x; }` is common in hand-written files — so each piece is read
	// in turn, where the line reader used to swallow everything after the
	// opening brace.
	for _, piece := range splitInline(raw) {
		p.read(piece)
	}
}

// read handles one statement.
func (p *siteParse) read(raw string) {
	if p.kinds.skipServer {
		p.readSkipped(raw)
		return
	}
	if p.objectDepth > 0 {
		p.readObject(raw)
		return
	}
	if p.depth == 0 && p.openObject(raw) {
		return
	}
	if m := maintSwitchRe.FindStringSubmatch(raw); m != nil {
		p.maintenance().Switch = true
		p.spec.PagesDir = m[1]
		p.depth++
		return
	}
	if maintIfRe.MatchString(raw) {
		p.maintenance().On = true
		p.depth++
		return
	}
	if p.realIP.ifOpen(raw) || p.access.ifOpen(raw) {
		p.depth++
		return
	}
	if m := locationOpenRe.FindStringSubmatch(raw); m != nil {
		p.openLocation(m[1], m[2])
		return
	}
	if strings.HasSuffix(raw, "{") {
		p.depth++
		return
	}
	if raw == "}" {
		p.depth--
		p.location, p.current = "", nil
		return
	}
	p.readDirective(cutDirective(raw))
}

// readSkipped reads a statement of a server the site does not own.
func (p *siteParse) readSkipped(raw string) {
	spec := p.spec
	if strings.HasSuffix(raw, "{") {
		p.depth++
	} else if raw == "}" {
		p.depth--
		p.kinds.skipServer = p.depth > 0
	} else {
		// A certificate only a skipped server names is still the
		// site's, and so is its HTTP/2: a redirecting name served
		// over HTTPS on a site whose own server is plain has nowhere
		// else to name them. The first named wins, as the site's own
		// server names the same ones.
		switch directive, value := cutDirective(raw); {
		case directive == "ssl_certificate" && spec.CertPath == "":
			spec.CertPath = value
		case directive == "ssl_certificate_key" && spec.KeyPath == "":
			spec.KeyPath = value
		case directive == "http2" && value == "on":
			spec.HTTP2 = true
		}
	}
}

// readObject reads a statement inside an http-level object.
func (p *siteParse) readObject(raw string) {
	if strings.HasSuffix(raw, "{") {
		p.objectDepth++
	} else if raw == "}" {
		p.objectDepth--
		p.inMaintGeo = p.inMaintGeo && p.objectDepth > 0
		if p.objectDepth == 0 {
			p.limits.closed()
			p.pools.closed()
			p.cache.closed()
			p.headers.closed()
			p.access.closed()
		}
	} else if p.inMaintGeo {
		if fields := strings.Fields(strings.TrimSuffix(raw, ";")); len(fields) == 2 && fields[0] != "default" {
			p.maintenance().BypassFrom = append(p.maintenance().BypassFrom, fields[0])
		}
	} else if p.objectDepth == 1 {
		p.limits.entry(raw)
		p.pools.entry(raw)
		p.cache.entry(raw)
		p.headers.entry(raw)
		p.access.entry(raw)
	}
}

// openObject reads an http-level statement at the top of the file, and says
// whether it was one.
func (p *siteParse) openObject(raw string) bool {
	name, value := cutDirective(raw)
	if !httpObjects[name] {
		return false
	}
	p.limits.object(name, value)
	p.pools.object(name, value)
	p.cache.object(name, value)
	p.headers.object(name, value)
	p.access.object(name, value)
	if strings.HasSuffix(raw, "{") {
		p.objectDepth = 1
		if name == "geo" && maintGeoRe.MatchString(value) {
			p.inMaintGeo = true
			p.maintenance()
		}
	}
	return true
}

// openLocation reads a location's opening line.
func (p *siteParse) openLocation(match, location string) {
	spec := p.spec
	p.depth++
	p.location = location
	// The exploit blocks are this renderer's, not the operator's, and
	// the switch that produced them is a field of its own. Reading
	// them back as locations would drop them; reading them back as
	// the flag is what makes the switch survive an edit.
	if location == exploitDotLocation {
		spec.BlockExploits = true
	}
	// security.txt and robots.txt are the site's own files.
	if page, ok := wellKnownFile(location); ok && match == "=" {
		spec.SecurityTxt = spec.SecurityTxt || page == "security"
		spec.RobotsTxt = spec.RobotsTxt || page == "robots"
		p.current = nil
		return
	}
	// The check's location is the renderer's too, and so is the one
	// a switched maintenance answers from.
	if (location == forwardAuthURI || location == maintenanceAnswerURI || location == wakeURI) && match == "=" {
		p.current = nil
		return
	}
	// A sleeping route's wake is the renderer's as well.
	if strings.HasPrefix(location, "@jd_") {
		p.current = nil
		return
	}
	// A page's location is the renderer's, and says the page is on.
	if page, ok := pageFromURI(location); ok {
		if page == "maintenance" {
			p.maintenance()
		} else if code, err := strconv.Atoi(page); err == nil {
			spec.ErrorPages = append(spec.ErrorPages, code)
		}
		p.current = nil
		return
	}
	// The ACME challenge location belongs to the redirect block this
	// renderer writes for a forced-HTTPS site. Reading it back as one
	// of the operator's own locations makes a round trip emit it
	// twice — once in the redirect server and once inside the TLS
	// one, where it does nothing.
	// The catch-all is the site's own upstream, and the exploit
	// blocks are read back as their switch above.
	loc := SiteLocation{Path: location, Match: match}
	if (location != "/" || match != "") && location != acmeChallengePath &&
		location != exploitDotLocation && location != exploitExtLocation &&
		location != phpLocation && location != htLocation &&
		validLocationPath(loc) {
		spec.Locations = append(spec.Locations, loc)
		p.current = &spec.Locations[len(spec.Locations)-1]
	} else {
		p.current = nil
	}
}

// readDirective reads one directive inside a server: first the ones a part
// of the form reads for itself, then the site's own.
func (p *siteParse) readDirective(directive, value string) {
	if p.readOwnedDirective(directive, value) {
		return
	}
	if p.readServerDirective(directive, value) {
		return
	}
	p.readProxyDirective(directive, value)
}

// readOwnedDirective hands a directive to the renderer's own locations and
// to the parts of the form that read their own, and says whether one did.
func (p *siteParse) readOwnedDirective(directive, value string) bool {
	spec, location, current := p.spec, p.location, p.current
	if strings.HasPrefix(location, "@jd_") {
		return true
	}
	if directive == "set" && location == "" && p.depth == 1 {
		if fields := strings.Fields(value); len(fields) == 2 && sleepVarRe.MatchString(fields[0]) {
			p.sleepUpstream = fields[1]
		}
	}
	if p.limits.directive(directive, value, location, current, len(spec.Locations)-1) {
		return true
	}
	if _, ok := wellKnownFile(location); ok && current == nil {
		if directive == "alias" {
			spec.PagesDir = filepath.Dir(value)
		}
		return true
	}
	if _, ok := pageFromURI(location); ok {
		switch {
		case directive == "alias":
			spec.PagesDir = filepath.Dir(value)
		case directive == "add_header" && strings.HasPrefix(value, "Retry-After ") && location == pageURI("maintenance"):
			p.maintenance().RetryAfter = parseSeconds(strings.Fields(value)[1])
		}
		return true
	}
	serverLevel := location == "" && current == nil
	switch {
	case p.sso.directive(spec, directive, value, location, current),
		p.cache.directive(directive, value, location),
		p.access.directive(spec, directive, value, serverLevel),
		p.realIP.directive(spec, directive, value, serverLevel),
		p.headers.directive(directive, value, serverLevel, location == "/" && current == nil),
		current == nil && p.kinds.directive(directive, value, location):
		return true
	}
	return false
}

// readServerDirective reads the site's names, TLS, logs and access, and
// says whether the directive was one of them.
func (p *siteParse) readServerDirective(directive, value string) bool {
	spec, location, current := p.spec, p.location, p.current
	switch directive {
	case "proxy_intercept_errors":
		spec.InterceptErrors = value == "on"
	case "server_name":
		for _, d := range strings.Fields(value) {
			if d == "_" || p.seenDomains[d] {
				return true
			}
			p.seenDomains[d] = true
			spec.Domains = append(spec.Domains, d)
		}
	case "listen":
		if listenIsTLS(value) {
			spec.TLS = true
			p.sawTLSListen = true
		}
		// The pre-1.25 spelling. A file written when `listen 443 ssl http2`
		// was the only form read back as HTTP/2 off, and saving it then
		// turned HTTP/2 off for real.
		if hasField(value, "http2") {
			spec.HTTP2 = true
			p.sawListenHTTP2 = true
		}
	case "http2":
		spec.HTTP2 = value == "on"
		p.sawHTTP2Directive = true
	case "ssl_protocols":
		if value == "TLSv1.3" {
			spec.TLSProfile = tlsProfileModern
		}
	case "ssl_certificate":
		spec.CertPath = value
	case "ssl_certificate_key":
		spec.KeyPath = value
	case "client_max_body_size":
		if current != nil {
			current.BodyLimit = value
		} else {
			spec.ClientMaxBody = value
		}
	case "gzip":
		p.sawGzip = true
		spec.Gzip = value == "on"
	case "access_log":
		p.readAccessLog(value)
	case "error_log":
		if location == "" && spec.ErrorLogPath == "" {
			spec.ErrorLogPath = directiveLogFile(value)
		}
	case "auth_basic":
		// A path's own prompt says the site's realm; only the server's
		// is the site's.
		// The challenge path's "off" is the renderer's, not a realm.
		if current == nil && location != acmeChallengePath {
			spec.BasicAuthRealm = strings.Trim(value, `"`)
		}
	case "auth_basic_user_file":
		if current != nil {
			current.BasicAuthFile = value
		} else {
			spec.BasicAuthFile = value
		}
	case "allow", "deny":
		p.readAccessList(directive, value)
	case "add_header":
		if strings.HasPrefix(value, "Strict-Transport-Security") {
			readHSTS(spec, value)
		}
		if strings.HasPrefix(value, "X-Content-Type-Options") {
			spec.SecurityHeaders = true
		}
	case "return":
		p.readReturn(value)
	default:
		return false
	}
	return true
}

// readAccessLog reads a server's access_log.
func (p *siteParse) readAccessLog(value string) {
	spec := p.spec
	// A server's own directive, not a location's: `access_log off`
	// under /favicon.ico is the common case, and it silences one path
	// rather than the site — read as the site's, the form said a site
	// logging to nginx's shared file kept no log at all. The first
	// that names a file wins, since a plain-HTTP server that only
	// redirects often logs nothing while the one beside it logs
	// everything.
	if p.location != "" {
		return
	}
	p.sawAccessLog = true
	spec.AccessLog = value != "off"
	spec.LogFormat = ""
	if spec.AccessLog {
		spec.LogFormat = accessLogFormat(value)
	}
	if spec.AccessLogPath == "" {
		spec.AccessLogPath = directiveLogFile(value)
	}
}

// readAccessList reads an allow or deny line.
func (p *siteParse) readAccessList(directive, value string) {
	spec, location, current := p.spec, p.location, p.current
	if directive == "allow" {
		// A list inside a location restricts that one path, and
		// hoisting it into the form's site-wide list would apply it to
		// the whole site on the next save — a widening or a narrowing
		// nobody asked for. So it stays the path's own.
		if current != nil {
			current.AllowFrom = append(current.AllowFrom, value)
		} else if location == "" {
			spec.AllowFrom = append(spec.AllowFrom, value)
		}
		return
	}
	if current != nil {
		// The fence the renderer writes after an allow list.
		if value != "all" || len(current.AllowFrom) == 0 {
			current.DenyFrom = append(current.DenyFrom, value)
		}
	} else if location == "" {
		spec.DenyFrom = append(spec.DenyFrom, value)
	}
}

// readReturn reads a return line: a redirect site's target, or the
// plain-HTTP server's redirect to HTTPS.
func (p *siteParse) readReturn(value string) {
	spec := p.spec
	fields := strings.Fields(value)
	if len(fields) < 2 {
		return
	}
	target := fields[1]
	if strings.Contains(target, "$host$request_uri") {
		p.sawPlainRedirect = true
	} else if strings.HasPrefix(target, "http") {
		spec.Kind = "redirect"
		spec.RedirectTo = strings.TrimSuffix(target, "$request_uri")
		spec.RedirectDropPath = spec.RedirectTo == target
		// 301 and 302 stay Permanent's, as every file written
		// before the other two could be chosen reads back.
		code, _ := strconv.Atoi(fields[0])
		spec.Permanent = code == 301 || code == 308
		if code == 307 || code == 308 {
			spec.RedirectCode = code
		}
	}
}

// readProxyDirective reads what a site or a path forwards and serves.
func (p *siteParse) readProxyDirective(directive, value string) {
	spec, location, current := p.spec, p.location, p.current
	switch directive {
	case "root":
		if location == acmeChallengePath && value == deploymentACMEWebroot {
			spec.ManagedACME = true
		} else if location == "" || location == "/" {
			spec.Root = value
		} else if current != nil {
			// nginx appends the whole path to a root, so this one is
			// kept as a root: saving it as a folder served at the path
			// would move every file the location answers with.
			current.Root, current.RootMode = value, "root"
		}
	case "alias":
		if current != nil {
			current.Root, current.RootMode = strings.TrimSuffix(value, "/"), ""
		}
	case "proxy_pass":
		upstream := strings.TrimPrefix(value, "http://unix:")
		if upstream != value {
			upstream = "unix:" + upstream
		}
		if current != nil {
			current.Upstream = upstream
		} else if location == "/" || location == "" {
			p.rootLocationUpstream = upstream
		}
	case "proxy_next_upstream":
		if current == nil && location == "/" {
			p.rootRetryOn = strings.Fields(value)
		}
	case "proxy_next_upstream_tries":
		if current == nil && location == "/" {
			p.rootTries, _ = strconv.Atoi(value)
		}
	case "proxy_set_header":
		p.readProxyHeader(value)
	case "try_files":
		fields := strings.Fields(value)
		if location == "/" {
			spec.SPA = len(fields) > 0 && fields[len(fields)-1] == "/index.html"
		} else if current != nil {
			current.SPA = len(fields) > 0 && strings.HasSuffix(fields[len(fields)-1], "/index.html")
		}
	case "proxy_read_timeout":
		if current != nil {
			current.Timeout = parseSeconds(value)
		} else {
			spec.ProxyTimeout = parseSeconds(value)
		}
	case "proxy_buffering":
		if current != nil {
			current.Buffering = value
		} else {
			p.sawBuffering = true
			spec.Buffering = value == "on"
		}
	case "proxy_request_buffering":
		if current != nil {
			current.RequestBuffering = value
		} else {
			spec.StreamUploads = value == "off"
		}
	default:
		p.readUpstreamTLS(directive, value)
	}
}

// readProxyHeader reads a proxy_set_header line.
func (p *siteParse) readProxyHeader(value string) {
	spec, current := p.spec, p.current
	if traceHeaderLine(value) {
		spec.Trace = true
	}
	if host, ok := strings.CutPrefix(value, "Host "); ok && current == nil {
		switch host = strings.TrimSpace(host); host {
		case "$host":
			spec.HostHeader, spec.HostHeaderValue = "", ""
		case "$proxy_host":
			spec.HostHeader, spec.HostHeaderValue = "upstream", ""
		default:
			spec.HostHeader, spec.HostHeaderValue = "custom", host
		}
	}
	if strings.HasPrefix(value, "Upgrade") {
		if current != nil {
			current.WebSockets = true
		} else {
			p.rootLocationWS = true
		}
	}
}

// readUpstreamTLS reads how the site speaks TLS to its upstream.
func (p *siteParse) readUpstreamTLS(directive, value string) {
	spec, current := p.spec, p.current
	switch directive {
	case "proxy_ssl_server_name":
		spec.UpstreamSNI = spec.UpstreamSNI || (current == nil && value == "on")
	case "proxy_ssl_verify":
		spec.UpstreamVerify = spec.UpstreamVerify || (current == nil && value == "on")
	case "proxy_ssl_name":
		if current == nil {
			spec.UpstreamTLSName = value
		}
	case "proxy_ssl_trusted_certificate":
		if current == nil && value != systemCABundle {
			spec.UpstreamCA = value
		}
	}
}

// settle turns what the reader saw into the form's fields once the whole
// file is read.
func (p *siteParse) settle() {
	spec, managed := p.spec, p.managed
	if p.sleepUpstream != "" && sleepVarRe.MatchString(strings.TrimPrefix(p.rootLocationUpstream, "http://")) {
		p.rootLocationUpstream = "http://" + p.sleepUpstream
	}
	spec.Upstream = p.rootLocationUpstream
	p.pools.settle(spec, p.rootRetryOn, p.rootTries)
	spec.WebSockets = p.rootLocationWS
	// A hand-written file with no access_log line is logging to nginx's
	// default, not to nowhere. Reading it back as "off" meant the first save
	// from the form silently wrote `access_log off;` into a site that had been
	// logging all along. Managed files always carry the directive, so this
	// only ever decides for the ones the form did not write.
	if !managed && !p.sawAccessLog {
		spec.AccessLog = true
		spec.LogFormat = "combined"
	}
	// The same for compression: a hand-written site without a gzip line
	// inherits the http block's, which is on in Debian's nginx.conf. A
	// managed file always says, so one without the line predates `gzip off;`
	// and was written with the switch off.
	if !managed && !p.sawGzip {
		spec.Gzip = true
	}
	// And for buffering, which nginx does unless told not to. Every managed
	// file says, one way or the other.
	if !managed && !p.sawBuffering {
		spec.Buffering = true
	}
	if spec.Kind != "redirect" {
		if spec.Upstream == "" && spec.Pool == nil && spec.Root != "" {
			spec.Kind = "static"
		}
	}
	p.kinds.settle(spec)
	// The fallback is a static site's; a proxy's location / answers from
	// its upstream whatever try_files a hand-written file put beside it.
	spec.SPA = spec.SPA && spec.Kind == "static"
	spec.ForceHTTPS = p.sawTLSListen && p.sawPlainRedirect
	spec.listenHTTP2 = spec.HTTP2 && p.sawListenHTTP2 && !p.sawHTTP2Directive
	// The plain-HTTP names are the site's domains too, after the ones its
	// own server answers; on a site whose own server is plain and whose
	// redirecting names are HTTPS, every served name is a plain one.
	if p.sawTLSRedirect && !p.sawTLSListen {
		spec.TLS = true
		spec.PlainDomains = append([]string(nil), spec.Domains...)
	}
	if len(p.plainNames) > 0 {
		spec.Domains = append(spec.Domains, p.plainNames...)
		spec.PlainDomains = append(spec.PlainDomains, p.plainNames...)
	}
	// A file with a plain-HTTP redirect block and nothing else is a redirect
	// site; one that also serves something is a TLS site forcing HTTPS.
	if spec.Kind == "proxy" && spec.Upstream == "" && spec.Pool == nil && spec.Root == "" && p.sawPlainRedirect {
		spec.Kind = "redirect"
		spec.RedirectTo = "https://" + firstOr(spec.Domains, "")
		spec.Permanent = true
	}
	p.limits.settle(spec)
	p.cache.settle(spec)
	p.realIP.settle(spec)
	p.headers.settle(spec)
	p.access.settle(spec)
	p.sso.settle(spec)
	// A switched check is written whichever way the file has it, so the
	// file, not the check, says whether maintenance is on.
	if spec.Maintenance != nil && spec.Maintenance.Switch {
		spec.Maintenance.On = false
	}
	p.settleLocations()
	p.settleCustom()
}

// settleLocations drops the extra locations that ended up with neither an
// upstream nor a root: they are something this form cannot express, and
// dropping them is better than offering to save a location that proxies
// nowhere.
func (p *siteParse) settleLocations() {
	spec := p.spec
	kept := spec.Locations[:0]
	for _, loc := range spec.Locations {
		// An alias under a regex serves the regex's captures, which the
		// form cannot express either.
		if (loc.Upstream != "" || loc.Root != "") && !(loc.servesFolder() && !loc.isPrefix() && loc.RootMode == "") {
			kept = append(kept, settleLocation(loc, spec))
		}
	}
	spec.Locations = kept
}

// settleCustom keeps the custom block: everything between the marker and
// the server's closing brace, which the renderer always writes last.
func (p *siteParse) settleCustom() {
	custom := p.custom
	for len(custom) > 0 && strings.TrimSpace(custom[len(custom)-1]) == "" {
		custom = custom[:len(custom)-1]
	}
	if len(custom) > 0 && strings.TrimSpace(custom[len(custom)-1]) == "}" {
		custom = custom[:len(custom)-1]
	}
	p.spec.Custom = strings.TrimRight(strings.Join(custom, "\n"), "\n")
}

// settleLocation reads a path's settings back as the form holds them: what
// the renderer wrote only because the site says so is the site's, not the
// path's, and a stripped upstream loses the slash stripping gives it.
func settleLocation(loc SiteLocation, spec *SiteSpec) SiteLocation {
	if loc.Timeout == spec.ProxyTimeout {
		loc.Timeout = 0
	}
	if loc.Buffering == onOff(spec.Buffering) {
		loc.Buffering = ""
	}
	if loc.RequestBuffering == onOff(!spec.StreamUploads) {
		loc.RequestBuffering = ""
	}
	if address, uri := splitUpstream(loc.Upstream); loc.StripPrefix && uri == "/" {
		loc.Upstream = address
	}
	// What only a forwarding path uses, read from a hand-written folder,
	// is nothing nginx did with it there.
	if loc.servesFolder() {
		loc.StripPrefix, loc.BodyLimit, loc.Timeout = false, "", 0
		loc.Buffering, loc.RequestBuffering = "", ""
	} else {
		loc.SPA = false
	}
	loc.SPA = loc.SPA && loc.isPrefix()
	return loc
}

// validLocationPath says whether a location read from a file is one the form
// can hold.
func validLocationPath(loc SiteLocation) bool {
	switch loc.Match {
	case "", "=", "^~":
		return locationPathRe.MatchString(loc.Path)
	case "~", "~*":
		return locationRegexRe.MatchString(loc.Path)
	}
	return false
}

const acmeChallengePath = "/.well-known/acme-challenge/"

// customMarker introduces the operator's own directives, and exploitDotLocation
// is the first location renderExploitBlocks writes. Both are read back by the
// parser, so they are constants shared with the renderer rather than strings
// repeated in two files that can drift apart.
const (
	customMarker       = "# Added by hand from the site form."
	exploitDotLocation = `/\.(?!well-known)`
	exploitExtLocation = `\.(sql|bak|old|orig|save|swp|env)$`
)

// httpObjects are the http-level statements a site file may carry above its
// servers, which the renderer writes for the site and the parser steps over.
var httpObjects = map[string]bool{
	"map": true, "geo": true, "upstream": true, "log_format": true,
	"limit_req_zone": true, "limit_conn_zone": true, "proxy_cache_path": true,
}

// accessLogFormat reads which format an access_log line writes in. One of
// this renderer's timed formats is "timed" whichever site's name it carries,
// so a file copied under a new name keeps its format; nginx's default and
// any format the form does not write are "combined", the one the form can
// offer in its place.
func accessLogFormat(value string) string {
	fields := strings.Fields(value)
	if len(fields) >= 2 && strings.HasPrefix(fields[1], "jd_") && strings.HasSuffix(fields[1], "_timed") {
		return "timed"
	}
	return "combined"
}

var (
	maintGeoRe = regexp.MustCompile(`^\$jd_\w+_maint_ip\s*\{$`)
	maintIfRe  = regexp.MustCompile(`^if\s*\(\$jd_\w+_maint\)\s*\{$`)
	pageURIRe  = regexp.MustCompile(`^/__jd/(maintenance|waking|\d{3})\.html$`)
	// sleepVarRe is the variable a sleeping deployment route forwards
	// through (deployment_sleep.go).
	sleepVarRe = regexp.MustCompile(`^\$jd_\w+_up$`)
)

// maintSwitchRe is the test for the file a switched maintenance follows, in
// the folder the site's pages are served from.
var maintSwitchRe = regexp.MustCompile(`^if\s*\(-f\s+(/\S+)/maintenance\.on\)\s*\{$`)

// pageFromURI is the page a location serves, when it is one of the site's.
func pageFromURI(location string) (string, bool) {
	m := pageURIRe.FindStringSubmatch(location)
	if m == nil {
		return "", false
	}
	return m[1], true
}

var locationOpenRe = regexp.MustCompile(`^location\s+(?:([~^=*]+)\s+)?(\S+)\s*\{`)

// listenIsTLS reads a listen directive's value the way nginx does: the first
// field is the address, and `ssl` is a parameter after it. `listen 4430` and
// `listen 127.0.0.1:8443` used to count as TLS because the check was a string
// prefix and a substring, which turned a plain-HTTP site on an odd port into
// one the form insisted needed a certificate.
func listenIsTLS(value string) bool {
	fields := strings.Fields(value)
	if len(fields) == 0 {
		return false
	}
	if hasField(value, "ssl") {
		return true
	}
	address := fields[0]
	if i := strings.LastIndex(address, ":"); i >= 0 {
		address = address[i+1:]
	}
	return address == "443"
}

func hasField(value, want string) bool {
	for _, field := range strings.Fields(value) {
		if field == want {
			return true
		}
	}
	return false
}

// splitInline breaks a line holding several statements into one statement
// per element: `location / { proxy_pass http://x; }` becomes the opener,
// the directive and the closing brace, and `gzip on; gzip_vary on;` its two
// directives — read whole, the second made the value "on; gzip_vary on",
// which is not "on", and a save wrote `gzip off;`. Quotes are respected,
// since a Content-Security-Policy value carries semicolons of its own, and
// so is a ${variable}, whose braces open no block.
func splitInline(raw string) []string {
	var out []string
	var cur strings.Builder
	flush := func() {
		if s := strings.TrimSpace(cur.String()); s != "" {
			out = append(out, s)
		}
		cur.Reset()
	}
	var quote byte
	variable := false
	for j := 0; j < len(raw); j++ {
		c := raw[j]
		switch {
		case quote != 0:
			cur.WriteByte(c)
			if c == quote {
				quote = 0
			}
		case c == '"' || c == '\'':
			quote = c
			cur.WriteByte(c)
		case c == '{' && j > 0 && raw[j-1] == '$':
			variable = true
			cur.WriteByte(c)
		case c == '}' && variable:
			variable = false
			cur.WriteByte(c)
		case c == ';' || c == '{':
			cur.WriteByte(c)
			flush()
		case c == '}':
			flush()
			out = append(out, "}")
		default:
			cur.WriteByte(c)
		}
	}
	flush()
	if len(out) == 0 {
		return []string{raw}
	}
	return out
}

// stripComment cuts a line at the "#" that starts a comment: outside quotes,
// and where a word could start, which is where nginx reads one — a "#"
// inside a word is part of it.
func stripComment(raw string) string {
	var quote byte
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		switch {
		case quote != 0:
			if c == '\\' {
				i++
			} else if c == quote {
				quote = 0
			}
		case c == '"' || c == '\'':
			quote = c
		case c == '#' && (i == 0 || strings.ContainsRune(" \t;{}", rune(raw[i-1]))):
			return raw[:i]
		}
	}
	return raw
}

func cutDirective(line string) (string, string) {
	line = strings.TrimSuffix(strings.TrimSpace(line), ";")
	name, value, ok := strings.Cut(line, " ")
	if !ok {
		return name, ""
	}
	return name, strings.TrimSpace(value)
}

// directiveLogFile is the file an access_log or error_log directive's value
// writes to: its first token, read by logFile.
func directiveLogFile(value string) string {
	fields := strings.Fields(value)
	if len(fields) == 0 {
		return ""
	}
	return logFile(strings.Trim(fields[0], `"'`))
}

func parseSeconds(value string) int {
	value = strings.TrimSuffix(strings.TrimSpace(value), "s")
	n, err := strconv.Atoi(value)
	if err != nil {
		return 0
	}
	return n
}

func firstOr(list []string, fallback string) string {
	if len(list) == 0 {
		return fallback
	}
	return list[0]
}
