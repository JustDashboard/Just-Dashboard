package vms

import (
	"context"
	"net/http"
	"net/url"
	"slices"
	"strings"
)

type gceTemplate struct {
	ID, Name, SelfLink, Region string
	Properties                 struct {
		MachineType       string
		Disks             []struct{ Source string }
		NetworkInterfaces []struct{ Subnetwork string }
	}
}

type gceLaunch struct {
	id, path, label, region string
}

// A global template with a regional subnet still has a placement constraint.
// Do not offer templates which attach a pre-existing disk to a new guest.
func (api gceAPI) launch(scope string, t gceTemplate) (gceLaunch, bool) {
	var item gceLaunch
	if !gceNumericID(t.ID) || !validName(t.Name) || !api.matches(t.SelfLink, "/"+scope+"/instanceTemplates/"+t.Name) {
		return item, false
	}
	if scope != "global" {
		region, ok := strings.CutPrefix(scope, "regions/")
		if !ok || !validName(region) || !api.matches(t.Region, "/regions/"+region) {
			return item, false
		}
		item.region = region
	} else if t.Region != "" {
		return item, false
	}
	for _, d := range t.Properties.Disks {
		if d.Source != "" {
			return item, false
		}
	}
	for _, nic := range t.Properties.NetworkInterfaces {
		if nic.Subnetwork == "" {
			continue
		}
		parts := strings.Split(nic.Subnetwork, "/")
		if len(parts) < 4 {
			return item, false
		}
		tail := parts[len(parts)-4:]
		if tail[0] != "regions" || !validName(tail[1]) || tail[2] != "subnetworks" || !validName(tail[3]) ||
			(item.region != "" && item.region != tail[1]) {
			return item, false
		}
		item.region = tail[1]
	}
	item.id = t.ID
	item.path = "/" + scope + "/instanceTemplates/" + t.ID
	item.label = t.Name + " · " + scope
	if scope == "global" && item.region != "" {
		item.label += " · " + item.region
	}
	if kind := gceResource(t.Properties.MachineType); kind != "" {
		item.label += " · " + kind
	}
	return item, true
}

func (api gceAPI) catalog(ctx context.Context) ([]gceLaunch, []CloudOption, error) {
	type group struct {
		Warning           gceWarning
		InstanceTemplates []gceTemplate
	}
	var templates []gceLaunch
	seen := map[string]bool{}
	params := url.Values{"fields": {"kind,nextPageToken,warning/code,items/*/warning/code," +
		"items/*/instanceTemplates(id,name,selfLink,region,properties(machineType,disks/source,networkInterfaces/subnetwork))"}}
	err := gcePages(ctx, api, "/aggregated/instanceTemplates", params, func(groups map[string]group) error {
		for scope, group := range groups {
			if group.Warning.incomplete() || (group.InstanceTemplates == nil && group.Warning.Code == "") {
				return fail("Google could not list every instance template in this project.")
			}
			for _, t := range group.InstanceTemplates {
				item, ok := api.launch(scope, t)
				if !ok {
					continue
				}
				if seen[item.id] {
					return errConflict
				}
				seen[item.id] = true
				templates = append(templates, item)
			}
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	if len(templates) == 0 {
		return nil, nil, fail("Create an instance template in this project that provisions fresh disks before launching a VM.")
	}
	type zone struct{ Name, Status, Region string }
	var zones []CloudOption
	params = url.Values{"fields": {"kind,nextPageToken,warning/code,items(name,status,region)"}}
	err = gcePages(ctx, api, "/zones", params, func(page []zone) error {
		for _, z := range page {
			if z.Status != "UP" {
				continue
			}
			if !gceZone.MatchString(z.Name) || seen[z.Name] || !api.matches(z.Region, "/regions/"+z.Name[:len(z.Name)-2]) {
				return errConflict
			}
			seen[z.Name] = true
			zones = append(zones, CloudOption{Value: z.Name, Label: z.Name})
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}
	if len(zones) == 0 {
		return nil, nil, fail("Google returned no active zones for this project.")
	}
	slices.SortFunc(templates, func(a, b gceLaunch) int { return strings.Compare(a.label, b.label) })
	slices.SortFunc(zones, func(a, b CloudOption) int { return strings.Compare(a.Value, b.Value) })
	return templates, zones, nil
}

func (gceDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	api, err := gceOpen(ctx, c)
	if err != nil {
		return nil, err
	}
	templates, zones, err := api.catalog(ctx)
	if err != nil {
		return nil, err
	}
	var options []CloudOption
	for _, template := range templates {
		options = append(options, CloudOption{Value: template.id, Label: template.label})
	}
	return []CloudField{
		{Key: "template", Label: "Instance template", Options: options, Help: "Use a trusted template. The VM inherits its disks, network, identity and startup configuration."},
		{Key: "zone", Label: "Zone", Options: zones, Help: "Choose a zone in the template's region, including any subnet restriction."},
	}, nil
}

func (gceDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	zone, id := req.Options["zone"], req.Options["template"]
	if !validName(req.Name) || len(req.Options) != 2 || !gceZone.MatchString(zone) || !gceNumericID(id) {
		return errInvalid
	}
	api, err := gceOpen(ctx, c)
	if err != nil {
		return err
	}
	templates, zones, err := api.catalog(ctx)
	if err != nil {
		return err
	}
	if !slices.ContainsFunc(zones, func(z CloudOption) bool { return z.Value == zone }) {
		return errConflict
	}
	for _, t := range templates {
		if t.id != id {
			continue
		}
		if t.region != "" && t.region != zone[:len(zone)-2] {
			return fail("Choose a zone in the same region as the instance template and its subnets.")
		}
		// Use the immutable template ID, even if a name is reused after this read.
		scope := "/zones/" + zone
		path := scope + "/instances?sourceInstanceTemplate=" + url.QueryEscape(api.base()+t.path)
		return api.operate(ctx, http.MethodPost, path, scope, "", map[string]string{"name": req.Name})
	}
	return errConflict
}
