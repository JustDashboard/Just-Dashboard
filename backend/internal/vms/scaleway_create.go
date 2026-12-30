package vms

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type scalewayKey struct {
	scalewayResource
	ProjectID string `json:"project_id"`
	Disabled  *bool
}

type scalewayImage struct {
	scalewayResource
	Label, Type, Arch string
	Compatible        []string `json:"compatible_commercial_types"`
}

var scalewayLinux = regexp.MustCompile(`^(ubuntu|debian|rockylinux|almalinux|fedora|centos)_[a-z0-9]+$`)

const scalewayGB = 1_000_000_000

var scalewayBootSizes = []int64{20, 40, 80, 160, 320}

func (p scalewayPlan) acceptsBootDisk(bytes int64) bool {
	// The v1 API reports the initial storage bounds in bytes. The boot
	// volume is the only volume created by this form.
	return p.Volumes == nil || p.Volumes.Min >= 0 && p.Volumes.Min <= bytes && bytes <= p.Volumes.Max
}

type scalewayCatalog struct {
	fields []CloudField
	plans  map[string]scalewayPlan
	labels map[string]string
}

func scalewayOptions(ctx context.Context, c cloudClient) (scalewayCatalog, error) {
	cat := scalewayCatalog{labels: map[string]string{}}
	project, zone := c.credentials["project"], c.credentials["zone"]
	keys, err := scalewayList[scalewayKey](ctx, c, "/iam/v1alpha1/ssh-keys?disabled=false&project_id="+project, "ssh_keys")
	if err != nil {
		return cat, err
	}
	key := CloudField{Key: "sshKey", Label: "Confirm your project SSH key", Help: "Scaleway installs the project’s enabled SSH keys at boot. This checks your key is present. Other project keys also have access."}
	for _, k := range keys {
		if k.ProjectID != project || k.Disabled == nil || *k.Disabled {
			return cat, fail("Scaleway did not confirm the project’s enabled SSH keys.")
		}
		key.Options = append(key.Options, CloudOption{Value: k.ID, Label: k.Name + " · " + k.ID})
	}
	if len(key.Options) == 0 {
		return cat, fail("Add an SSH key to this Scaleway project before creating an Instance.")
	}
	cat.plans, err = scalewayPlansWithStock(ctx, c)
	if err != nil {
		return cat, err
	}
	plan := CloudField{Key: "plan", Label: "Instance type", Help: "The Instance is created powered off in " + zone + ". Start it from the machine page."}
	offered := make(map[int64]bool)
	for _, name := range slices.Sorted(maps.Keys(cat.plans)) {
		p := cat.plans[name]
		if !p.offered() || !p.Capabilities.Block {
			continue
		}
		var sizes []string
		for _, gb := range scalewayBootSizes {
			if p.acceptsBootDisk(gb * scalewayGB) {
				sizes = append(sizes, strconv.FormatInt(gb, 10))
				offered[gb] = true
			}
		}
		if len(sizes) == 0 {
			continue
		}
		label := fmt.Sprintf("%s · %s · %d vCPU · %d MiB RAM", name, p.Arch, p.CPUs, p.memoryMiB())
		if len(sizes) != len(scalewayBootSizes) {
			label += " · " + strings.Join(sizes, "/") + " GB boot"
		}
		plan.Options = append(plan.Options, CloudOption{Value: name, Label: label})
	}
	images, err := scalewayList[scalewayImage](ctx, c, "/marketplace/v2/images?include_eol=false", "images")
	if err != nil {
		return cat, err
	}
	image := CloudField{Key: "image", Label: "Linux distribution", Help: "Scaleway checks the image against the zone, processor and Instance type."}
	for _, img := range images {
		if scalewayLinux.MatchString(img.Label) && img.Name != "" {
			cat.labels[img.ID] = img.Label
			image.Options = append(image.Options, CloudOption{Value: img.ID, Label: img.Name})
		}
	}
	if len(plan.Options) == 0 || len(image.Options) == 0 {
		return cat, fail("Scaleway returned no available CPU Instances with Block Storage or supported Linux images.")
	}
	ips, err := scalewayList[scalewayIP](ctx, c, scalewayRoot(c)+"/ips?detached=true&project="+project, "ips")
	if err != nil {
		return cat, err
	}
	ip := CloudField{Key: "ip", Label: "Public networking", Help: "Choose a detached flexible IP in this project and zone, or attach networking in Scaleway before connecting.",
		Options: []CloudOption{{Value: "none", Label: "No public IP"}}}
	for _, item := range ips {
		if item.Project != project || item.Zone != zone || item.State != "detached" || item.Server != nil {
			continue
		}
		value := item.Address
		switch item.Type {
		case "routed_ipv4":
			addr, err := netip.ParseAddr(value)
			if err != nil || !addr.Is4() || !addr.IsGlobalUnicast() {
				continue
			}
		case "routed_ipv6":
			prefix, err := netip.ParsePrefix(item.Prefix)
			if err != nil || !prefix.Addr().Is6() || !prefix.Addr().IsGlobalUnicast() || prefix.Bits() != 64 {
				continue
			}
			value = prefix.String()
		default:
			continue
		}
		ip.Options = append(ip.Options, CloudOption{Value: item.ID, Label: value})
	}
	disk := CloudField{Key: "disk", Label: "Boot volume", Help: "The new Block Storage volume is billed separately, even when the Instance is off."}
	for _, gb := range scalewayBootSizes {
		if !offered[gb] {
			continue
		}
		size := strconv.FormatInt(gb, 10)
		disk.Options = append(disk.Options, CloudOption{Value: size, Label: size + " GB"})
	}
	cat.fields = []CloudField{plan, image, disk, ip, key}
	return cat, nil
}

