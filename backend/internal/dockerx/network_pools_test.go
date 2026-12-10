package dockerx

import (
	"slices"
	"testing"

	"github.com/docker/docker/api/types/network"
)

// Each family's gateway is its own, whichever pool the Engine lists first:
// the IPv4 one is the gateway every reader says, the IPv6 one beside it.
func TestANetworksGatewaysAreReadPerFamily(t *testing.T) {
	cases := []struct {
		name         string
		pools        []network.IPAMConfig
		subnets      []string
		gateway, six string
	}{
		{"none", nil, []string{}, "", ""},
		{"ipv4", []network.IPAMConfig{{Subnet: "172.18.0.0/16", Gateway: "172.18.0.1"}}, []string{"172.18.0.0/16"}, "172.18.0.1", ""},
		{"ipv6 listed first", []network.IPAMConfig{
			{Subnet: "fd00:db::/64", Gateway: "fd00:db::1"},
			{Subnet: "172.30.0.0/16", Gateway: "172.30.0.1"},
		}, []string{"fd00:db::/64", "172.30.0.0/16"}, "172.30.0.1", "fd00:db::1"},
		{"ipv6 only", []network.IPAMConfig{{Subnet: "fd00:db::/64", Gateway: "fd00:db::1"}}, []string{"fd00:db::/64"}, "", "fd00:db::1"},
		{"a second ipv4 pool", []network.IPAMConfig{
			{Subnet: "172.30.0.0/24", Gateway: "172.30.0.1"},
			{Subnet: "172.30.1.0/24", Gateway: "172.30.1.1"},
		}, []string{"172.30.0.0/24", "172.30.1.0/24"}, "172.30.0.1", ""},
	}
	for _, c := range cases {
		var n Network
		n.readPools(c.pools)
		if !slices.Equal(n.Subnets, c.subnets) || n.Gateway != c.gateway || n.Gateway6 != c.six {
			t.Errorf("%s: subnets %v, gateway %q, gateway6 %q", c.name, n.Subnets, n.Gateway, n.Gateway6)
		}
	}
}
