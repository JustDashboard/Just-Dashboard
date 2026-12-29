package vms

import (
	"context"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"golang.org/x/crypto/ssh"
)

type upcloudPlan struct {
	Name, Family string
	Current      string `json:"current_offering"`
	Cores        int    `json:"core_number"`
	Memory       int    `json:"memory_amount"`
	Size         int    `json:"storage_size"`
	Tier         string `json:"storage_tier"`
	GPUs         int    `json:"gpu_amount"`
}

func upcloudPlans(ctx context.Context, c cloudClient) ([]upcloudPlan, error) {
	var res struct{ Plans struct{ Plan []upcloudPlan } }
	if err := c.json(ctx, http.MethodGet, upcloudAPI+"/plan", nil, &res); err != nil {
		return nil, err
	}
	var plans []upcloudPlan
	seen := map[string]bool{}
	for _, p := range res.Plans.Plan {
		// Offer only plans with an included system disk and no GPU. Cloud
		// Native and custom deployments need separate storage and IP choices.
		if p.Current != "yes" || p.GPUs != 0 || !slices.Contains([]string{"starter", "premium", "general_purpose", "developer"}, p.Family) ||
			(p.Tier != "maxiops" && p.Tier != "standard") || p.Size < 1 || !validResources(p.Cores, p.Memory) {
			continue
		}
		if !simpleID.MatchString(p.Name) || seen[p.Name] {
			return nil, fail("UpCloud returned ambiguous plan identifiers.")
		}
		seen[p.Name] = true
		plans = append(plans, p)
	}
	if len(plans) == 0 {
		return nil, fail("UpCloud returned no current CPU plans with included storage.")
	}
	return plans, nil
}

var upcloudLinux = regexp.MustCompile(`^(AlmaLinux|CentOS Stream|Debian|Fedora|Rocky Linux|Ubuntu|openSUSE) `)

type upcloudCatalog struct {
	fields []CloudField
	zones  map[string]bool
	plans  map[string]upcloudPlan
	images map[string]upcloudStorage
}

func upcloudOptions(ctx context.Context, c cloudClient) (upcloudCatalog, error) {
	cat := upcloudCatalog{zones: map[string]bool{}, plans: map[string]upcloudPlan{}, images: map[string]upcloudStorage{}}
	var reply struct {
		Zones struct {
			Zone []struct{ ID, Description, Public string }
		}
	}
	if err := c.json(ctx, http.MethodGet, upcloudAPI+"/zone", nil, &reply); err != nil {
		return cat, err
	}
	zone := CloudField{Key: "zone", Label: "Zone", Help: "The server starts with UpCloud’s default public networking."}
	for _, z := range reply.Zones.Zone {
		if z.Public != "yes" {
			continue
		}
		if !upcloudZone.MatchString(z.ID) || cat.zones[z.ID] {
			return cat, fail("UpCloud returned ambiguous zone identifiers.")
		}
		cat.zones[z.ID] = true
		zone.Options = append(zone.Options, CloudOption{Value: z.ID, Label: z.Description + " · " + z.ID})
	}
	plans, err := upcloudPlans(ctx, c)
	if err != nil {
		return cat, err
	}
	plan := CloudField{Key: "plan", Label: "Plan", Help: "Stopping this server does not end plan charges."}
	for _, p := range plans {
		cat.plans[p.Name] = p
		label := fmt.Sprintf("%s · %d vCPU · %d MiB RAM · %d GiB %s", p.Name, p.Cores, p.Memory, p.Size, p.Tier)
		plan.Options = append(plan.Options, CloudOption{Value: p.Name, Label: label})
	}
	images, err := upcloudPages[upcloudStorage](ctx, c, "/storage/template/public")
	if err != nil {
		return cat, err
	}
	image := CloudField{Key: "image", Label: "Linux template", Help: "UpCloud uses the metadata service to install your SSH key."}
	for _, img := range images {
		if img.Access != "public" || img.State != "online" || img.Type != "template" || img.Template != "cloud-init" ||
			!upcloudLinux.MatchString(img.Title) || img.Size < 1 {
			continue
		}
		cat.images[img.UUID] = img
		image.Options = append(image.Options, CloudOption{Value: img.UUID, Label: fmt.Sprintf("%s · %d GiB minimum", img.Title, img.Size)})
	}
	if len(zone.Options) == 0 || len(image.Options) == 0 {
		return cat, fail("UpCloud returned no usable public zones or cloud-init Linux templates.")
	}
	cat.fields = []CloudField{zone, plan, image, {Key: "sshKey", Label: "SSH public key", Placeholder: "ssh-ed25519 AAAA…",
		Help: "Paste one OpenSSH Ed25519 or RSA public key for root. Keep the matching private key on your device."}}
	return cat, nil
}

func (upcloudDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	cat, err := upcloudOptions(ctx, c)
	return cat.fields, err
}

