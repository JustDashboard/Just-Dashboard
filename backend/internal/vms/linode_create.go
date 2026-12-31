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

type linodeRegion struct {
	ID, Label, Status string
	Site              string `json:"site_type"`
	Capabilities      []string
}

type linodePlan struct {
	ID, Label, Class, Successor string
	VCPUs, Memory, Disk         int
}

type linodeImage struct {
	ID, Label, Status string
	Public            bool `json:"is_public"`
	Deprecated        bool
	Size              int
}

type linodeKey struct {
	ID     int
	Label  string
	Public string `json:"ssh_key"`
}

// Linode takes the public key itself on create. Resolve the selected ID at
// the provider and send a single key without options, comments or extra lines.
func (key linodeKey) authorizedKey() string {
	if key.ID <= 0 || len(key.Public) > 16384 || strings.ContainsAny(key.Public, "\x00\n\r") {
		return ""
	}
	pub, _, options, rest, err := ssh.ParseAuthorizedKey([]byte(key.Public))
	if err != nil || len(options) != 0 || len(rest) != 0 {
		return ""
	}
	switch pub.Type() {
	case ssh.KeyAlgoED25519, ssh.KeyAlgoRSA, ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521, ssh.KeyAlgoSKECDSA256:
		return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
	}
	return ""
}

type linodeCatalog struct {
	fields        []CloudField
	keys          map[string]string
	disk, minimum map[string]int
}

func linodeChoices(ctx context.Context, c cloudClient) (linodeCatalog, error) {
	catalog := linodeCatalog{keys: make(map[string]string), disk: make(map[string]int), minimum: make(map[string]int)}
	keys, err := linodeList[linodeKey](ctx, c, "profile/sshkeys")
	if err != nil {
		return linodeCatalog{}, err
	}
	key := CloudField{Key: "sshKey", Label: "Profile SSH key", Help: "Use the matching private key to sign in as root from your SSH client."}
	for _, k := range keys {
		id := strconv.Itoa(k.ID)
		if public := k.authorizedKey(); public != "" {
			if catalog.keys[id] != "" {
				return linodeCatalog{}, fail("Linode returned ambiguous SSH key identifiers.")
			}
			catalog.keys[id] = public
			key.Options = append(key.Options, CloudOption{Value: id, Label: k.Label + " (" + id + ")"})
		}
	}
	if len(key.Options) == 0 {
		return linodeCatalog{}, fail("Add a supported SSH public key to your Linode profile before creating a machine.")
	}

	regions, err := linodeList[linodeRegion](ctx, c, "regions")
	if err != nil {
		return linodeCatalog{}, err
	}
	region := CloudField{Key: "region", Label: "Region", Help: "Linode assigns a public address using your account’s default interface type."}
	seenRegions := make(map[string]bool)
	for _, r := range regions {
		// Distributed sites are being retired. Only offer active core sites.
		if simpleID.MatchString(r.ID) && r.Site == "core" && r.Status == "ok" && slices.Contains(r.Capabilities, "Linodes") {
			if seenRegions[r.ID] {
				return linodeCatalog{}, fail("Linode returned ambiguous region identifiers.")
			}
			seenRegions[r.ID] = true
			region.Options = append(region.Options, CloudOption{Value: r.ID, Label: r.Label + " (" + r.ID + ")"})
		}
	}

	plans, err := linodeList[linodePlan](ctx, c, "linode/types")
	if err != nil {
		return linodeCatalog{}, err
	}
	plan := CloudField{Key: "plan", Label: "Plan", Help: "Availability varies by region and is checked before creation."}
	for _, p := range plans {
		if !simpleID.MatchString(p.ID) || p.Successor != "" || p.Disk <= 0 || p.VCPUs <= 0 || p.Memory <= 0 {
			continue
		}
		if catalog.disk[p.ID] != 0 {
			return linodeCatalog{}, fail("Linode returned ambiguous plan identifiers.")
		}
		catalog.disk[p.ID] = p.Disk
		plan.Options = append(plan.Options, CloudOption{Value: p.ID, Label: fmt.Sprintf("%s · %d vCPU · %d MiB RAM · %g GiB disk (%s)", p.Label, p.VCPUs, p.Memory, float64(p.Disk)/1024, p.ID)})
	}

	images, err := linodeList[linodeImage](ctx, c, "images")
	if err != nil {
		return linodeCatalog{}, err
	}
	image := CloudField{Key: "image", Label: "Operating system"}
	for _, i := range images {
		if !i.Public || i.Deprecated || i.Status != "available" || !linodeImageID(i.ID) || i.Size <= 0 {
			continue
		}
		if catalog.minimum[i.ID] != 0 {
			return linodeCatalog{}, fail("Linode returned ambiguous image identifiers.")
		}
		catalog.minimum[i.ID] = i.Size
		image.Options = append(image.Options, CloudOption{Value: i.ID, Label: i.Label})
	}
	if len(region.Options) == 0 || len(plan.Options) == 0 || len(image.Options) == 0 {
		return linodeCatalog{}, fail("Linode did not return usable regions, plans and public images.")
	}
	catalog.fields = []CloudField{region, plan, image, key}
	return catalog, nil
}

