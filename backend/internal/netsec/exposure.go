package netsec

import (
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// Exposure describes how the dashboard itself can be reached.
//
// This is the one security property the product actually rests on: the panel
// is root-equivalent, so who can open it matters more than anything inside it.
// The setting lives in an env file nobody re-reads after install day, which is
// exactly why it belongs on screen instead — a machine that quietly became
// reachable from the internet should say so, not wait to be discovered.
type Exposure struct {
	// Grade is the headline: tailscale, tunnel, private, public or open.
	Grade string `json:"grade"`
	// Summary is one sentence a person can act on.
	Summary string `json:"summary"`
	// Allowlist is the configured set of addresses, verbatim.
	Allowlist []string `json:"allowlist"`
	// Interfaces names the private network devices found on the host, so the
	// UI can say "you already have Tailscale" without guessing.
	Interfaces []string `json:"interfaces"`
	// TailscaleIP is this machine's tailnet address, when it has one.
	TailscaleIP string `json:"tailscaleIp,omitempty"`
	// Client is the address the request arrived from, filled in by the
	// handler rather than here so DescribeExposure stays a pure function. It
	// is the one address an operator must never block, ban or leave off an
	// allowlist, and every guard on the Security pages compares against it —
	// so the pages say what it is.
	Client string `json:"client,omitempty"`
}

// The Tailscale ranges: the CGNAT block every node's IPv4 address is drawn
// from, and the ULA prefix its IPv6 addresses are. A dashboard allowlisted to
// these is reachable from the operator's own devices and nothing else.
var (
	tailscaleNet    = mustCIDR("100.64.0.0/10")
	tailscaleULA    = netip.MustParsePrefix("fd7a:115c:a1e0::/48")
	tailscaleNets   = []netip.Prefix{netip.MustParsePrefix("100.64.0.0/10"), tailscaleULA}
	loopbackNets    = []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8"), netip.MustParsePrefix("::1/128")}
	privatePrefixes = []netip.Prefix{
		netip.MustParsePrefix("10.0.0.0/8"),
		netip.MustParsePrefix("172.16.0.0/12"),
		netip.MustParsePrefix("192.168.0.0/16"),
		netip.MustParsePrefix("169.254.0.0/16"),
		netip.MustParsePrefix("fc00::/7"),
		netip.MustParsePrefix("fe80::/10"),
	}
)

var privateNets = []*net.IPNet{
	mustCIDR("10.0.0.0/8"),
	mustCIDR("172.16.0.0/12"),
	mustCIDR("192.168.0.0/16"),
	mustCIDR("fc00::/7"),
}

func mustCIDR(s string) *net.IPNet {
	_, n, err := net.ParseCIDR(s)
	if err != nil {
		panic("netsec: bad constant CIDR " + s)
	}
	return n
}

// DescribeExposure grades the configured allowlist. It reports the weakest
// entry rather than the strongest: one public range in an otherwise private
// list is what decides how exposed the machine really is.
//
// Each entry is graded by every address it holds, not by its first one: an
// entry is tailnet, private or loopback only when the whole of it lies inside
// one of those ranges. Graded by its network address, 10.0.0.0/7 read as
// private while it admits 11.0.0.0/8, and 192.168.0.0/15 while it admits
// 192.169.0.0/16. An IPv4-mapped entry (::ffff:0:0/96) is the IPv4 range it
// matches, as the allowlist's own check reads it. Entries that between them
// cover a whole family (0.0.0.0/1 and 128.0.0.0/1) admit every address as
// surely as 0.0.0.0/0 does, and are graded open with it.
func DescribeExposure(allowed []*net.IPNet) Exposure {
	e := Exposure{Allowlist: make([]string, 0, len(allowed))}
	for _, n := range allowed {
		e.Allowlist = append(e.Allowlist, n.String())
	}
	e.Interfaces, e.TailscaleIP = privateInterfaces()

	worst := 0 // 0 loopback, 1 tailscale, 2 private, 3 public, 4 everything
	var v4, v6 []netip.Prefix
	for _, n := range allowed {
		p, ok := matchedPrefix(n)
		if !ok {
			continue
		}
		if p.Addr().Is4() {
			v4 = append(v4, p)
		} else {
			v6 = append(v6, p)
		}
		switch {
		case p.Bits() == 0:
			worst = max(worst, 4)
		case insideAny(p, loopbackNets):
			worst = max(worst, 0)
		case insideAny(p, tailscaleNets):
			worst = max(worst, 1)
		case insideAny(p, privatePrefixes):
			worst = max(worst, 2)
		default:
			worst = max(worst, 3)
		}
	}
	if coversAll(v4, netip.PrefixFrom(netip.IPv4Unspecified(), 0)) ||
		coversAll(v6, netip.PrefixFrom(netip.IPv6Unspecified(), 0)) {
		worst = 4
	}

	switch worst {
	case 0:
		e.Grade = "tunnel"
		e.Summary = "Reachable only over loopback — an SSH tunnel is the only way in."
	case 1:
		e.Grade = "tailscale"
		e.Summary = "Reachable only from your tailnet. Nothing is exposed to the internet."
	case 2:
		e.Grade = "private"
		e.Summary = "Reachable from a private network. Nothing is exposed to the internet directly."
	case 3:
		e.Grade = "public"
		e.Summary = "Reachable from public addresses. The allowlist is the only thing in front of a root-equivalent panel."
	case 4:
		e.Grade = "open"
		e.Summary = "The allowlist admits every address on the internet."
	}
	return e
}

// matchedPrefix is n as net.IPNet.Contains applies it, which reads an
// IPv4-mapped network as IPv4 with the last 32 bits of its mask.
func matchedPrefix(n *net.IPNet) (netip.Prefix, bool) {
	ip, mask := n.IP.To4(), n.Mask
	if ip == nil {
		ip = n.IP
	} else if len(mask) == net.IPv6len {
		mask = mask[12:]
	}
	addr, ok := netip.AddrFromSlice(ip)
	ones, bits := mask.Size()
	if !ok || bits != addr.BitLen() {
		return netip.Prefix{}, false
	}
	return netip.PrefixFrom(addr, ones).Masked(), true
}

// insideAny reports whether every address in p lies in one of within.
func insideAny(p netip.Prefix, within []netip.Prefix) bool {
	for _, w := range within {
		if w.Addr().BitLen() == p.Addr().BitLen() && w.Bits() <= p.Bits() && w.Contains(p.Addr()) {
			return true
		}
	}
	return false
}

// coversAll reports whether nets, all of p's family, hold every address in p.
// It halves p only where an entry overlaps without holding it, so the walk is
// bounded by the entries' lengths, not by the size of the space.
func coversAll(nets []netip.Prefix, p netip.Prefix) bool {
	overlaps := false
	for _, n := range nets {
		if n.Bits() <= p.Bits() && n.Contains(p.Addr()) {
			return true
		}
		if n.Overlaps(p) {
			overlaps = true
		}
	}
	if !overlaps || p.Bits() >= p.Addr().BitLen() {
		return false
	}
	lo := netip.PrefixFrom(p.Addr(), p.Bits()+1)
	hiAddr := p.Addr().AsSlice()
	bit := p.Bits()
	hiAddr[bit/8] |= 0x80 >> (bit % 8)
	hi, _ := netip.AddrFromSlice(hiAddr)
	return coversAll(nets, lo) && coversAll(nets, netip.PrefixFrom(hi, p.Bits()+1))
}

func isPrivate(ip net.IP) bool {
	for _, n := range privateNets {
		if n.Contains(ip) {
			return true
		}
	}
	return ip.IsLinkLocalUnicast()
}

// privateInterfaces lists the tunnel-ish devices present on the host, so the
// dashboard can point at one the operator already has rather than telling them
// to go and set something up. The backend shares the host's network namespace
// (network_mode: host), so these are the host's devices.
func privateInterfaces() (names []string, tailscaleIP string) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return []string{}, ""
	}
	return privateInterfacesFrom(ifaces, linkKind, interfaceAddrs, tailnetSelfAddrs()...)
}

