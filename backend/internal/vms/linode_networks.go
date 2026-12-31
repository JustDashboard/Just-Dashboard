package vms

import (
	"context"
	"net/http"
	"net/netip"
	"strconv"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
)

type linodeVPCAddress struct {
	Address  string
	VPCID    int `json:"vpc_id"`
	SubnetID int `json:"subnet_id"`
}

type linodeIP struct {
	Address, Type, Region string
	LinodeID              int `json:"linode_id"`
	Public                *bool
	NAT                   *linodeVPCAddress `json:"vpc_nat_1_1"`
	Entity                *struct {
		ID   int
		Type string
		URL  string
	} `json:"assigned_entity"`
}

func (ip linodeIP) ownedBy(v linodeInstance, family string, public bool) bool {
	return ip.LinodeID == v.ID && ip.Type == family && ip.Region == v.Region && v.Region != "" &&
		ip.Public != nil && *ip.Public == public &&
		(ip.Entity == nil || (ip.Entity.Type == "linode" && ip.Entity.ID == v.ID &&
			(ip.Entity.URL == "" || ip.Entity.URL == "/v4/linode/instances/"+strconv.Itoa(v.ID))))
}

// A Linode's flat IP list can include failover addresses from another
// machine. Resolve ownership on every detail and console request. Never
// turn a failed network lookup into permission to use the flat list.
func (v linodeInstance) networks(ctx context.Context, c cloudClient, m *Machine) {
	var ips struct {
		IPv4 struct {
			Public, Private, Shared, Reserved []linodeIP
			VPC                               []struct {
				linodeVPCAddress
				Region   string
				LinodeID int `json:"linode_id"`
				Active   bool
				NAT      string `json:"nat_1_1"`
			}
		}
		IPv6 struct{ SLAAC linodeIP }
	}
	if err := c.json(ctx, http.MethodGet, linodeInstances+"/"+m.ID+"/ips", nil, &ips); err != nil {
		m.Note = strings.TrimSpace(m.Note + " Linode could not verify network addresses. SSH is unavailable.")
		return
	}
	v4 := ips.IPv4
	// An address appearing in more than one group, especially shared or
	// temporarily reserved for migration, is not an unambiguous destination.
	known := v4.Shared != nil && v4.Reserved != nil
	seen := make(map[netip.Addr]int)
	for _, group := range [][]linodeIP{v4.Shared, v4.Reserved, v4.Private, v4.Public} {
		for _, record := range group {
			ip, err := netip.ParseAddr(record.Address)
			if err != nil || !ip.Is4() {
				known = false
				continue
			}
			seen[ip]++
		}
	}
	private := Network{Name: "Private"}
	activeNAT := make(map[linodeVPCAddress]string)
	for _, record := range v4.VPC {
		ip, err := netip.ParseAddr(record.Address)
		if err != nil || !ip.Is4() || !ip.IsGlobalUnicast() {
			continue
		}
		seen[ip]++
		if record.Active && record.LinodeID == v.ID && record.Region == v.Region && v.Region != "" {
			addCloudNICAddress(m, &private, record.Address, false)
			if record.VPCID > 0 && record.SubnetID > 0 && record.NAT != "" {
				activeNAT[record.linodeVPCAddress] = record.NAT
			}
		}
	}
	for _, record := range v4.Private {
		ip, err := netip.ParseAddr(record.Address)
		if err == nil && ip.Is4() && ip.IsPrivate() && seen[ip] == 1 && record.ownedBy(v, "ipv4", false) {
			addCloudNICAddress(m, &private, record.Address, false)
		}
	}
	public := Network{Name: "Public"}
	if known {
		assigned := make(map[string]int, len(v.IPv4))
		for _, address := range v.IPv4 {
			assigned[address]++
		}
		for _, record := range v4.Public {
			ip, _ := netip.ParseAddr(record.Address)
			if seen[ip] == 1 && record.ownedBy(v, "ipv4", true) &&
				publicnet.IsPublic(ip) && assigned[record.Address] == 1 {
				// Sharing is configured on the receiving Linode. The
				// owner must have multiple public IPv4s, and a public
				// address in use for 1:1 VPC NAT cannot be shared.
				exclusive := len(v4.Public) == 1
				if record.NAT != nil {
					exclusive = activeNAT[*record.NAT] == record.Address
				}
				addCloudNICAddress(m, &public, record.Address, exclusive)
			}
		}
	}
	// Only the instance's SLAAC address is non-shareable. Routed ranges
	// and link-local addresses are never SSH candidates.
	slaac := ips.IPv6.SLAAC
	ip, err := netip.ParseAddr(slaac.Address)
	assigned, _ := netip.ParseAddr(strings.TrimSuffix(v.IPv6, "/128"))
	if err == nil && ip.Is6() && !ip.Is4In6() && ip == assigned && publicnet.IsPublic(ip) && slaac.ownedBy(v, "ipv6", true) {
		addCloudNICAddress(m, &public, slaac.Address, true)
	}
	if len(public.Addresses) > 0 {
		m.Networks = append(m.Networks, public)
	}
	if len(private.Addresses) > 0 {
		m.Networks = append(m.Networks, private)
	}
}
