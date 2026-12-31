package vms

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/netip"
	"slices"
)

// Pin provider-reported dependencies to the reviewed target without putting
// resource IDs, disk key references or network details in the client token.
func cloudDependencyRevision(resources ...any) string {
	data, _ := json.Marshal(resources)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// A private subnet can use globally routable addresses. Only the provider's
// external address records can identify an SSH destination on the internet.
func addCloudNICAddress(m *Machine, network *Network, raw string, external bool) {
	ip, err := netip.ParseAddr(raw)
	if err != nil || ip.Zone() != "" || !ip.Unmap().IsGlobalUnicast() || len(network.Addresses) >= 256 {
		return
	}
	address := ip.Unmap().String()
	if !slices.Contains(network.Addresses, address) {
		network.Addresses = append(network.Addresses, address)
	}
	if external && len(m.Addresses) < 256 && !slices.Contains(m.Addresses, address) {
		m.Addresses = append(m.Addresses, address)
	}
}
