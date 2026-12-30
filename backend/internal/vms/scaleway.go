package vms

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
)

type scalewayDriver struct{}

var scalewayZones = []CloudOption{
	{"fr-par-1", "Paris 1"}, {"fr-par-2", "Paris 2"}, {"fr-par-3", "Paris 3"},
	{"nl-ams-1", "Amsterdam 1"}, {"nl-ams-2", "Amsterdam 2"}, {"nl-ams-3", "Amsterdam 3"},
	{"pl-waw-1", "Warsaw 1"}, {"pl-waw-2", "Warsaw 2"}, {"pl-waw-3", "Warsaw 3"},
	{"it-mil-1", "Milan 1"},
}

func (scalewayDriver) info() Provider {
	return Provider{
		ID: "scaleway", Name: "Scaleway Instances", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "Instances in one project and availability zone",
		SetupURL: "https://www.scaleway.com/en/docs/iam/credentials/create-api-keys/",
		Fields: []CloudField{
			{Key: "project", Label: "Project ID", Help: "Use the project UUID from the Scaleway console."},
			{Key: "zone", Label: "Availability zone", Options: slices.Clone(scalewayZones)},
			{Key: "secretKey", Label: "API secret key", Secret: true, Help: "Grant access to this project’s Instances. Boot volumes and snapshots need separate Block Storage permissions. Creating an Instance also requires read access to the project’s SSH keys."},
		},
	}
}

func scalewayID(id string) bool {
	return vmUUID.MatchString(id) && id == strings.ToLower(id) && id != "00000000-0000-0000-0000-000000000000"
}

func (scalewayDriver) validate(creds CloudCredentials) error {
	if !scalewayID(creds["project"]) || !scalewayID(creds["secretKey"]) ||
		!slices.ContainsFunc(scalewayZones, func(z CloudOption) bool { return z.Value == creds["zone"] }) {
		return errInvalid
	}
	return nil
}

func scalewayRoot(c cloudClient) string { return "/instance/v1/zones/" + c.credentials["zone"] }

func scalewayCall(ctx context.Context, c cloudClient, method, path string, body, result any) (http.Header, error) {
	if err := (scalewayDriver{}).validate(c.credentials); err != nil {
		return nil, err
	}
	headers := http.Header{"Accept": {"application/json"}}
	// The Marketplace is public. It never needs the project's secret.
	if !strings.HasPrefix(path, "/marketplace/") {
		headers.Set("X-Auth-Token", c.credentials["secretKey"])
	}
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return nil, errInvalid
		}
		headers.Set("Content-Type", "application/json")
	}
	data, h, err := c.sendWithHeaders(ctx, method, "https://api.scaleway.com"+path, headers, data)
	if err != nil {
		return nil, err
	}
	if result != nil && json.Unmarshal(data, result) != nil {
		return nil, fail("Scaleway returned an unreadable response. Refresh before trying again.")
	}
	return h, nil
}

// The Instance API documents a count header. Other APIs return a
// count in the body. Reject incomplete pages and conflicting totals.
func scalewayPages(ctx context.Context, c cloudClient, path, key string, collect func(json.RawMessage) (int, error)) error {
	instance := strings.HasPrefix(path, "/instance/")
	size := "page_size=100"
	if instance {
		size = "per_page=100"
	}
	separator := "?"
	if strings.Contains(path, "?") {
		separator = "&"
	}
	incomplete := fail("Scaleway returned an incomplete or changing list. Refresh and try again.")
	total, received := -1, 0
	for page := 1; page <= 50; page++ {
		var envelope map[string]json.RawMessage
		h, err := scalewayCall(ctx, c, http.MethodGet, path+separator+size+"&page="+strconv.Itoa(page), nil, &envelope)
		if err != nil {
			return err
		}
		count := -1
		if raw, ok := envelope["total_count"]; ok {
			if json.Unmarshal(raw, &count) != nil || count < 0 {
				return incomplete
			}
		}
		if instance && h.Get("X-Total-Count") != "" {
			n, err := strconv.Atoi(h.Get("X-Total-Count"))
			if err != nil || (count != -1 && count != n) {
				return incomplete
			}
			count = n
		}
		if count < 0 || (total != -1 && total != count) {
			return incomplete
		}
		if count > 5000 {
			return fail("This Scaleway list exceeds the limit of 5,000 items.")
		}
		total = count
		n, err := collect(envelope[key])
		if err != nil {
			return err
		}
		if n != min(100, total-received) {
			return incomplete
		}
		received += n
		if received == total {
			return nil
		}
	}
	return incomplete
}

type scalewayResource struct {
	ID, Name, Project, Zone string
}

func (r scalewayResource) scwID() string { return r.ID }

func scalewayList[T interface{ scwID() string }](ctx context.Context, c cloudClient, path, key string) ([]T, error) {
	var all []T
	seen := map[string]bool{}
	err := scalewayPages(ctx, c, path, key, func(raw json.RawMessage) (int, error) {
		var items []T
		if json.Unmarshal(raw, &items) != nil || items == nil {
			return 0, fail("Scaleway returned an unreadable list. Refresh and try again.")
		}
		for _, item := range items {
			id := item.scwID()
			if !scalewayID(id) || seen[id] {
				return 0, fail("Scaleway returned missing or ambiguous identifiers.")
			}
			seen[id] = true
		}
		all = append(all, items...)
		return len(items), nil
	})
	if err != nil {
		return nil, err
	}
	return all, nil
}

type scalewayPlan struct {
	Arch, Availability string
	CPUs               int `json:"ncpus"`
	RAM                int64
	GPU                int
	Retired            bool `json:"end_of_service"`
	Capabilities       struct {
		Block bool `json:"block_storage"`
	}
	Volumes *struct {
		Min int64 `json:"min_size"`
		Max int64 `json:"max_size"`
	} `json:"volumes_constraint"`
}

func scalewayProducts(ctx context.Context, c cloudClient, availability bool) (map[string]scalewayPlan, error) {
	path := scalewayRoot(c) + "/products/servers"
	if availability {
		path += "/availability"
	}
	plans := map[string]scalewayPlan{}
	err := scalewayPages(ctx, c, path, "servers", func(raw json.RawMessage) (int, error) {
		var page map[string]scalewayPlan
		if json.Unmarshal(raw, &page) != nil || page == nil {
			return 0, errCommand
		}
		for name, p := range page {
			if _, exists := plans[name]; exists || !simpleID.MatchString(name) {
				return 0, fail("Scaleway returned ambiguous Instance types.")
			}
			plans[name] = p
		}
		return len(page), nil
	})
	if err != nil {
		return nil, err
	}
	return plans, nil
}

func (p scalewayPlan) memoryMiB() int { return int(p.RAM >> 20) }

func (p scalewayPlan) usable() bool {
	return !p.Retired && p.GPU == 0 && (p.Arch == "x86_64" || p.Arch == "arm64") &&
		p.CPUs > 0 && p.memoryMiB() > 0
}

func (p scalewayPlan) offered() bool {
	return p.usable() && (p.Availability == "available" || p.Availability == "scarce")
}

func scalewayPlansWithStock(ctx context.Context, c cloudClient) (map[string]scalewayPlan, error) {
	plans, err := scalewayProducts(ctx, c, false)
	if err != nil {
		return nil, err
	}
	stock, err := scalewayProducts(ctx, c, true)
	if err != nil {
		return nil, err
	}
	for name, p := range plans {
		p.Availability = stock[name].Availability
		plans[name] = p
	}
	return plans, nil
}
