// Package publicnet defines the addresses allowed for public probes.
package publicnet

import "net/netip"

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

// IsPublic reports whether ip is eligible for an outbound public probe.
func IsPublic(ip netip.Addr) bool {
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
