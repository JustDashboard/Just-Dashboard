package vms

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"

	"golang.org/x/crypto/ssh"
)

type vultrPlan struct {
	ID        string
	CPUs      int `json:"vcpu_count"`
	RAM, Disk int
	Locations []string
}

type vultrRegion struct {
	ID, City, Country string
	Connectivity      []string
}

type vultrOS struct {
	ID                 int
	Name, Family, Arch string
}

type vultrKey struct {
	ID, Name string
	Public   string `json:"ssh_key"`
}

// A Vultr user can edit key material in place. Bind the selection to the
// parsed key as well as its UUID, without returning the key or its comment.
func (k vultrKey) fingerprint() string {
	if len(k.Public) > 16384 || strings.ContainsAny(k.Public, "\x00\r\n") {
		return ""
	}
	pub, _, options, rest, err := ssh.ParseAuthorizedKey([]byte(k.Public))
	fields := strings.Fields(k.Public)
	if err != nil || len(options) != 0 || len(rest) != 0 || len(fields) < 2 || fields[0] != pub.Type() {
		return ""
	}
	switch pub.Type() {
	case ssh.KeyAlgoED25519, ssh.KeyAlgoRSA, ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521,
		ssh.KeyAlgoSKED25519, ssh.KeyAlgoSKECDSA256:
		return ssh.FingerprintSHA256(pub)
	}
	return ""
}

// The OS catalog also contains installation media, custom boot sources and
// licensed Windows images. Offer only stock systems provisioned with SSH.
func (os vultrOS) supportsSSH() bool {
	if os.ID <= 0 || os.Name == "" || os.Arch != "x64" {
		return false
	}
	switch strings.ToLower(os.Family) {
	case "almalinux", "alpine", "archlinux", "centos", "debian", "fedora", "flatcar",
		"freebsd", "netbsd", "openbsd", "opensuse", "rocky", "rockylinux", "ubuntu":
		return true
	}
	return false
}

func (vultrDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	return vultrChoices(ctx, c, "")
}

func vultrPlans(ctx context.Context, c cloudClient, region string) ([]vultrPlan, error) {
	plans, err := vultrList[vultrPlan](ctx, c, "plans", "")
	if err != nil {
		return nil, err
	}
	seen := make(map[string]bool)
	var usable []vultrPlan
	for _, p := range plans {
		if !simpleID.MatchString(p.ID) {
			continue
		}
		if seen[p.ID] {
			return nil, fail("Vultr returned ambiguous plan identifiers.")
		}
		seen[p.ID] = true
		if p.RAM > 0 && p.CPUs > 0 && p.Disk > 0 && len(p.Locations) > 0 && (region == "" || slices.Contains(p.Locations, region)) {
			usable = append(usable, p)
		}
	}
	return usable, nil
}

func vultrChoices(ctx context.Context, c cloudClient, selectedRegion string) ([]CloudField, error) {
	keys, err := vultrList[vultrKey](ctx, c, "ssh-keys", "")
	if err != nil {
		return nil, err
	}
	key := CloudField{Key: "sshKey", Label: "SSH key", Help: "Use the matching private key to sign in from your SSH client."}
	seenKeys := make(map[string]bool)
	for _, item := range keys {
		if !vultrUUID.MatchString(item.ID) {
			continue
		}
		if seenKeys[item.ID] {
			return nil, fail("Vultr returned ambiguous SSH key identifiers.")
		}
		seenKeys[item.ID] = true
		if fp := item.fingerprint(); fp != "" {
			key.Options = append(key.Options, CloudOption{Value: item.ID + ":" + fp, Label: item.Name + " (" + item.ID + ") · " + fp})
		}
	}
	if len(key.Options) == 0 {
		return nil, fail("Add a supported SSH public key in Vultr before creating a machine.")
	}

	regions, err := vultrList[vultrRegion](ctx, c, "regions", "")
	if err != nil {
		return nil, err
	}
	region := CloudField{Key: "region", Label: "Region", Help: "Vultr assigns a public address."}
	for _, r := range regions {
		if simpleID.MatchString(r.ID) && (len(r.Connectivity) == 0 || slices.Contains(r.Connectivity, "public_ip")) {
			region.Options = append(region.Options, CloudOption{Value: r.ID, Label: fmt.Sprintf("%s, %s (%s)", r.City, r.Country, r.ID)})
		}
	}

	plans, err := vultrPlans(ctx, c, selectedRegion)
	if err != nil {
		return nil, err
	}
	plan := CloudField{Key: "plan", Label: "Plan", Help: "Availability varies by region and is checked before creation."}
	for _, p := range plans {
		plan.Options = append(plan.Options, CloudOption{Value: p.ID, Label: fmt.Sprintf("%s · %d vCPU · %d MiB RAM · %d GB disk", p.ID, p.CPUs, p.RAM, p.Disk)})
	}

	images, err := vultrList[vultrOS](ctx, c, "os", "")
	if err != nil {
		return nil, err
	}
	image := CloudField{Key: "image", Label: "Operating system"}
	for _, os := range images {
		if os.supportsSSH() {
			image.Options = append(image.Options, CloudOption{Value: strconv.Itoa(os.ID), Label: os.Name})
		}
	}
	if len(region.Options) == 0 || len(plan.Options) == 0 || len(image.Options) == 0 {
		return nil, fail("Vultr did not return usable regions, plans and operating systems.")
	}
	fields := []CloudField{region, plan, image, key}
	for _, field := range fields {
		seen := make(map[string]bool, len(field.Options))
		for _, item := range field.Options {
			if seen[item.Value] {
				return nil, fail("Vultr returned ambiguous choices. Refresh the form before creating a machine.")
			}
			seen[item.Value] = true
		}
	}
	return append(fields, CloudField{
		Key: "network", Label: "Public networking", Optional: true, Help: "Defaults to IPv4.",
		Options: []CloudOption{{Value: "ipv4", Label: "IPv4"}, {Value: "dual", Label: "IPv4 and IPv6"}},
	}), nil
}

