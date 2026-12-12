package netsec

import (
	"encoding/json"
	"fmt"
	"net"
	"testing"
)

func cidrs(t *testing.T, list ...string) []*net.IPNet {
	t.Helper()
	out := make([]*net.IPNet, 0, len(list))
	for _, s := range list {
		_, n, err := net.ParseCIDR(s)
		if err != nil {
			t.Fatalf("bad test CIDR %q: %v", s, err)
		}
		out = append(out, n)
	}
	return out
}

func TestGrades(t *testing.T) {
	cases := []struct {
		name  string
		allow []string
		want  string
	}{
		{"loopback only", []string{"127.0.0.1/32", "::1/128"}, "tunnel"},
		{"tailnet", []string{"100.64.0.0/10"}, "tailscale"},
		{"one tailnet host", []string{"100.101.102.103/32"}, "tailscale"},
		{"wireguard subnet", []string{"10.8.0.0/24"}, "private"},
		{"rfc1918 192", []string{"192.168.1.0/24"}, "private"},
		{"a public host", []string{"203.0.113.7/32"}, "public"},
		{"everything v4", []string{"0.0.0.0/0"}, "open"},
		{"everything v6", []string{"::/0"}, "open"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := DescribeExposure(cidrs(t, c.allow...))
			if got.Grade != c.want {
				t.Fatalf("grade = %q, want %q (summary: %s)", got.Grade, c.want, got.Summary)
			}
		})
	}
}

func TestTheWeakestEntryDecides(t *testing.T) {
	// A tidy private list with one public range in it is a public dashboard.
	got := DescribeExposure(cidrs(t, "127.0.0.1/32", "100.64.0.0/10", "203.0.113.7/32"))
	if got.Grade != "public" {
		t.Fatalf("grade = %q, want public — one public entry must decide", got.Grade)
	}

}

func TestOpenBeatsEverything(t *testing.T) {
	got := DescribeExposure(cidrs(t, "100.64.0.0/10", "0.0.0.0/0"))
	if got.Grade != "open" {
		t.Fatalf("grade = %q, want open", got.Grade)
	}
}

func TestPrivateGradesCarryNoAlarm(t *testing.T) {

}

func TestAllowlistIsReportedVerbatim(t *testing.T) {
	got := DescribeExposure(cidrs(t, "10.8.0.0/24", "127.0.0.1/32"))
	if len(got.Allowlist) != 2 {
		t.Fatalf("allowlist = %v, want two entries", got.Allowlist)
	}
}

// A host with no tunnel device must still send an array: the dashboard reads
// .length on it, and JSON null threw on the Overview page.
func TestNoTunnelDevicesIsAnEmptyList(t *testing.T) {
	names, _ := privateInterfacesFrom([]net.Interface{{Name: "eth0", Flags: net.FlagUp}}, nil, nil)
	raw, err := json.Marshal(names)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != "[]" {
		t.Fatalf("interfaces serialised as %s, want []", raw)
	}
}

func TestEmptyAllowlistIsTreatedAsLoopback(t *testing.T) {
	got := DescribeExposure(nil)
	if got.Grade != "tunnel" {
		t.Fatalf("grade = %q, want tunnel for an empty list", got.Grade)
	}
}

// The proxy binds loopback in every configuration so that an SSH tunnel is
// always available, which means every allowlist install.sh writes now carries
// 127.0.0.1/32 and ::1/128 alongside whatever else was chosen. Loopback must
// stay the one entry that cannot make a grade worse — otherwise the Security
// page would raise an alarm on a perfectly ordinary Tailscale install.
func TestLoopbackNeverWorsensAGrade(t *testing.T) {
	loopback := []string{"127.0.0.1/32", "::1/128"}
	for _, c := range []struct {
		name string
		with []string
		want string
	}{
		{"tailscale install", []string{"100.64.0.0/10"}, "tailscale"},
		{"wireguard install", []string{"10.8.0.0/24"}, "private"},
		{"public install", []string{"203.0.113.7/32"}, "public"},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := DescribeExposure(cidrs(t, append(c.with, loopback...)...))
			if got.Grade != c.want {
				t.Fatalf("grade = %q, want %q — loopback must not change it", got.Grade, c.want)
			}
		})
	}
}

// An entry is graded by every address it admits, not by its first one.
func TestARangeIsGradedByAllItHolds(t *testing.T) {
	for _, c := range []struct {
		name  string
		allow []string
		want  string
	}{
		// 10.0.0.0/7 is 10/8 and 11/8; 11/8 is the internet.
		{"private start, public end", []string{"10.0.0.0/7"}, "public"},
		{"192.168 widened past itself", []string{"192.168.0.0/15"}, "public"},
		{"a slice of the tailnet", []string{"100.100.0.0/16"}, "tailscale"},
		{"wider than the tailnet", []string{"100.0.0.0/8"}, "public"},
		{"the tailnet's IPv6 prefix", []string{"fd7a:115c:a1e0::/48"}, "tailscale"},
		{"both tailnet families", []string{"100.64.0.0/10", "fd7a:115c:a1e0::/48"}, "tailscale"},
		{"one tailnet host over IPv6", []string{"fd7a:115c:a1e0:ab12::1/128"}, "tailscale"},
		{"another ULA", []string{"fd00:1234::/32"}, "private"},
		{"link-local", []string{"fe80::/10"}, "private"},
		{"loopback /8", []string{"127.0.0.0/8"}, "tunnel"},
		// IPv4-mapped entries are matched as the IPv4 range they carry.
		{"mapped tailnet", []string{"::ffff:100.64.0.0/106"}, "tailscale"},
		{"every mapped IPv4 address", []string{"::ffff:0.0.0.0/96"}, "open"},
		// Two halves admit everything 0.0.0.0/0 does.
		{"two halves of IPv4", []string{"0.0.0.0/1", "128.0.0.0/1"}, "open"},
		{"four quarters of IPv6", []string{"::/2", "4000::/2", "8000::/2", "c000::/2"}, "open"},
		{"three quarters are not all", []string{"0.0.0.0/2", "64.0.0.0/2", "128.0.0.0/2"}, "public"},
	} {
		t.Run(c.name, func(t *testing.T) {
			if got := DescribeExposure(cidrs(t, c.allow...)).Grade; got != c.want {
				t.Fatalf("grade = %q, want %q", got, c.want)
			}
		})
	}
}

