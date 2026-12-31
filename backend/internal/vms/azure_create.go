package vms

import (
	"context"
	"crypto/rsa"
	"net/http"
	"slices"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
)

type azureImage struct {
	azureResource
	SystemData struct{ CreatedAt, LastModifiedAt string }
	Properties struct {
		ProvisioningState, HyperVGeneration string
		SourceVirtualMachine                azureRef
		StorageProfile                      struct {
			OSDisk struct {
				OSType, OSState, Caching, StorageAccountType, BlobURI string
				DiskSizeGB                                            int
				ManagedDisk, Snapshot, DiskEncryptionSet              azureRef
			}
			ZoneResilient bool
			DataDisks     []struct{}
		}
	}
}

// Managed image IDs are reusable paths and the Images API can omit ETags.
// Pin the creation record and storage provenance. Source references, in
// particular blob URIs, are only hashed, never returned or followed.
func (img azureImage) choice() string {
	p := img.Properties
	os := p.StorageProfile.OSDisk
	state := strings.ToLower(p.ProvisioningState)
	if (state != "succeeded" && state != "created") || os.OSType != "Linux" || os.OSState != "Generalized" ||
		len(p.StorageProfile.DataDisks) != 0 || azureRegion(img.Location) == "" ||
		(os.ManagedDisk.ID == "" && os.Snapshot.ID == "" && os.BlobURI == "" && p.SourceVirtualMachine.ID == "") {
		return ""
	}
	created, err := time.Parse(time.RFC3339Nano, img.SystemData.CreatedAt)
	if !azureHasVersion(img.ETag) && (err != nil || created.IsZero()) {
		return ""
	}
	return azureChoice(img.azureResource, img.SystemData, p.SourceVirtualMachine, p.HyperVGeneration, p.StorageProfile)
}

type azurePublicKey struct {
	azureResource
	Properties struct{ PublicKey string }
}

func azureAuthorizedKey(raw string) string {
	raw = strings.TrimSpace(raw)
	if len(raw) > 8192 || strings.ContainsAny(raw, "\r\n\x00") {
		return ""
	}
	key, _, options, rest, err := ssh.ParseAuthorizedKey([]byte(raw))
	if err != nil || len(options) != 0 || len(rest) != 0 {
		return ""
	}
	switch key.Type() {
	case ssh.KeyAlgoED25519:
	case ssh.KeyAlgoRSA:
		public, ok := key.(ssh.CryptoPublicKey)
		if !ok {
			return ""
		}
		rsaKey, ok := public.CryptoPublicKey().(*rsa.PublicKey)
		if !ok || rsaKey.N.BitLen() < 2048 {
			return ""
		}
	default:
		return ""
	}
	// Discard comments and never forward an authorized_keys command or option.
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
}

type azureCatalog struct {
	fields       []CloudField
	images, nics map[string]azureResource
	keys         map[string]string
}

// A saved selection must still name the same material when the job runs.
// In particular, replacing a key under the same name must invalidate it.
func azureChoice(r azureResource, source ...any) string {
	return r.Name + "-" + cloudDependencyRevision(r, source)[:32]
}

func azurePlans() []CloudOption {
	return []CloudOption{
		{Value: "Standard_D2s_v5", Label: "D2s v5 · 2 vCPUs · 8 GiB"},
		{Value: "Standard_D4s_v5", Label: "D4s v5 · 4 vCPUs · 16 GiB"},
		{Value: "Standard_D8s_v5", Label: "D8s v5 · 8 vCPUs · 32 GiB"},
		{Value: "Standard_D16s_v5", Label: "D16s v5 · 16 vCPUs · 64 GiB"},
	}
}

