package vms

import (
	"cmp"
	"context"
	"crypto/rsa"
	"encoding/json"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strings"

	"golang.org/x/crypto/ssh"
)

type ociImage struct {
	ID, DisplayName, BaseImageID, LifecycleState, ListingType string
	CompartmentID                                             json.RawMessage
	OperatingSystem, OperatingSystemVersion                   string
}

type ociSubnet struct {
	ID, DisplayName, CompartmentID, AvailabilityDomain, LifecycleState, CIDRBlock string
	ProhibitPublicIPOnVnic, ProhibitInternetIngress                               bool
}

type ociCatalog struct {
	domains, images, subnets []CloudOption
	networks                 map[string]ociSubnet
}

func (api ociAPI) catalog(ctx context.Context) (ociCatalog, error) {
	var out ociCatalog
	// Availability domain names include a tenancy-specific prefix. This IAM
	// operation takes neither a limit nor a page input.
	var domains []struct{ Name string }
	h, err := api.request(ctx, http.MethodGet, "/availabilityDomains", url.Values{"compartmentId": {api.credentials["tenancy"]}}, nil, "", &domains)
	if err != nil {
		return out, err
	}
	if len(domains) == 0 || len(domains) > 32 || len(h.Values("opc-next-page")) != 0 {
		return out, fail("OCI could not confirm this tenancy's availability domains.")
	}
	seen := map[string]bool{}
	for _, ad := range domains {
		if !ociAD.MatchString(ad.Name) || seen[ad.Name] {
			return out, errConflict
		}
		seen[ad.Name] = true
		out.domains = append(out.domains, CloudOption{Value: ad.Name, Label: ad.Name})
	}
	images, err := ociPages[ociImage](ctx, api, "/images", url.Values{"lifecycleState": {"AVAILABLE"}})
	if err != nil {
		return out, err
	}
	for _, img := range images {
		// Platform images return an explicit null compartment. A missing field
		// cannot establish that an image is neither custom nor community.
		if string(img.CompartmentID) != "null" || img.BaseImageID != "" || img.LifecycleState != "AVAILABLE" ||
			(img.ListingType != "" && img.ListingType != "NONE") || (img.OperatingSystem != "Oracle Linux" && img.OperatingSystem != "Canonical Ubuntu") {
			continue
		}
		if !api.region.validID("image", img.ID) || seen[img.ID] {
			return out, errConflict
		}
		seen[img.ID] = true
		out.images = append(out.images, CloudOption{Value: img.ID, Label: ociLabel(img.DisplayName, img.ID)})
	}
	if len(out.images) == 0 {
		return out, fail("OCI did not list any available Oracle Linux or Ubuntu platform images.")
	}
	subnets, err := ociPages[ociSubnet](ctx, api, "/subnets", url.Values{"lifecycleState": {"AVAILABLE"}})
	if err != nil {
		return out, err
	}
	out.networks = map[string]ociSubnet{}
	for _, subnet := range subnets {
		if subnet.LifecycleState != "AVAILABLE" {
			continue
		}
		if !api.region.validID("subnet", subnet.ID) || subnet.CompartmentID != api.credentials["compartment"] || seen[subnet.ID] ||
			(subnet.AvailabilityDomain != "" && !ociAD.MatchString(subnet.AvailabilityDomain)) {
			return out, errConflict
		}
		prefix, err := netip.ParsePrefix(subnet.CIDRBlock)
		if err != nil || !prefix.Addr().Is4() {
			continue
		}
		seen[subnet.ID] = true
		out.networks[subnet.ID] = subnet
		label := ociLabel(subnet.DisplayName, subnet.ID) + " · " + prefix.String() + " · " + cmp.Or(subnet.AvailabilityDomain, "Regional")
		if subnet.ProhibitPublicIPOnVnic || subnet.ProhibitInternetIngress {
			label += " · Private only"
		}
		out.subnets = append(out.subnets, CloudOption{Value: subnet.ID, Label: label})
	}
	if len(out.subnets) == 0 {
		return out, fail("Add an IPv4 subnet to this OCI compartment before launching a VM.")
	}
	return out, nil
}

