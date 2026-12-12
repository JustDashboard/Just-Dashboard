package config

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// The Security overview grades JD_ALLOWED_CIDRS as this package reads it, and
// this package refuses a list that admits every address on a routable bind.
// The two must agree: a list the page calls "open" is one Load refuses, and
// one it calls anything else is one Load takes.
func TestTheExposureGradeAgreesWithTheAllowlistAsLoadReadsIt(t *testing.T) {
	for _, c := range []struct {
		raw, grade string
	}{
		{"127.0.0.1/32,::1/128", "tunnel"},
		{"127.0.0.1, ::1", "tunnel"},
		{"100.64.0.0/10,fd7a:115c:a1e0::/48", "tailscale"},
		{"100.101.102.103", "tailscale"},
		{"fd7a:115c:a1e0::1", "tailscale"},
		{"::ffff:100.64.0.0/106", "tailscale"},
		// Host bits set: read as the network they are in.
		{"100.64.9.9/10", "tailscale"},
		{"10.1.2.3/8", "private"},
		// 100.0.0.0/8 holds the tailnet and the internet around it.
		{"100.0.0.0/8", "public"},
		{"100.64.0.0/9", "public"},
		{"10.0.0.0/7", "public"},
		{"203.0.113.7", "public"},
		// Overlapping entries grade as the widest of them.
		{"100.64.0.0/10,100.64.0.0/16,100.64.1.1", "tailscale"},
		{"10.0.0.0/8,10.0.0.0/7", "public"},
		{"0.0.0.0/0", "open"},
		{"::/0", "open"},
		{"0.0.0.0/1,128.0.0.0/1", "open"},
		{"::/1,8000::/1", "open"},
		{"0.0.0.0/1,::ffff:128.0.0.0/97", "open"},
		{"::ffff:0.0.0.0/96", "open"},
		{"0.0.0.0/2,64.0.0.0/2,128.0.0.0/2,192.0.0.0/3", "public"},
		{"::/1,8000::/2", "public"},
	} {
		t.Run(c.raw, func(t *testing.T) {
			nets, err := parseCIDRs(c.raw)
			if err != nil {
				t.Fatal(err)
			}
			if got := netsec.DescribeExposure(nets).Grade; got != c.grade {
				t.Fatalf("grade %q, want %q", got, c.grade)
			}
			if refused := admitsEveryAddress(nets); refused != (c.grade == "open") {
				t.Fatalf("Load refuses it: %v, while the page grades it %q", refused, c.grade)
			}
		})
	}
}
