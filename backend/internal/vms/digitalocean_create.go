package vms

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

type digitaloceanRegion struct {
	Slug, Name      string
	Available       bool
	Sizes, Features []string
}

type digitaloceanSize struct {
	Slug                string
	Available           bool
	VCPUs, Memory, Disk int
	Regions             []string
	Hourly              float64 `json:"price_hourly"`
}

type digitaloceanImage struct {
	ID                         int64
	Name, Distribution, Status string
	Public                     bool
	Regions                    []string
	Created                    string `json:"created_at"`
	MinDisk                    int    `json:"min_disk_size"`
}

func (img digitaloceanImage) label() string {
	if strings.HasPrefix(strings.ToLower(img.Name), strings.ToLower(img.Distribution)) {
		return img.Name
	}
	return strings.TrimSpace(img.Distribution + " " + img.Name)
}

type digitaloceanKey struct {
	ID   int64
	Name string
}

type digitaloceanCatalog struct {
	fields  []CloudField
	regions map[string]digitaloceanRegion
	sizes   map[string]digitaloceanSize
	images  map[int64]digitaloceanImage
	keys    map[int64]bool
}

func digitaloceanOptions(ctx context.Context, c cloudClient) (digitaloceanCatalog, error) {
	var cat digitaloceanCatalog
	regions, err := digitaloceanPages[digitaloceanRegion](ctx, c, "/regions", "regions")
	if err != nil {
		return cat, err
	}
	sizes, err := digitaloceanPages[digitaloceanSize](ctx, c, "/sizes", "sizes")
	if err != nil {
		return cat, err
	}
	// DigitalOcean distribution images can themselves have type "snapshot".
	// Use the distribution filter and the public flag, not the response type.
	images, err := digitaloceanPages[digitaloceanImage](ctx, c, "/images?type=distribution", "images")
	if err != nil {
		return cat, err
	}
	keys, err := digitaloceanPages[digitaloceanKey](ctx, c, "/account/keys", "ssh_keys")
	if err != nil {
		return cat, err
	}
	region := CloudField{Key: "region", Label: "Region"}
	size := CloudField{Key: "size", Label: "Droplet size", Help: "Choose a size available in the selected region."}
	image := CloudField{Key: "image", Label: "Operating system"}
	key := CloudField{Key: "sshKey", Label: "SSH key", Help: "Use a key registered with your team for which you have the private key."}
	cat.regions = make(map[string]digitaloceanRegion)
	cat.sizes = make(map[string]digitaloceanSize)
	cat.images = make(map[int64]digitaloceanImage)
	cat.keys = make(map[int64]bool)
	for _, r := range regions {
		if !r.Available {
			continue
		}
		if !simpleID.MatchString(r.Slug) || cat.regions[r.Slug].Available {
			return cat, errCommand
		}
		cat.regions[r.Slug] = r
		region.Options = append(region.Options, CloudOption{Value: r.Slug, Label: r.Name + " · " + r.Slug})
	}
	for _, s := range sizes {
		if !s.Available || len(s.Regions) == 0 {
			continue
		}
		if !simpleID.MatchString(s.Slug) || cat.sizes[s.Slug].Available || s.VCPUs <= 0 || s.Memory <= 0 || s.Disk <= 0 {
			return cat, errCommand
		}
		cat.sizes[s.Slug] = s
		label := fmt.Sprintf("%s · %d vCPU · %g GiB RAM · %d GiB disk", s.Slug, s.VCPUs, float64(s.Memory)/1024, s.Disk)
		if s.Hourly > 0 {
			label += fmt.Sprintf(" · USD %.5g/h", s.Hourly)
		}
		size.Options = append(size.Options, CloudOption{Value: s.Slug, Label: label})
	}
	for _, img := range images {
		if !img.Public || (img.Status != "" && img.Status != "available") || len(img.Regions) == 0 {
			continue
		}
		if img.ID <= 0 || cat.images[img.ID].Public || img.MinDisk < 0 {
			return cat, errCommand
		}
		cat.images[img.ID] = img
		label := img.label()
		if img.MinDisk > 0 {
			label += fmt.Sprintf(" · %d GiB minimum", img.MinDisk)
		}
		image.Options = append(image.Options, CloudOption{Value: strconv.FormatInt(img.ID, 10), Label: label})
	}
	for _, k := range keys {
		if k.ID <= 0 || cat.keys[k.ID] {
			return cat, errCommand
		}
		cat.keys[k.ID] = true
		id := strconv.FormatInt(k.ID, 10)
		key.Options = append(key.Options, CloudOption{Value: id, Label: k.Name + " · " + id})
	}
	if len(key.Options) == 0 {
		return cat, fail("Add an SSH key to your DigitalOcean team before creating a Droplet.")
	}
	if len(region.Options) == 0 || len(size.Options) == 0 || len(image.Options) == 0 {
		return cat, fail("DigitalOcean returned no usable regions, sizes or distribution images. Check your token's read scopes.")
	}
	cat.fields = []CloudField{region, size, image, key, {
		Key: "network", Label: "Networking",
		Help: "The Droplet joins the region's default VPC. Private Droplets need a bastion for SSH and cannot get a public IP later.",
		Options: []CloudOption{
			{Value: "ipv4", Label: "Public IPv4"},
			{Value: "dual", Label: "Public IPv4 and IPv6"},
			{Value: "private", Label: "Private VPC only"},
		},
	}}
	return cat, nil
}