func (api azureAPI) catalog(ctx context.Context) (azureCatalog, error) {
	out := azureCatalog{images: map[string]azureResource{}, nics: map[string]azureResource{}, keys: map[string]string{}}
	images, err := azurePages[azureImage](ctx, api, azureImages)
	if err != nil {
		return out, err
	}
	var imageOptions, nicOptions, keyOptions []CloudOption
	seen := map[string]bool{}
	for _, img := range images {
		id := img.choice()
		if id == "" {
			continue
		}
		if !api.matches(img.azureResource, azureImages) || seen[strings.ToLower(img.ID)] {
			return out, errConflict
		}
		seen[strings.ToLower(img.ID)] = true
		out.images[id] = img.azureResource
		imageOptions = append(imageOptions, CloudOption{Value: id, Label: img.Name + " · " + azureRegion(img.Location)})
	}
	if len(imageOptions) == 0 {
		return out, fail("Use a generalized Linux managed image with only an OS disk in this resource group. Azure must report its source and creation time or version.")
	}
	nics, err := azurePages[azureNIC](ctx, api, azureNICs)
	if err != nil {
		return out, err
	}
	for _, nic := range nics {
		p := nic.Properties
		if p.VirtualMachine.ID != "" || p.PrivateEndpoint.ID != "" || !strings.EqualFold(p.ProvisioningState, "Succeeded") ||
			len(p.IPConfigurations) == 0 || azureRegion(nic.Location) == "" {
			continue
		}
		if !api.matches(nic.azureResource, azureNICs) || seen[strings.ToLower(nic.ID)] {
			return out, errConflict
		}
		seen[strings.ToLower(nic.ID)] = true
		id := azureChoice(nic.azureResource, nic.Properties)
		out.nics[id] = nic.azureResource
		label := nic.Name + " · " + azureRegion(nic.Location)
		for _, config := range p.IPConfigurations {
			if config.Properties != nil && config.Properties.PublicIPAddress != nil {
				label += " · public IP"
				break
			}
		}
		nicOptions = append(nicOptions, CloudOption{Value: id, Label: label})
	}
	if len(nicOptions) == 0 {
		return out, fail("Add an unattached network interface in the image's region to this resource group.")
	}
	keys, err := azurePages[azurePublicKey](ctx, api, azureKeys)
	if err != nil {
		return out, err
	}
	for _, key := range keys {
		public := azureAuthorizedKey(key.Properties.PublicKey)
		if public == "" {
			continue
		}
		if !api.matches(key.azureResource, azureKeys) || seen[strings.ToLower(key.ID)] {
			return out, errConflict
		}
		seen[strings.ToLower(key.ID)] = true
		id := azureChoice(key.azureResource, public)
		out.keys[id] = public
		keyOptions = append(keyOptions, CloudOption{Value: id, Label: key.Name})
	}
	if len(keyOptions) == 0 {
		return out, fail("Add an Ed25519 or RSA SSH public key to this resource group. RSA keys must be at least 2048 bits.")
	}
	out.fields = []CloudField{
		{Key: "image", Label: "Managed Linux image", Help: "Use a trusted generalized image with only an OS disk.", Options: imageOptions},
		{Key: "nic", Label: "Network interface", Help: "Choose an unused interface in the image's region. Its existing network rules and IP addresses apply.", Options: nicOptions},
		{Key: "sshKey", Label: "SSH public key", Help: "Use an SSH client as azureuser with the matching private key. Password sign-in is disabled.", Options: keyOptions},
		{Key: "size", Label: "VM size", Help: "Availability depends on regional capacity and quota.", Options: azurePlans()},
	}
	return out, nil
}

func (azureDriver) choices(ctx context.Context, c cloudClient) ([]CloudField, error) {
	api, err := azureOpen(ctx, c)
	if err != nil {
		return nil, err
	}
	catalog, err := api.catalog(ctx)
	return catalog.fields, err
}

func (azureDriver) create(ctx context.Context, c cloudClient, req CreateRequest) error {
	size := req.Options["size"]
	if !validName(req.Name) || len(req.Options) != 4 || req.Options["image"] == "" || req.Options["nic"] == "" ||
		req.Options["sshKey"] == "" || !slices.ContainsFunc(azurePlans(), func(o CloudOption) bool { return o.Value == size }) {
		return errInvalid
	}
	api, err := azureOpen(ctx, c)
	if err != nil {
		return err
	}
	catalog, err := api.catalog(ctx)
	if err != nil {
		return err
	}
	image := catalog.images[req.Options["image"]]
	nic := catalog.nics[req.Options["nic"]]
	public := catalog.keys[req.Options["sshKey"]]
	if image.Name == "" || nic.Name == "" || public == "" {
		return errConflict
	}
	location := azureRegion(image.Location)
	if location != azureRegion(nic.Location) {
		return fail("Choose a managed image and network interface in the same Azure region.")
	}
	// A large catalog may take multiple requests. Recheck the individual
	// image, including its actual OS disk, immediately before the VM PUT.
	var latest azureImage
	if err := api.json(ctx, http.MethodGet, api.endpoint(azureImages+"/"+image.Name), nil, &latest); err != nil {
		return err
	}
	if !api.matches(latest.azureResource, azureImages) || latest.choice() != req.Options["image"] {
		return errConflict
	}
	// An ARM template can change arbitrary resources. Construct one VM
	// directly from the selected image and never submit a deployment.
	body := map[string]any{
		"location": location,
		"properties": map[string]any{
			"hardwareProfile": map[string]string{"vmSize": size},
			"storageProfile": map[string]any{
				"imageReference": map[string]string{"id": api.root + azureImages + "/" + image.Name},
				"osDisk":         map[string]string{"createOption": "FromImage", "deleteOption": "Detach"},
			},
			"networkProfile": map[string]any{"networkInterfaces": []any{map[string]any{
				"id": api.root + azureNICs + "/" + nic.Name, "properties": map[string]any{"primary": true, "deleteOption": "Detach"},
			}}},
			"osProfile": map[string]any{
				"computerName": req.Name, "adminUsername": "azureuser",
				"linuxConfiguration": map[string]any{
					"disablePasswordAuthentication": true,
					"ssh": map[string]any{"publicKeys": []map[string]string{{
						"path": "/home/azureuser/.ssh/authorized_keys", "keyData": public,
					}}},
				},
			},
		},
	}
	return api.write(ctx, http.MethodPut, api.endpoint(azureVMs+"/"+req.Name), body, "*")
}