func (ociDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	api, err := ociOpen(c)
	if err != nil {
		return nil, err
	}
	catalog, err := api.catalog(ctx)
	if err != nil {
		return nil, err
	}
	plans, err := api.plans(ctx, "", "")
	if err != nil {
		return nil, err
	}
	var sizes []CloudOption
	for _, plan := range plans {
		sizes = append(sizes, plan.option())
	}
	if len(sizes) == 0 {
		return nil, fail("OCI returned no supported Micro or flexible VM shapes in this region.")
	}
	return []CloudField{
		{Key: "availabilityDomain", Label: "Availability domain", Options: catalog.domains},
		{Key: "image", Label: "Linux platform image", Options: catalog.images, Help: "Choose an Arm image for Ampere shapes and an x86 image for Intel or AMD shapes."},
		{Key: "shape", Label: "Shape and size", Options: sizes, Help: "OCI checks image compatibility, quota and capacity in the selected domain."},
		{Key: "subnet", Label: "IPv4 subnet", Options: catalog.subnets, Help: "Choose a regional subnet or one in the same availability domain. Existing network rules apply."},
		{Key: "publicIP", Label: "IPv4 addressing", Options: []CloudOption{{"private", "Private only"}, {"public", "Assign a public IPv4 address"}}},
		{Key: "sshKey", Label: "SSH public key", Placeholder: "ssh-ed25519 …", Help: "Paste one Ed25519 or RSA public key. Sign in as opc for Oracle Linux or ubuntu for Ubuntu."},
	}, nil
}

func (api ociAPI) sshKey(input string) string {
	if len(input) > 8192 || strings.ContainsAny(input, "\x00\r\n") {
		return ""
	}
	fields := strings.Fields(input)
	key, _, options, rest, err := ssh.ParseAuthorizedKey([]byte(input))
	if err != nil || len(options) != 0 || len(rest) != 0 || len(fields) < 2 || fields[0] != key.Type() {
		return ""
	}
	switch key.Type() {
	case ssh.KeyAlgoED25519:
	case ssh.KeyAlgoRSA:
		pub, ok := key.(ssh.CryptoPublicKey)
		if !ok {
			return ""
		}
		rsaKey, ok := pub.CryptoPublicKey().(*rsa.PublicKey)
		if !ok || rsaKey.N.BitLen() < 2048 || rsaKey.Equal(&api.key.PublicKey) {
			return ""
		}
	default:
		return ""
	}
	// Never forward a comment, authorized_keys option or extra line.
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
}

func (ociDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	api, err := ociOpen(c)
	if err != nil {
		return err
	}
	o := req.Options
	domain, image, shape, subnet := o["availabilityDomain"], o["image"], o["shape"], o["subnet"]
	if !validName(req.Name) || len(o) != 6 || !ociAD.MatchString(domain) || !api.region.validID("image", image) ||
		!ociVMShape.MatchString(shape) || !api.region.validID("subnet", subnet) || (o["publicIP"] != "public" && o["publicIP"] != "private") {
		return errInvalid
	}
	key := api.sshKey(o["sshKey"])
	if key == "" {
		return fail("Enter one Ed25519 or 2048-bit or larger RSA public key, separate from the OCI signing key and without SSH options.")
	}
	catalog, err := api.catalog(ctx)
	if err != nil {
		return err
	}
	network, ok := catalog.networks[subnet]
	if !ok || !slices.ContainsFunc(catalog.domains, func(d CloudOption) bool { return d.Value == domain }) ||
		!slices.ContainsFunc(catalog.images, func(i CloudOption) bool { return i.Value == image }) {
		return errConflict
	}
	if network.AvailabilityDomain != "" && network.AvailabilityDomain != domain {
		return fail("Choose a regional subnet or a subnet in the selected availability domain.")
	}
	public := o["publicIP"] == "public"
	if public && (network.ProhibitPublicIPOnVnic || network.ProhibitInternetIngress) {
		return fail("This subnet does not allow public IP addresses. Choose private addressing or another subnet.")
	}
	// Re-read shapes filtered by both the chosen image and placement. The
	// request can only select a preset the provider still supports there.
	plans, err := api.plans(ctx, domain, image)
	if err != nil {
		return err
	}
	index := slices.IndexFunc(plans, func(p ociPlan) bool { return p.option().Value == shape })
	if index < 0 {
		return fail("The selected shape and size are unavailable for this image and availability domain.")
	}
	plan := plans[index]
	// Leave metadata endpoint selection to OCI. Forcing IMDSv2 on images
	// without support prevents cloud-init from installing the SSH key.
	body := map[string]any{
		"displayName": req.Name, "availabilityDomain": domain, "compartmentId": c.credentials["compartment"], "shape": plan.shape,
		"sourceDetails":     map[string]string{"sourceType": "image", "imageId": image},
		"createVnicDetails": map[string]any{"subnetId": subnet, "assignPublicIp": public},
		"metadata":          map[string]string{"ssh_authorized_keys": key},
	}
	if plan.ocpus != 0 {
		body["shapeConfig"] = map[string]int{"ocpus": plan.ocpus, "memoryInGBs": plan.gb}
	}
	var vm ociInstance
	if _, err := api.request(ctx, http.MethodPost, "/instances", nil, body, "", &vm); err != nil {
		return err
	}
	if !api.inScope(vm) || vm.DisplayName != req.Name || vm.AvailabilityDomain != domain || vm.Shape != plan.shape || !vm.activeVM() {
		return fail("OCI did not confirm the new VM. Check the instance list before trying again.")
	}
	return nil
}
