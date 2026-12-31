package vms

import (
	"context"
	"net/netip"
	"net/url"
	"slices"
	"strconv"

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
)

func awsAddress(raw string, v6 bool) string {
	ip, err := netip.ParseAddr(raw)
	if err != nil || ip.Zone() != "" || ip.Is4In6() || ip.Is6() != v6 || !ip.IsGlobalUnicast() {
		return ""
	}
	return ip.String()
}

func awsAddPublic(m *Machine, address string) {
	ip, err := netip.ParseAddr(address)
	if err == nil && publicnet.IsPublic(ip) && len(m.Addresses) < 256 && !slices.Contains(m.Addresses, address) {
		m.Addresses = append(m.Addresses, address)
	}
}

func (inst awsInstance) networks(m *Machine) {
	// Private VPC addresses can come from publicly routable ranges. Only
	// an explicit publicIp association identifies an IPv4 SSH destination.
	// The instance's ipAddress alone can also be a Wavelength carrier IP.
	for _, nic := range inst.Interfaces {
		n := Network{Name: nic.ID.only(), Network: nic.Subnet, MAC: nic.MAC}
		add := func(raw string, public, v6 bool) {
			address := awsAddress(raw, v6)
			if address == "" || len(n.Addresses) >= 256 {
				return
			}
			if !slices.Contains(n.Addresses, address) {
				n.Addresses = append(n.Addresses, address)
			}
			if public {
				awsAddPublic(m, address)
			}
		}
		add(nic.Public.only(), true, false)
		add(nic.Private, false, false)
		for _, address := range nic.IPv4 {
			add(address.Public.only(), true, false)
			add(address.Private, false, false)
		}
		for _, address := range nic.IPv6 {
			add(address, false, true)
		}
		m.Networks = append(m.Networks, n)
	}
	// Keep instance-level fields visible even on a partial interface record.
	primary := Network{Name: "Primary addresses"}
	for _, address := range []string{awsAddress(inst.Public, false), awsAddress(inst.Private, false), awsAddress(inst.IPv6, true)} {
		if address != "" && !slices.Contains(primary.Addresses, address) &&
			!slices.ContainsFunc(m.Networks, func(n Network) bool { return slices.Contains(n.Addresses, address) }) {
			primary.Addresses = append(primary.Addresses, address)
		}
	}
	if len(primary.Addresses) > 0 {
		m.Networks = append(m.Networks, primary)
	}
}

// AWS allows globally unique IPv6 ranges in private IPAM pools. Only a
// matching, associated public subnet CIDR can qualify an address for SSH.
// https://docs.aws.amazon.com/AWSEC2/latest/APIReference/API_SubnetIpv6CidrBlockAssociation.html
func awsPublicIPv6(ctx context.Context, c cloudClient, m *Machine) {
	params := url.Values{}
	candidates := make(map[string][]netip.Addr)
	for _, nic := range m.Networks {
		if !awsSubnetID.MatchString(nic.Network) {
			continue
		}
		for _, address := range nic.Addresses {
			ip, err := netip.ParseAddr(address)
			if err != nil || !ip.Is6() || !publicnet.IsPublic(ip) {
				continue
			}
			if _, seen := candidates[nic.Network]; !seen {
				params.Set("SubnetId."+strconv.Itoa(len(candidates)+1), nic.Network)
			}
			candidates[nic.Network] = append(candidates[nic.Network], ip)
		}
	}
	if len(candidates) == 0 || len(candidates) > 128 {
		return
	}
	page, err := awsQuery(ctx, c, "DescribeSubnets", params)
	if err != nil || page.NextToken != "" || page.Subnets == nil || len(page.Subnets.Items) != len(candidates) {
		return
	}
	var verified []string
	for _, subnet := range page.Subnets.Items {
		ips, requested := candidates[subnet.ID]
		if !requested || subnet.State != "available" {
			return
		}
		delete(candidates, subnet.ID)
		for _, ip := range ips {
			if subnet.publicIPv6(ip) {
				verified = append(verified, ip.String())
			}
		}
	}
	for _, address := range verified {
		awsAddPublic(m, address)
	}
}

func (s awsSubnet) publicIPv6(ip netip.Addr) bool {
	matched := false
	for _, block := range s.IPv6 {
		prefix, err := netip.ParsePrefix(block.CIDR.only())
		if err != nil || !prefix.Addr().Is6() || prefix != prefix.Masked() ||
			prefix.Bits() < 44 || prefix.Bits() > 64 || prefix.Bits()%4 != 0 {
			return false
		}
		if !prefix.Contains(ip) {
			continue
		}
		if matched || block.State.only() != "associated" || block.Attribute.only() != "public" ||
			(len(block.Source) != 0 && block.Source.only() != "amazon" && block.Source.only() != "byoip") {
			return false
		}
		matched = true
	}
	return matched
}
