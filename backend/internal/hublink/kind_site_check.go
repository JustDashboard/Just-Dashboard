package hublink

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// KindSiteCheck is a single observation from this server's network (protocol
// 7.11). It has no job and spends no destructive budget.
const KindSiteCheck = "site.check"

// SiteCheckHost supplies just the network operations. The kind owns the
// address rule, so a host is only ever asked to dial a numeric address.
type SiteCheckHost interface {
	LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error)
	DialContext(ctx context.Context, network, address string) (net.Conn, error)
}

func siteCheckKinds(h SiteCheckHost, version string) []Kind {
	if h == nil {
		return nil
	}
	return []Kind{{Kind: accountlink.Kind{
		Name: KindSiteCheck, Scope: accountlink.ScopeOperate, Capability: KindSiteCheck,
		Parse:  parseSiteCheck,
		Target: func(v any) string { return v.(siteCheck).url.Host },
		Run: func(ctx context.Context, _ accountlink.CommandContext, v any) (accountlink.Answer, error) {
			return v.(siteCheck).run(ctx, h, "just-dashboard/"+version+" site-check")
		},
	}}}
}

type siteCheck struct {
	url       *url.URL
	expect    string
	word      string
	timeout   time.Duration
	certValid bool
}

var (
	siteExpect       = regexp.MustCompile(`^[1-5](xx|[0-9]{2})$`)
	numericSiteLabel = regexp.MustCompile(`^([0-9]+|0[xX][0-9a-fA-F]*)$`)
)

func parseSiteCheck(args map[string]any) (any, error) {
	if err := exactKeys(args, "url", "expect", "word", "timeout", "certValid"); err != nil {
		return nil, err
	}
	raw, _ := args["url"].(string)
	u, err := ParsePublicSiteURL(raw)
	if err != nil {
		return nil, err
	}
	expect, _ := args["expect"].(string)
	if !siteExpect.MatchString(expect) {
		return nil, errors.New("expect must be a status from 100 to 599 or a class from 1xx to 5xx")
	}
	word, ok := args["word"].(string)
	if !ok || !textRule(word, 0, 128) {
		return nil, errors.New("word must be text of at most 128 characters")
	}
	seconds, err := intArg(args, "timeout", 1, 30)
	if err != nil {
		return nil, err
	}
	certValid, ok := args["certValid"].(bool)
	if !ok {
		return nil, errors.New("certValid must be a boolean")
	}
	return siteCheck{url: u, expect: expect, word: word, timeout: time.Duration(seconds) * time.Second, certValid: certValid}, nil
}

// ParsePublicSiteURL checks the URL itself without resolving it. Callers
// must also use DialPublicSite so every DNS answer is checked at dial time.
func ParsePublicSiteURL(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || strings.Contains(raw, "#") || siteURLFailure(u, raw) != "" {
		return nil, errors.New("url must name a public HTTP or HTTPS address without credentials or a fragment")
	}
	return u, nil
}

// The initial URL is refused at step 12. For a redirect the hub distinguishes
// a non-public destination (no verdict) from a malformed redirect (down).
func siteURLFailure(u *url.URL, raw string) string {
	// Match Hub's verdict even when the same destination also fails
	// another URL rule. A blocked hop cannot vote a site down.
	host := u.Hostname()
	ip, ipErr := netip.ParseAddr(host)
	name := strings.TrimSuffix(host, ".")
	// Hub lowercases the name. Full Unicode case folding would also
	// treat the invalid DNS label with a long s as localhost.
	lower := strings.ToLower(name)
	if (ipErr == nil && !publicSiteAddress(ip)) || lower == "localhost" || strings.HasSuffix(lower, ".localhost") {
		return "blocked"
	}
	if len(raw) > 2048 || !textRule(raw, 1, 2048) || strings.Contains(raw, " ") ||
		(u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Host == "" || u.Opaque != "" {
		return "redirects"
	}
	if port := u.Port(); port != "" {
		if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
			return "redirects"
		}
	}
	if ipErr == nil {
		if ip.Is6() != strings.HasPrefix(u.Host, "[") {
			return "redirects"
		}
		return ""
	}
	if len(name) > 253 || strings.HasPrefix(u.Host, "[") {
		return "redirects"
	}
	for label := range strings.SplitSeq(name, ".") {
		if !dnsLabelRule.MatchString(label) {
			return "redirects"
		}
	}
	// Resolvers may treat short, octal or hexadecimal numbers as IPv4.
	if numericSiteLabel.MatchString(name[strings.LastIndexByte(name, '.')+1:]) {
		return "redirects"
	}
	return ""
}

func siteStatusMatches(expect string, status int) bool {
	if status < 100 || status > 599 {
		return false
	}
	code := strconv.Itoa(status)
	return expect == code || expect == code[:1]+"xx"
}

// Protocol 7.11 excludes all IPv6 outside 2000::/3, including translation
// prefixes. Inside that block and on IPv4, IsGlobalUnicast alone would still
// admit special-use ranges, including the tailnet, documentation and 6to4.
var siteIPv6 = netip.MustParsePrefix("2000::/3")
var siteExcluded = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("10.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("127.0.0.0/8"),
	netip.MustParsePrefix("169.254.0.0/16"),
	netip.MustParsePrefix("172.16.0.0/12"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("192.88.99.0/24"),
	netip.MustParsePrefix("192.168.0.0/16"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("224.0.0.0/4"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/23"),
	netip.MustParsePrefix("2001:db8::/32"),
	netip.MustParsePrefix("2002::/16"),
}

func publicSiteAddress(ip netip.Addr) bool {
	if ip.Zone() != "" {
		return false
	}
	ip = ip.Unmap()
	if !ip.IsGlobalUnicast() || (ip.Is6() && !siteIPv6.Contains(ip)) {
		return false
	}
	for _, p := range siteExcluded {
		if p.Contains(ip) {
			return false
		}
	}
	return true
}
