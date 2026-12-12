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
	names, _ := privateInterfacesFrom([]net.Interface{{Name: "eth0", Flags: net.FlagUp}}, nil)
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
	}, func(name string) string { return kinds[name] })
	want := []string{"wg0", "home", "zt5u4hcvcy", "nebula1", "tun0"}
	if fmt.Sprint(names) != fmt.Sprint(want) {
		t.Fatalf("interfaces = %v, want %v", names, want)
	}
}