func (scalewayDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	cat, err := scalewayOptions(ctx, c)
	return cat.fields, err
}

func (scalewayDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	o := req.Options
	if !validName(req.Name) || len(o) != 5 || !scalewayID(o["sshKey"]) || !scalewayID(o["image"]) ||
		!simpleID.MatchString(o["plan"]) || (o["ip"] != "none" && !scalewayID(o["ip"])) {
		return errInvalid
	}
	size, err := strconv.ParseInt(o["disk"], 10, 32)
	if err != nil || size < 20 || size > 320 {
		return errInvalid
	}
	cat, err := scalewayOptions(ctx, c)
	if err != nil {
		return err
	}
	for _, field := range cat.fields {
		if !slices.ContainsFunc(field.Options, func(option CloudOption) bool { return option.Value == o[field.Key] }) {
			return fail("A Scaleway selection is no longer available. Refresh the form and check the selections.")
		}
	}
	plan := cat.plans[o["plan"]]
	bytes := size * scalewayGB
	if !plan.acceptsBootDisk(bytes) {
		return fail("Choose a boot volume size supported by this Scaleway Instance type.")
	}
	// Marketplace IDs are global. Only the matching local image ID can
	// be used to create a block-backed Instance in the selected zone.
	arch, zone := plan.Arch, c.credentials["zone"]
	path := "/marketplace/v2/local-images?image_id=" + o["image"] + "&zone=" + zone + "&arch=" + arch + "&type=instance_sbs"
	images, err := scalewayList[scalewayImage](ctx, c, path, "local_images")
	if err != nil {
		return err
	}
	var local string
	for _, img := range images {
		if img.Zone != zone || img.Arch != arch || img.Type != "instance_sbs" || img.Label != cat.labels[o["image"]] || !slices.Contains(img.Compatible, o["plan"]) {
			continue
		}
		if local != "" {
			return fail("Scaleway returned more than one matching local image. Choose the exact image in Scaleway.")
		}
		local = img.ID
	}
	if local == "" {
		return fail("Choose a Linux image compatible with this Instance type and availability zone.")
	}
	ips := []string{}
	if o["ip"] != "none" {
		ips = append(ips, o["ip"])
	}
	// Linux images fetch all project SSH keys on boot. The similarly named
	// admin_password_encryption_ssh_key_id is for Windows passwords only.
	body := map[string]any{
		"project": c.credentials["project"], "name": req.Name, "commercial_type": o["plan"], "image": local,
		"dynamic_ip_required": false, "public_ips": ips,
		"volumes": map[string]any{"0": map[string]any{"name": req.Name + "-root", "boot": true, "volume_type": "sbs_volume", "size": bytes}},
	}
	var res struct{ Server scalewayServer }
	if _, err := scalewayCall(ctx, c, http.MethodPost, scalewayRoot(c)+"/servers", body, &res); err != nil {
		return err
	}
	if !scalewayID(res.Server.ID) || !res.Server.inScope(c) || res.Server.Name != req.Name || res.Server.Plan != o["plan"] {
		return fail("Scaleway did not confirm the Instance. Check your project before retrying.")
	}
	return nil
}
