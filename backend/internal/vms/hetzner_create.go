package vms

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

type hetznerLocation struct {
	hetznerResource
	City, Country string
}

type hetznerTypeLocation struct {
	hetznerResource
	Available   bool
	Deprecation *struct{}
}

type hetznerServerType struct {
	hetznerResource
	Cores        int
	Memory, Disk float64
	Architecture string
	StorageType  string `json:"storage_type"`
	CPUType      string `json:"cpu_type"`
	Locations    []hetznerTypeLocation
}

func (plan hetznerServerType) availableAt(name string) bool {
	// Location-specific availability supersedes the old datacenter API
	// and the global deprecation field on the server type.
	return slices.ContainsFunc(plan.Locations, func(location hetznerTypeLocation) bool {
		return location.Name == name && location.Available && location.Deprecation == nil
	})
}

type hetznerCatalog struct {
	fields    []CloudField
	locations map[string]bool
	plans     map[string]hetznerServerType
	images    map[int64]hetznerImage
	keys      map[int64]bool
}

func hetznerOptions(ctx context.Context, c cloudClient) (hetznerCatalog, error) {
	var cat hetznerCatalog
	locations, err := hetznerPages[hetznerLocation](ctx, c, "/locations", "locations")
	if err != nil {
		return cat, err
	}
	plans, err := hetznerPages[hetznerServerType](ctx, c, "/server_types", "server_types")
	if err != nil {
		return cat, err
	}
	images, err := hetznerPages[hetznerImage](ctx, c, "/images?type=system&status=available", "images")
	if err != nil {
		return cat, err
	}
	keys, err := hetznerPages[hetznerResource](ctx, c, "/ssh_keys", "ssh_keys")
	if err != nil {
		return cat, err
	}
	location := CloudField{Key: "location", Label: "Location"}
	plan := CloudField{Key: "serverType", Label: "Server type", Help: "Choose a server type offered in the selected location."}
	image := CloudField{Key: "image", Label: "Operating system", Help: "Choose the same architecture as the server type."}
	key := CloudField{Key: "sshKey", Label: "SSH key", Help: "Use a project key for which you have the private key."}
	cat.locations = make(map[string]bool)
	cat.plans = make(map[string]hetznerServerType)
	cat.images = make(map[int64]hetznerImage)
	cat.keys = make(map[int64]bool)
	for _, loc := range locations {
		if !simpleID.MatchString(loc.Name) || cat.locations[loc.Name] {
			return cat, errCommand
		}
		cat.locations[loc.Name] = true
		location.Options = append(location.Options, CloudOption{Value: loc.Name, Label: fmt.Sprintf("%s, %s · %s", loc.City, loc.Country, loc.Name)})
	}
	for _, p := range plans {
		if p.Architecture != "x86" && p.Architecture != "arm" {
			continue
		}
		if !simpleID.MatchString(p.Name) || cat.plans[p.Name].ID != 0 || p.Cores <= 0 || p.Disk <= 0 || p.Memory <= 0 {
			return cat, errCommand
		}
		var names []string
		for _, loc := range p.Locations {
			if cat.locations[loc.Name] && loc.Available && loc.Deprecation == nil {
				names = append(names, loc.Name)
			}
		}
		if len(names) == 0 {
			continue
		}
		cat.plans[p.Name] = p
		label := fmt.Sprintf("%s · %s · %d vCPU · %g GB RAM · %g GB disk · %s", p.Name, p.Architecture, p.Cores, p.Memory, p.Disk, strings.Join(names, ", "))
		plan.Options = append(plan.Options, CloudOption{Value: p.Name, Label: label})
	}
	for _, img := range images {
		if img.Type != "system" || img.Status != "available" || img.Deprecation != nil ||
			(img.Architecture != "x86" && img.Architecture != "arm") {
			continue
		}
		cat.images[img.ID] = img
		label := img.Description
		if label == "" {
			label = img.Name
		}
		image.Options = append(image.Options, CloudOption{Value: strconv.FormatInt(img.ID, 10), Label: label + " · " + img.Architecture})
	}
	for _, k := range keys {
		cat.keys[k.ID] = true
		id := strconv.FormatInt(k.ID, 10)
		key.Options = append(key.Options, CloudOption{Value: id, Label: k.Name + " · " + id})
	}
	if len(key.Options) == 0 {
		return cat, fail("Add an SSH key to this Hetzner project before creating a server.")
	}
	if len(location.Options) == 0 || len(plan.Options) == 0 || len(image.Options) == 0 {
		return cat, fail("Hetzner returned no usable locations, server types or system images. Check availability in the Hetzner Console.")
	}
	cat.fields = []CloudField{location, plan, image, key, {
		Key: "network", Label: "Public networking",
		Help:    "Hetzner bills IPv4 separately. An IPv6-only server requires IPv6 connectivity.",
		Options: []CloudOption{{Value: "dual", Label: "IPv4 and IPv6"}, {Value: "ipv6", Label: "IPv6 only"}, {Value: "ipv4", Label: "IPv4 only"}},
	}}
	return cat, nil
}

func (hetznerDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	catalog, err := hetznerOptions(ctx, c)
	return catalog.fields, err
}

func (hetznerDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	opt := req.Options
	for field := range opt {
		switch field {
		case "location", "serverType", "image", "sshKey", "network":
		default:
			return errInvalid
		}
	}
	key, keyOK := hetznerID(opt["sshKey"])
	image, imageOK := hetznerID(opt["image"])
	if !validName(req.Name) || !keyOK || !imageOK || !simpleID.MatchString(opt["location"]) ||
		!simpleID.MatchString(opt["serverType"]) || !slices.Contains([]string{"dual", "ipv6", "ipv4"}, opt["network"]) {
		return errInvalid
	}
	cat, err := hetznerOptions(ctx, c)
	if err != nil {
		return err
	}
	location := opt["location"]
	p, img := cat.plans[opt["serverType"]], cat.images[image]
	if !cat.locations[location] || p.ID == 0 || img.ID == 0 || !cat.keys[key] {
		return fail("A Hetzner selection is no longer available. Refresh the form and try again.")
	}
	if !p.availableAt(location) {
		return fail("That server type is unavailable in the selected location. Choose a different type or location.")
	}
	if p.Architecture != img.Architecture || img.DiskSize > p.Disk {
		return fail("Choose an image that matches the server's architecture and fits its disk.")
	}
	body := map[string]any{
		"name": req.Name, "location": location, "server_type": p.Name, "image": opt["image"], "ssh_keys": []int64{key},
		"public_net": map[string]bool{"enable_ipv4": opt["network"] != "ipv6", "enable_ipv6": opt["network"] != "ipv4"},
	}
	var response struct {
		hetznerActionResult
		Server hetznerResource
	}
	if err := c.json(ctx, http.MethodPost, hetznerAPI+"/servers", body, &response); err != nil {
		return err
	}
	if response.Server.ID <= 0 {
		return fail("Hetzner did not return a server ID. Check your project before retrying.")
	}
	return response.accepted()
}