// overlayPrefixes name the overlay networks' devices by the names their
// daemons give them: Tailscale's tailscale0, wg-quick's wg0, OpenVPN's tun0,
// ZeroTier's zt plus the network's hash, Nebula's nebula1.
var overlayPrefixes = []string{"tailscale", "wg", "tun", "zt", "nebula"}

// notOverlayPrefixes share an overlay's prefix and are not one: tunl0 is the
// kernel's IP-in-IP device, which Calico and the ipip module bring up.
var notOverlayPrefixes = []string{"tunl"}

// linkKind is the kernel's DEVTYPE for a device, which names a WireGuard
// device whatever it was called: wg-quick names it after its file (home.conf
// is "home"), and NetworkManager after its connection.
func linkKind(name string) string {
	raw, err := os.ReadFile(filepath.Join("/sys/class/net", name, "uevent"))
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(raw), "\n") {
		if kind, ok := strings.CutPrefix(line, "DEVTYPE="); ok {
			return strings.TrimSpace(kind)
		}
	}
	return ""
}

func interfaceAddrs(ifc net.Interface) []net.Addr {
	addrs, err := ifc.Addrs()
	if err != nil {
		return nil
	}
	return addrs
}

// tailnetDevice reports whether a device is Tailscale's and its IPv4 address.
// The surest sign is Tailscale's own word: the device that carries one of the
// addresses `tailscale status` gives this node (own, `tailnetSelfAddrs`) is
// the tailnet's, whatever it is called and with or without IPv6, and
// Cloudflare WARP's device, which holds a CGNAT address too, never carries
// one. Where Tailscale is absent or did not answer, the device is the one
// named tailscale0 (tailscaled's name unless told otherwise with --tun), or
// one holding an address in its own IPv6 prefix, which no other network hands
// out.
func tailnetDevice(ifc net.Interface, addrs []net.Addr, own []netip.Addr) (bool, string) {
	is := strings.HasPrefix(ifc.Name, "tailscale")
	ip := ""
	for _, a := range addrs {
		ipn, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		addr, ok := netip.AddrFromSlice(ipn.IP)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		if addr.Is6() && tailscaleULA.Contains(addr) || slices.Contains(own, addr) {
			is = true
		}
		if addr.Is4() && ip == "" {
			ip = addr.String()
		}
	}
	if !is {
		return false, ""
	}
	return true, ip
}