func linodeImageID(value string) bool {
	name, ok := strings.CutPrefix(value, "linode/")
	return ok && simpleID.MatchString(name)
}

const linodeSwapMB = 512

type linodeSettings struct {
	Interfaces string `json:"interfaces_for_new_linodes"`
	Backups    *bool  `json:"backups_enabled"`
}

func linodeReadSettings(ctx context.Context, c cloudClient) (linodeSettings, error) {
	var settings linodeSettings
	if err := c.json(ctx, http.MethodGet, linodeAPI+"account/settings", nil, &settings); err != nil {
		return linodeSettings{}, err
	}
	if settings.Backups == nil {
		return linodeSettings{}, fail("Linode did not report whether new machines incur backup charges. Check your account settings in Cloud Manager.")
	}
	return settings, nil
}

// Linode overrides a per-instance opt-out when the account requires backups.
// Offer exactly the effective setting so the review includes any extra charge.
func (s linodeSettings) backupOption() CloudOption {
	if *s.Backups {
		return CloudOption{Value: "enabled", Label: "Enabled by your account for an additional charge"}
	}
	return CloudOption{Value: "disabled", Label: "Disabled for this machine"}
}

func (linodeDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	catalog, err := linodeChoices(ctx, c)
	if err != nil {
		return nil, err
	}
	settings, err := linodeReadSettings(ctx, c)
	if err != nil {
		return nil, err
	}
	return append(catalog.fields, CloudField{
		Key: "backups", Label: "Automatic backups", Options: []CloudOption{settings.backupOption()},
		Help: "Confirm your account’s setting for new Linodes. Backup charges depend on the plan.",
	}), nil
}

func linodeCheckPlan(ctx context.Context, c cloudClient, region, plan string) error {
	var availability []struct {
		Region, Plan string
		Available    bool
	}
	if !simpleID.MatchString(region) || !simpleID.MatchString(plan) {
		return errInvalid
	}
	if err := c.json(ctx, http.MethodGet, linodeAPI+"regions/"+region+"/availability", nil, &availability); err != nil {
		return err
	}
	for _, item := range availability {
		if item.Region == region && item.Plan == plan && item.Available {
			return nil
		}
	}
	return fail("That Linode plan is unavailable in this region. Choose another plan or region.")
}

func validLinodeName(name string) bool {
	return validName(name) && len(name) >= 3 && !strings.Contains(name, "--")
}

func (linodeDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	o := req.Options
	if !validLinodeName(req.Name) {
		return fail("Use a Linode name with at least three characters and no consecutive hyphens.")
	}
	if _, ok := linodeID(o["sshKey"]); !ok || len(o) != 5 || !simpleID.MatchString(o["region"]) || !simpleID.MatchString(o["plan"]) ||
		!linodeImageID(o["image"]) || (o["backups"] != "enabled" && o["backups"] != "disabled") {
		return errInvalid
	}
	catalog, err := linodeChoices(ctx, c)
	if err != nil {
		return err
	}
	for _, field := range catalog.fields {
		if !slices.ContainsFunc(field.Options, func(item CloudOption) bool { return item.Value == o[field.Key] }) {
			return fail("The Linode choices changed. Refresh the form and check each selection.")
		}
	}
	if catalog.disk[o["plan"]]-linodeSwapMB < catalog.minimum[o["image"]] {
		return fail("Choose a Linode plan with enough space for the image and 512 MB of swap.")
	}
	if err := linodeCheckPlan(ctx, c, o["region"], o["plan"]); err != nil {
		return err
	}
	settings, err := linodeReadSettings(ctx, c)
	if err != nil {
		return err
	}
	if o["backups"] != settings.backupOption().Value {
		return fail("Linode’s automatic backup setting changed. Reload the choices and review the charges before creating a machine.")
	}
	body := map[string]any{
		"label": req.Name, "region": o["region"], "type": o["plan"], "image": o["image"],
		"authorized_keys": []string{catalog.keys[o["sshKey"]]}, "booted": true,
		"backups_enabled": *settings.Backups, "swap_size": linodeSwapMB,
	}
	// New accounts require an explicit interface on first boot. Legacy
	// profiles get their default public interface by omitting the field.
	switch settings.Interfaces {
	case "linode_only", "linode_default_but_legacy_config_allowed":
		body["interface_generation"] = "linode"
		body["interfaces"] = []any{map[string]any{"public": map[string]any{"ipv4": map[string]any{
			"addresses": []map[string]string{{"address": "auto"}},
		}}}}
	case "legacy_config_only", "legacy_config_default_but_linode_allowed":
		body["interface_generation"] = "legacy_config"
	default:
		return fail("Check the default interface type for new Linodes in Cloud Manager.")
	}
	var response struct {
		ID      int
		Backups struct{ Enabled *bool }
	}
	if err := c.json(ctx, http.MethodPost, linodeInstances, body, &response); err != nil {
		return err
	}
	if response.ID <= 0 {
		return fail("Linode did not return an instance ID. Check Cloud Manager before retrying.")
	}
	if response.Backups.Enabled == nil || *response.Backups.Enabled != *settings.Backups {
		return fail("Linode created the machine but did not confirm the reviewed backup setting. Check its backup service and charges in Cloud Manager.")
	}
	return nil
}
