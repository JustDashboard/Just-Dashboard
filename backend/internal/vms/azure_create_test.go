package vms

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func azureTestKey(t *testing.T) string {
	t.Helper()
	public, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	key, err := ssh.NewPublicKey(public)
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
}

func TestAzureCreateFromManagedImage(t *testing.T) {
	key := azureTestKey(t)
	original := key
	const image = `{"name":"source","id":"` + azureTestRoot + azureImages + `/source","location":"West US",
	"systemData":{"createdAt":"2026-08-17T13:30:12.1192745Z","lastModifiedAt":"2026-08-17T13:30:15Z"},
	"properties":{"provisioningState":"Succeeded","hyperVGeneration":"V2","sourceVirtualMachine":{"id":"` + azureTestRoot + azureVMs + `/base"},
	"storageProfile":{"osDisk":{"osState":"Generalized","osType":"Linux","diskSizeGB":32,"managedDisk":{"id":"` + azureTestRoot + `Microsoft.Compute/disks/os-source"}}}}}`
	const nic = `{"name":"test-nic","id":"` + azureTestRoot + azureTestNIC + `","location":"westus","etag":"v1",
	"properties":{"ipConfigurations":[{"properties":{"privateIPAddress":"10.0.0.4"}}],"provisioningState":"Succeeded"}}`
	selectedNIC := nic
	listed, final := image, image
	imageReads := 0
	writes := 0
	c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
		switch r.Method + " " + path {
		case "GET " + azureImages:
			return azureReply(200, `{"value":[`+listed+`,`+strings.Replace(image, "Generalized", "Specialized", 1)+`,`+strings.Replace(image, "Linux", "Windows", 1)+`]}`)
		case "GET " + azureImages + "/source":
			imageReads++
			if final == "" {
				return azureReply(403, `{"error":{"message":"secret-source"}}`)
			}
			return azureReply(200, final)
		case "GET " + azureNICs:
			attached := strings.Replace(nic, `"ipConfigurations":`, `"virtualMachine":{"id":"elsewhere"},"ipConfigurations":`, 1)
			return azureReply(200, `{"value":[`+selectedNIC+`,`+attached+`]}`)
		case "GET " + azureKeys:
			return azureReply(200, `{"value":[{"name":"owner-key","id":"`+azureTestRoot+azureKeys+`/owner-key","location":"westus","properties":{"publicKey":"`+key+` ignored-comment"}},
				{"name":"invalid","id":"`+azureTestRoot+azureKeys+`/invalid","properties":{"publicKey":"invalid"}}]}`)
		case "PUT " + azureVMs + "/new-guest":
			writes++
			if r.Header.Get("If-None-Match") != "*" || r.Header.Get("Content-Type") != "application/json" {
				t.Error("missing create-only condition")
			}
			data, _ := io.ReadAll(r.Body)
			var body struct {
				Location   string
				Properties struct {
					HardwareProfile struct{ VMSize string }
					StorageProfile  struct {
						ImageReference azureRef
						OSDisk         struct{ CreateOption string }
					}
					NetworkProfile struct{ NetworkInterfaces []azureRef }
					OSProfile      struct {
						AdminUsername, ComputerName string
						LinuxConfiguration          struct {
							DisablePasswordAuthentication bool
							SSH                           struct {
								PublicKeys []struct{ Path, KeyData string }
							}
						}
					}
				}
			}
			if err := json.Unmarshal(data, &body); err != nil {
				t.Fatal(err)
			}
			p := body.Properties
			keys := p.OSProfile.LinuxConfiguration.SSH.PublicKeys
			if body.Location != "westus" || p.HardwareProfile.VMSize != "Standard_D2s_v5" || p.StorageProfile.ImageReference.ID != azureTestRoot+azureImages+"/source" ||
				p.StorageProfile.OSDisk.CreateOption != "FromImage" || len(p.NetworkProfile.NetworkInterfaces) != 1 || p.NetworkProfile.NetworkInterfaces[0].ID != azureTestRoot+azureTestNIC ||
				p.OSProfile.AdminUsername != "azureuser" || p.OSProfile.ComputerName != "new-guest" || !p.OSProfile.LinuxConfiguration.DisablePasswordAuthentication ||
				len(keys) != 1 || keys[0].KeyData != original || keys[0].Path != "/home/azureuser/.ssh/authorized_keys" ||
				strings.Contains(string(data), "ignored-comment") || strings.Contains(string(data), "secret.") {
				t.Error("incorrect VM creation request")
			}
			return azureReply(201, `{"properties":{"provisioningState":"Creating"}}`)
		}
		t.Fatalf("unexpected request %s %s", r.Method, path)
		return nil
	})
	d := azureDriver{}
	fields, err := d.choices(t.Context(), c)
	if err != nil || len(fields) != 4 {
		t.Fatalf("choices %v %v", fields, err)
	}
	options := map[string]string{}
	for _, f := range fields {
		if len(f.Options) == 0 || (f.Key != "size" && len(f.Options) != 1) {
			t.Fatalf("unexpected options for %s", f.Key)
		}
		options[f.Key] = f.Options[0].Value
	}
	raw, _ := json.Marshal(fields)
	if strings.Contains(string(raw), key) || strings.Contains(string(raw), "ignored-comment") || strings.Contains(string(raw), "os-source") {
		t.Fatal("public key or storage provenance in options")
	}
	launch := func(opts map[string]string) error {
		return d.create(t.Context(), c, CreateRequest{Name: "new-guest", Options: opts})
	}
	for k, v := range map[string]string{"size": "unapproved", "image": "../other", "nic": "other-nic", "sshKey": original, "customData": "arbitrary"} {
		bad := maps.Clone(options)
		bad[k] = v
		if err := launch(bad); err == nil || writes != 0 {
			t.Errorf("accepted forged %s", k)
		}
	}
	selectedNIC = strings.Replace(nic, "westus", "eastus", 1)
	fresh, err := d.choices(t.Context(), c)
	if err != nil {
		t.Fatal(err)
	}
	mismatch := maps.Clone(options)
	mismatch["nic"] = fresh[1].Options[0].Value
	if err := launch(mismatch); err == nil || writes != 0 {
		t.Error("accepted a NIC in another region")
	}
	selectedNIC = strings.Replace(nic, "10.0.0.4", "1.2.3.4", 1)
	if err := launch(options); err == nil || writes != 0 {
		t.Fatal("accepted a changed network interface profile")
	}
	selectedNIC = nic
	key = azureTestKey(t)
	if err := launch(options); err == nil || writes != 0 {
		t.Fatal("accepted replaced SSH key")
	}
	key = original
	for _, replacement := range []string{
		strings.Replace(image, "os-source", "other-os", 1),
		strings.Replace(image, "/base", "/replacement", 1),
		strings.Replace(image, "13:30:12", "13:30:13", 1),
		strings.Replace(image, "13:30:15", "13:30:16", 1),
		strings.Replace(image, "createdAt", "unavailable", 1),
		strings.Replace(image, "V2", "V1", 1),
		strings.Replace(image, "Linux", "Windows", 1),
		strings.Replace(image, "32,", "64,", 1),
		strings.Replace(image, `"osDisk":`, `"dataDisks":[{}],"osDisk":`, 1),
		strings.Replace(image, "rg-lab", "rg-other", 1),
	} {
		listed, final = replacement, image
		if err := launch(options); err == nil || writes != 0 {
			t.Fatal("accepted a replaced image from the catalog")
		}
		listed, final = image, replacement
		if err := launch(options); err == nil || writes != 0 {
			t.Fatal("accepted a replaced image from the final read")
		}
	}
	final = ""
	if err := launch(options); err == nil || writes != 0 || strings.Contains(err.Error(), "secret-source") {
		t.Fatal("accepted or exposed an unreadable image")
	}
	final, imageReads = image, 0
	if err := launch(options); err != nil || writes != 1 || imageReads != 1 {
		t.Fatalf("creation failed, writes %d, error %v", writes, err)
	}
}