func upcloudKey(raw string) string {
	if len(raw) > 8192 || strings.ContainsAny(raw, "\r\n\x00") {
		return ""
	}
	fields := strings.Fields(raw)
	pub, _, options, rest, err := ssh.ParseAuthorizedKey([]byte(raw))
	if err != nil || len(options) != 0 || len(rest) != 0 || len(fields) < 2 || fields[0] != pub.Type() {
		return ""
	}
	switch pub.Type() {
	case ssh.KeyAlgoED25519:
	case ssh.KeyAlgoRSA:
		key, ok := pub.(ssh.CryptoPublicKey)
		if !ok {
			return ""
		}
		p, ok := key.CryptoPublicKey().(*rsa.PublicKey)
		if !ok || p.N.BitLen() < 2048 {
			return ""
		}
	default:
		return ""
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
}

func (upcloudDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	o := req.Options
	if !validName(req.Name) || len(o) != 4 || !upcloudZone.MatchString(o["zone"]) || !simpleID.MatchString(o["plan"]) || !upcloudUUID.MatchString(o["image"]) {
		return errInvalid
	}
	key := upcloudKey(o["sshKey"])
	if key == "" {
		return fail("Use one OpenSSH Ed25519 or RSA public key with no options. RSA keys need at least 2048 bits.")
	}
	cat, err := upcloudOptions(ctx, c)
	if err != nil {
		return err
	}
	p, img := cat.plans[o["plan"]], cat.images[o["image"]]
	if !cat.zones[o["zone"]] || p.Name == "" || img.UUID == "" || (img.Zone != "" && img.Zone != o["zone"]) {
		return fail("The UpCloud zone, plan or template is no longer available. Check the selections and try again.")
	}
	if p.Size < img.Size {
		return fail("Choose an UpCloud plan with enough space for this template.")
	}
	body := map[string]any{"server": map[string]any{
		"zone": o["zone"], "title": req.Name, "hostname": req.Name, "plan": p.Name, "metadata": "yes",
		"remote_access_enabled": "no", "login_user": map[string]any{
			"username": "root", "create_password": "no", "ssh_keys": map[string][]string{"ssh_key": {key}},
		},
		"storage_devices": map[string]any{"storage_device": []map[string]any{{
			"action": "clone", "storage": img.UUID, "size": p.Size, "tier": p.Tier, "title": req.Name + "-disk0",
		}}},
	}}
	var result struct{ Server upcloudResource }
	if err := c.json(ctx, http.MethodPost, upcloudAPI+"/server", body, &result); err != nil {
		return err
	}
	if !upcloudUUID.MatchString(result.Server.UUID) || result.Server.Zone != o["zone"] || result.Server.Title != req.Name {
		return fail("UpCloud did not confirm the new server. Check the control panel before retrying.")
	}
	return nil
}

func (s upcloudServer) canResize() bool {
	return s.State == "stopped" && len(s.Devices.Device) == 0 && (s.Plan == "custom" ||
		strings.HasPrefix(s.Plan, "STARTER-") || strings.HasPrefix(s.Plan, "PREMIUM-"))
}

func upcloudResize(ctx context.Context, c cloudClient, m Machine, change Change) error {
	if m.State != "stopped" || (m.CPUs == change.CPUs && m.MemoryMiB == change.MemoryMiB) {
		return errConflict
	}
	s, err := upcloudReviewedServer(ctx, c, m)
	if err != nil {
		return err
	}
	if !s.canResize() || upcloudCount(s.Cores) != m.CPUs || upcloudCount(s.Memory) != m.MemoryMiB {
		return errConflict
	}
	body := map[string]any{}
	if s.Plan == "custom" {
		var reply struct {
			Sizes struct {
				Items []struct {
					Cores  json.Number `json:"core_number"`
					Memory json.Number `json:"memory_amount"`
				} `json:"server_size"`
			} `json:"server_sizes"`
		}
		if err := c.json(ctx, http.MethodGet, upcloudAPI+"/server_size", nil, &reply); err != nil {
			return err
		}
		for _, v := range reply.Sizes.Items {
			if upcloudCount(v.Cores) == change.CPUs && upcloudCount(v.Memory) == change.MemoryMiB {
				body = map[string]any{"plan": "custom", "core_number": change.CPUs, "memory_amount": change.MemoryMiB}
				break
			}
		}
	} else {
		plans, err := upcloudPlans(ctx, c)
		if err != nil {
			return err
		}
		var source upcloudPlan
		for _, p := range plans {
			if p.Name == s.Plan && p.Cores == m.CPUs && p.Memory == m.MemoryMiB {
				source = p
			}
		}
		// Never switch storage tier or lose part of the included disk
		// allowance as a side effect of a CPU and memory adjustment.
		for _, p := range plans {
			if p.Family == source.Family && p.Tier == source.Tier && p.Size >= source.Size && p.Cores == change.CPUs && p.Memory == change.MemoryMiB {
				if len(body) != 0 {
					return fail("More than one UpCloud plan matches. Choose an exact plan in the control panel.")
				}
				body["plan"] = p.Name
			}
		}
	}
	if len(body) == 0 {
		return fail("No matching UpCloud allocation preserves the current plan family and included storage.")
	}
	// A catalogue lookup can outlast the reviewed allocation. A different
	// plan may have exactly the same number of cores and amount of RAM.
	latest, err := upcloudReviewedServer(ctx, c, m)
	if err != nil {
		return err
	}
	if !latest.canResize() {
		return errConflict
	}
	var res struct{ Server upcloudServer }
	if err := c.json(ctx, http.MethodPut, upcloudAPI+"/server/"+m.ID, map[string]any{"server": body}, &res); err != nil {
		return err
	}
	if res.Server.UUID != m.ID || res.Server.Zone != m.Project {
		return fail("UpCloud did not confirm the new size. Check the server before retrying.")
	}
	if res.Server.Plan != body["plan"] || upcloudCount(res.Server.Cores) != change.CPUs || upcloudCount(res.Server.Memory) != change.MemoryMiB {
		return fail("UpCloud accepted the request without confirming the new plan, CPU and memory. Check the server before retrying.")
	}
	return nil
}