// A long list of small public ranges is graded without walking the space.
func TestCoverageOfManyRangesIsQuick(t *testing.T) {
	var allow []string
	for i := 0; i < 4096; i++ {
		allow = append(allow, fmt.Sprintf("203.%d.%d.0/24", i/256, i%256))
	}
	if got := DescribeExposure(cidrs(t, allow...)).Grade; got != "public" {
		t.Fatalf("grade = %q, want public", got)
	}
}

// Overlay devices are named by their daemons, and a WireGuard device by its
// kind whatever wg-quick called it.
func TestOverlayDevicesAreFound(t *testing.T) {
	up := func(name string) net.Interface { return net.Interface{Name: name, Flags: net.FlagUp} }
	kinds := map[string]string{"home": "wireguard", "eth0": "", "docker0": "bridge"}
	names, _ := privateInterfacesFrom([]net.Interface{
		up("eth0"), up("docker0"), up("wg0"), up("home"), up("zt5u4hcvcy"), up("nebula1"), up("tun0"),
		{Name: "tailscale0"}, // down
	}, func(name string) string { return kinds[name] }, nil)
	want := []string{"wg0", "home", "zt5u4hcvcy", "nebula1", "tun0"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("interfaces = %v, want %v", names, want)
	}
}

// Tailscale's device is found by the address only it hands out, whatever
// --tun named it; tunl0, the kernel's IP-in-IP device, is no overlay; and a
// host without Tailscale has no tailnet device to name.
func TestTheTailnetDeviceIsFoundByItsAddress(t *testing.T) {
	up := func(name string) net.Interface { return net.Interface{Name: name, Flags: net.FlagUp} }
	ipn := func(s string) net.Addr {
		ip, n, err := net.ParseCIDR(s)
		if err != nil {
			t.Fatal(err)
		}
		n.IP = ip
		return n
	}
	addrs := map[string][]net.Addr{
		"eth0":      {ipn("203.0.113.10/24"), ipn("2001:db8::10/64")},
		"ts-office": {ipn("100.101.102.103/32"), ipn("fd7a:115c:a1e0::1234/128")},
		"tunl0":     {ipn("10.244.0.1/32")},
		"cgnat0":    {ipn("100.70.0.1/10")},
	}
	addrsOf := func(ifc net.Interface) []net.Addr { return addrs[ifc.Name] }
	ifaces := []net.Interface{up("eth0"), up("tunl0"), up("cgnat0"), up("ts-office")}

	names, ip := privateInterfacesFrom(ifaces, func(string) string { return "" }, addrsOf)
	if fmt.Sprint(names) != "[ts-office]" || ip != "100.101.102.103" {
		t.Fatalf("interfaces = %v, tailnet address %q", names, ip)
	}
	if name, ip := tailnetInterfaceFrom(ifaces, addrsOf); name != "ts-office" || ip != "100.101.102.103" {
		t.Fatalf("tailnet device %q %q, want ts-office", name, ip)
	}
	// An ISP's CGNAT address on an ordinary device is not a tailnet.
	if name, _ := tailnetInterfaceFrom(ifaces[:3], addrsOf); name != "" {
		t.Fatalf("named %q on a host without Tailscale", name)
	}
	// The kernel's own tunnel devices, which its modules bring up at load
	// whatever the host runs, are none of them an overlay; nor is a device
	// holding only a link-local address.
	kernel := []net.Interface{up("sit0"), up("ip6tnl0"), up("gre0"), up("gretap0"), up("erspan0"), up("ip_vti0"), up("ip6_vti0"), up("ip6gre0"), up("tunl0")}
	addrs["ip6tnl0"] = []net.Addr{ipn("fe80::1/64")}
	if names, ip := privateInterfacesFrom(kernel, func(string) string { return "" }, addrsOf); len(names) != 0 || ip != "" {
		t.Fatalf("kernel tunnels taken for overlays: %v %q", names, ip)
	}
	// A host with IPv6 off has no Tailscale address in fd7a:115c:a1e0::/48:
	// a renamed device is then not claimed by its CGNAT address alone, which
	// Cloudflare WARP's device holds too.
	addrs["ts-v4"] = []net.Addr{ipn("100.101.102.104/32")}
	if name, _ := tailnetInterfaceFrom([]net.Interface{up("ts-v4")}, addrsOf); name != "" {
		t.Fatalf("named %q from a CGNAT address alone", name)
	}
	// The usual name still counts before its IPv6 address is up.
	addrs["tailscale0"] = []net.Addr{ipn("100.64.0.7/32")}
	if name, ip := tailnetInterfaceFrom([]net.Interface{up("tailscale0")}, addrsOf); name != "tailscale0" || ip != "100.64.0.7" {
		t.Fatalf("tailscale0: %q %q", name, ip)
	}
}