func (digitaloceanDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	catalog, err := digitaloceanOptions(ctx, c)
	return catalog.fields, err
}

func (digitaloceanDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	opt := req.Options
	for field := range opt {
		switch field {
		case "region", "size", "image", "sshKey", "network":
		default:
			return errInvalid
		}
	}
	key, keyOK := digitaloceanID(opt["sshKey"])
	image, imageOK := digitaloceanID(opt["image"])
	if !validName(req.Name) || !keyOK || !imageOK || !simpleID.MatchString(opt["region"]) ||
		!simpleID.MatchString(opt["size"]) || !slices.Contains([]string{"ipv4", "dual", "private"}, opt["network"]) {
		return errInvalid
	}

	// The form is advisory. Check that the exact distribution, key and plan
	// are still available for this account and compatible with the region.
	cat, err := digitaloceanOptions(ctx, c)
	if err != nil {
		return err
	}
	r, s, img := cat.regions[opt["region"]], cat.sizes[opt["size"]], cat.images[image]
	if !r.Available || !s.Available || !img.Public || !cat.keys[key] {
		return fail("A DigitalOcean selection is no longer available. Refresh the form and try again.")
	}
	if !slices.Contains(s.Regions, r.Slug) || (r.Sizes != nil && !slices.Contains(r.Sizes, s.Slug)) {
		return fail("That Droplet size is unavailable in this region. Choose another size or region.")
	}
	if !slices.Contains(img.Regions, r.Slug) || img.MinDisk > s.Disk {
		return fail("That image needs a different region or a larger disk.")
	}
	ipv6 := opt["network"] == "dual"
	if ipv6 && !slices.Contains(r.Features, "ipv6") {
		return fail("This region does not offer IPv6. Choose IPv4 or another region.")
	}
	// Older distribution images lack the boot-time setup for a VPC-only NIC.
	if opt["network"] == "private" {
		created, err := time.Parse(time.RFC3339, img.Created)
		if err != nil || created.Before(time.Date(2022, time.May, 1, 0, 0, 0, 0, time.UTC)) {
			return fail("Private Droplets require a DigitalOcean image released in May 2022 or later.")
		}
	}
	body := map[string]any{
		"name": req.Name, "region": r.Slug, "size": s.Slug, "image": image, "ssh_keys": []int64{key},
		"ipv6": ipv6, "public_networking": opt["network"] != "private",
	}
	var response struct{ Droplet struct{ ID int64 } }
	if err := c.json(ctx, http.MethodPost, digitaloceanAPI+"/droplets", body, &response); err != nil {
		return err
	}
	if response.Droplet.ID <= 0 {
		return fail("DigitalOcean did not return a Droplet ID. Check your team before retrying.")
	}
	return nil
}