func TestAzureImageChoiceRequiresVersionedProvenance(t *testing.T) {
	img := azureImage{azureResource: azureResource{Name: "base", ID: azureTestRoot + azureImages + "/base", Location: "westus"}}
	img.Properties.ProvisioningState = "created"
	os := &img.Properties.StorageProfile.OSDisk
	os.OSType, os.OSState = "Linux", "Generalized"
	img.SystemData.CreatedAt = "2026-12-19T15:01:00Z"
	if img.choice() != "" {
		t.Fatal("accepted an image without source provenance")
	}
	os.Snapshot.ID = azureTestRoot + "Microsoft.Compute/snapshots/base"
	snapshot := img.choice()
	if snapshot == "" || strings.Contains(snapshot, "snapshots") {
		t.Fatal("missing or exposed snapshot provenance")
	}
	os.Snapshot.ID = ""
	os.BlobURI = "https://storage.example/os.vhd?sig=secret-signature"
	blob := img.choice()
	if blob == "" || blob == snapshot || strings.Contains(blob, "secret-signature") {
		t.Fatal("unbound or exposed blob provenance")
	}
	os.BlobURI = "https://storage.example/replacement.vhd"
	if img.choice() == blob {
		t.Fatal("accepted changed source storage for the same image ID")
	}
	for _, created := range []string{"", "yesterday", "0001-01-01T00:00:00Z"} {
		img.SystemData.CreatedAt = created
		if img.choice() != "" {
			t.Fatal("accepted an image without a creation record or version")
		}
	}
	img.SystemData.CreatedAt = ""
	img.ETag = "*"
	if img.choice() != "" {
		t.Fatal("a wildcard is not a version")
	}
	img.ETag = `"version-1"`
	versioned := img.choice()
	img.ETag = `"version-2"`
	if versioned == "" || img.choice() == versioned {
		t.Fatal("did not bind image ETag")
	}
}

func TestAzureRejectsAuthorizedKeyOptions(t *testing.T) {
	key := azureTestKey(t)
	for _, raw := range []string{"", "not-a-key", key + "\n" + key, "no-pty " + key, `command="echo" ` + key} {
		if azureAuthorizedKey(raw) != "" {
			t.Error("accepted untrusted authorized_keys input")
		}
	}
}