func (vultrDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	o := req.Options
	for field := range o {
		switch field {
		case "region", "plan", "image", "sshKey", "network":
		default:
			return errInvalid
		}
	}
	osID, err := strconv.Atoi(o["image"])
	keyID, fingerprint, ok := strings.Cut(o["sshKey"], ":")
	if !validName(req.Name) || !slices.Contains([]string{"", "ipv4", "dual"}, o["network"]) || !simpleID.MatchString(o["region"]) ||
		!simpleID.MatchString(o["plan"]) || !ok || !vultrUUID.MatchString(keyID) || fingerprint == "" ||
		err != nil || osID <= 0 || strconv.Itoa(osID) != o["image"] {
		return errInvalid
	}
	fields, err := vultrChoices(ctx, c, o["region"])
	if err != nil {
		return err
	}
	for _, field := range fields {
		if field.Optional && o[field.Key] == "" {
			continue
		}
		if !slices.ContainsFunc(field.Options, func(item CloudOption) bool { return item.Value == o[field.Key] }) {
			return fail("The Vultr choices changed. Refresh the form and check each selection.")
		}
	}
	if err := vultrCheckAvailability(ctx, c, o["region"], o["plan"]); err != nil {
		return err
	}
	// Resolve the UUID again after the catalog and availability lookups.
	var selected struct {
		Key vultrKey `json:"ssh_key"`
	}
	if err := c.json(ctx, http.MethodGet, vultrAPI+"ssh-keys/"+keyID, nil, &selected); err != nil {
		return err
	}
	if selected.Key.ID != keyID || selected.Key.fingerprint() != fingerprint {
		return fail("The Vultr SSH key changed. Refresh the form and verify the fingerprint before creating a machine.")
	}
	var response struct{ Instance struct{ ID string } }
	if err := c.json(ctx, http.MethodPost, vultrAPI+"instances", map[string]any{
		"label": req.Name, "hostname": req.Name, "region": o["region"], "plan": o["plan"],
		"os_id": osID, "sshkey_id": []string{keyID}, "enable_ipv6": o["network"] == "dual",
	}, &response); err != nil {
		return err
	}
	if !vultrUUID.MatchString(response.Instance.ID) {
		return fail("Vultr did not return an instance ID. Check your instances before retrying.")
	}
	return nil
}

// A plan restricted to a VPC would leave a public instance unreachable.
func vultrCheckAvailability(ctx context.Context, c cloudClient, region, plan string) error {
	if !simpleID.MatchString(region) || !simpleID.MatchString(plan) {
		return errInvalid
	}
	var available struct {
		Plans []string `json:"available_plans"`
	}
	if err := c.json(ctx, http.MethodGet, vultrAPI+"regions/"+region+"/availability", nil, &available); err != nil {
		return err
	}
	if !slices.Contains(available.Plans, plan) {
		return fail("That Vultr plan is not available with a public address in this region. Choose another plan or region.")
	}
	return nil
}

func vultrResize(ctx context.Context, c cloudClient, base string, m Machine, change Change) error {
	if !validResources(change.CPUs, change.MemoryMiB) || change.CPUs < m.CPUs || change.MemoryMiB < m.MemoryMiB ||
		(change.CPUs == m.CPUs && change.MemoryMiB == m.MemoryMiB) {
		return fail("Choose a larger Vultr plan without reducing CPU or memory.")
	}
	var response struct {
		Upgrades struct {
			Plans []vultrPlan `json:"plans_available"`
		}
	}
	if err := c.json(ctx, http.MethodGet, base+"/upgrades?type=plans", nil, &response); err != nil {
		return err
	}
	// CPU and RAM alone do not always identify a plan. Never guess which
	// price or storage allocation the operator intended.
	var target vultrPlan
	for _, p := range response.Upgrades.Plans {
		if p.CPUs == change.CPUs && p.RAM == change.MemoryMiB && float64(p.Disk) >= m.DiskGiB {
			if target.ID != "" || !simpleID.MatchString(p.ID) {
				return fail("Pick the exact upgrade plan in Vultr. CPU and memory alone do not identify it.")
			}
			target = p
		}
	}
	if target.ID == "" {
		return fail("No Vultr upgrade matches that CPU and memory allocation. Check this instance’s available plans in Vultr.")
	}
	// The per-instance upgrade response does not include plan locations.
	plans, err := vultrPlans(ctx, c, m.Project)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(plans, func(p vultrPlan) bool {
		return p.ID == target.ID && p.CPUs == target.CPUs && p.RAM == target.RAM && p.Disk == target.Disk
	}) {
		return fail("Vultr did not confirm this upgrade in the instance’s region. Check its plans in Vultr.")
	}
	if err := vultrCheckAvailability(ctx, c, m.Project, target.ID); err != nil {
		return err
	}
	if err := vultrCheckStopped(ctx, c, m, change.Action); err != nil {
		return err
	}
	return c.json(ctx, http.MethodPatch, base, map[string]string{"plan": target.ID}, nil)
}