func privateInterfacesFrom(ifaces []net.Interface, kind func(string) string, addrsOf func(net.Interface) []net.Addr, own ...netip.Addr) (names []string, tailscaleIP string) {
	// Non-nil so a host with no tunnel device serialises as [], not null: the
	// dashboard reads .length on it.
	names = []string{}
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 {
			continue
		}
		n := ifc.Name
		var addrs []net.Addr
		if addrsOf != nil {
			addrs = addrsOf(ifc)
		}
		isTailscale, ip := tailnetDevice(ifc, addrs, own)
		overlay := isTailscale || (kind != nil && kind(n) == "wireguard")
		if !overlay && !hasAnyPrefix(n, notOverlayPrefixes) && hasAnyPrefix(n, overlayPrefixes) {
			overlay = true
		}
		if !overlay {
			continue
		}
		names = append(names, n)
		if isTailscale && tailscaleIP == "" {
			tailscaleIP = ip
		}
	}
	return names, tailscaleIP
}

func hasAnyPrefix(s string, prefixes []string) bool {
	for _, p := range prefixes {
		if strings.HasPrefix(s, p) {
			return true
		}
	}
	return false
}

// TailnetInterface is the Tailscale device that is up and its IPv4 address,
// for the boundary's tailnet check to name rather than assume tailscale0.
func TailnetInterface() (name, ip string) {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "", ""
	}
	return tailnetInterfaceFrom(ifaces, interfaceAddrs, tailnetSelfAddrs()...)
}

func tailnetInterfaceFrom(ifaces []net.Interface, addrsOf func(net.Interface) []net.Addr, own ...netip.Addr) (name, ip string) {
	for _, ifc := range ifaces {
		if ifc.Flags&net.FlagUp == 0 {
			continue
		}
		if is, ip := tailnetDevice(ifc, addrsOf(ifc), own); is && ip != "" {
			return ifc.Name, ip
		}
	}
	return "", ""
}

func max(a, b int) int {
	if a > b {
		return a
	}
	return b
}
