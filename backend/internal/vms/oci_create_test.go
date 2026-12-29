package vms

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"maps"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

func ociLaunchOptions(t *testing.T) map[string]string {
	t.Helper()
	key, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	pub, err := ssh.NewPublicKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return map[string]string{
		"availabilityDomain": ociTestDomain, "subnet": ociTestSubnet, "image": ociTestImage, "shape": "VM.Standard.E5.Flex-2-12",
		"publicIP": "private", "sshKey": strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
	}
}

func ociLaunchClient(t *testing.T, mutate func(*http.Request, []byte) *http.Response) cloudClient {
	t.Helper()
	return ociTestClient(t, func(r *http.Request, path string, body []byte) *http.Response {
		q := r.URL.Query()
		if path == "/instances" && r.Method == "POST" && len(q) == 0 && mutate != nil {
			return mutate(r, body)
		}
		if r.Method != "GET" {
			t.Fatalf("unexpected OCI write %s %s", r.Method, path)
		}
		if path == "/availabilityDomains" {
			if len(q) != 1 || q.Get("compartmentId") != "ocid1.tenancy.oc1..org" {
				t.Fatal("unscoped availability domain request")
			}
			return ociReply(`[{"name":"BxYz:US-ASHBURN-AD-1"},{"name":"BxYz:US-ASHBURN-AD-2"}]`)
		}
		if q.Get("compartmentId") != ociTestCompartment || q.Get("limit") != "100" {
			t.Fatal("wrong launch catalog scope")
		}
		switch path {
		case "/images":
			if q.Get("lifecycleState") != "AVAILABLE" {
				t.Fatal("missing available image filter")
			}
			if !q.Has("page") {
				return ociReply(`[{"id":"ocid1.image.oc1.iad.custom","compartmentId":"ocid1.compartment.oc1..team","operatingSystem":"Oracle Linux","lifecycleState":"AVAILABLE"},
					{"id":"ocid1.image.oc1.iad.unknown","operatingSystem":"Oracle Linux","lifecycleState":"AVAILABLE"},
					{"id":"ocid1.image.oc1.iad.win","compartmentId":null,"operatingSystem":"Windows","lifecycleState":"AVAILABLE"},
					{"id":"ocid1.image.oc1.iad.listing","compartmentId":null,"operatingSystem":"Oracle Linux","listingType":"COMMUNITY","lifecycleState":"AVAILABLE"}]`, "opc-next-page", "images-2")
			}
			return ociReply("[" + ociTestLinux + "]")
		case "/subnets":
			return ociReply(`[{"id":"ocid1.subnet.oc1.us-ashburn-1.subnet","compartmentId":"ocid1.compartment.oc1..team","cidrBlock":"10.2.3.0/24","displayName":"frontend","lifecycleState":"AVAILABLE"},
				{"id":"ocid1.subnet.oc1.iad.private","compartmentId":"ocid1.compartment.oc1..team","cidrBlock":"10.2.4.0/24","availabilityDomain":"BxYz:US-ASHBURN-AD-1","lifecycleState":"AVAILABLE","prohibitInternetIngress":true}]`)
		case "/shapes":
			if mutate != nil && (q.Get("availabilityDomain") != ociTestDomain || q.Get("imageId") != ociTestImage) {
				t.Fatal("missing image and placement compatibility check")
			}
			return ociReply(`[{"shape":"VM.Standard.E2.1.Micro","isFlexible":false},{"shape":"BM.Standard.E5.192"},` + ociTestShape + "]")
		}
		t.Fatal("unexpected catalog read")
		return nil
	})
}

func TestOCILaunchChoices(t *testing.T) {
	fields, err := (ociDriver{}).choices(t.Context(), ociLaunchClient(t, nil))
	if err != nil || len(fields) != 6 {
		t.Fatalf("wrong launch form: %v, %v", fields, err)
	}
	options := ociLaunchOptions(t)
	for _, f := range fields {
		if f.Secret || f.Optional || options[f.Key] == "" {
			t.Fatalf("invalid field %s", f.Key)
		}
		if f.Key == "sshKey" {
			continue
		}
		valid := false
		for _, choice := range f.Options {
			if choice.Value == options[f.Key] {
				valid = true
			}
			if choice.Label == "" || (f.Key == "image" && choice.Value != ociTestImage) || strings.Contains(choice.Value, "BM.") {
				t.Fatalf("unexpected choice %v", choice)
			}
		}
		if !valid {
			t.Fatalf("missing choice for %s", f.Key)
		}
	}
}

func TestOCILaunch(t *testing.T) {
	for _, micro := range []bool{false, true} {
		o := ociLaunchOptions(t)
		authorized := o["sshKey"]
		o["sshKey"] += " discarded comment"
		name := "VM.Standard.E5.Flex"
		if micro {
			name = "VM.Standard.E2.1.Micro"
			o["shape"] = name
			o["publicIP"] = "public"
		}
		writes := 0
		c := ociLaunchClient(t, func(r *http.Request, body []byte) *http.Response {
			writes++
			want := map[string]any{
				"compartmentId": ociTestCompartment, "availabilityDomain": ociTestDomain, "displayName": "web", "shape": name,
				"sourceDetails":     map[string]any{"sourceType": "image", "imageId": ociTestImage},
				"createVnicDetails": map[string]any{"subnetId": ociTestSubnet, "assignPublicIp": micro},
				"metadata":          map[string]any{"ssh_authorized_keys": authorized},
			}
			if !micro {
				want["shapeConfig"] = map[string]any{"ocpus": float64(2), "memoryInGBs": float64(12)}
			}
			var got map[string]any
			if json.Unmarshal(body, &got) != nil || !reflect.DeepEqual(want, got) {
				t.Fatal("unsafe or incorrect OCI launch request")
			}
			return ociReply(strings.NewReplacer("RUNNING", "PROVISIONING", "VM.Standard.E5.Flex", name).Replace(ociTestVM))
		})
		if err := (ociDriver{}).create(t.Context(), c, CreateRequest{Name: "web", Options: o}); err != nil || writes != 1 {
			t.Fatalf("launch: %v, writes %d", err, writes)
		}
	}
}

func TestOCIRejectsUnsafeLaunch(t *testing.T) {
	options := ociLaunchOptions(t)
	_, signing := ociTestCredentials(t)
	pub, err := ssh.NewPublicKey(&signing.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	for _, override := range []map[string]string{
		{"user_data": "raw script"}, {"metadata": "no"}, {"sshKey": ""}, {"sshKey": "not a key"},
		{"sshKey": "command=\"id\" " + options["sshKey"]}, {"sshKey": options["sshKey"] + "\n" + options["sshKey"]},
		{"sshKey": strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))},
		{"sshKey": strings.Replace(options["sshKey"], "ssh-ed25519", "ssh-rsa", 1)},
		{"image": "ocid1.image.oc1.iad.unknown"}, {"image": "ocid1.image.oc1.iad.custom"}, {"image": "ocid1.image.oc1.iad.listing"}, {"image": "ocid1.image.oc1.iad.win"},
		{"image": "ocid1.image.oc1.phx.linux"}, {"subnet": "ocid1.subnet.oc1.iad.missing"}, {"subnet": "https://example.com/"},
		{"publicIP": "maybe"}, {"subnet": "ocid1.subnet.oc1.iad.private", "publicIP": "public"},
		{"subnet": "ocid1.subnet.oc1.iad.private", "availabilityDomain": "BxYz:US-ASHBURN-AD-2"},
		{"availabilityDomain": "Fake:US-ASHBURN-AD-1"}, {"shape": "BM.Standard.E5.192"}, {"shape": "VM.Standard.E5.Flex-64-1024"},
	} {
		o := maps.Clone(options)
		maps.Copy(o, override)
		c := ociLaunchClient(t, nil)
		if err := (ociDriver{}).create(t.Context(), c, CreateRequest{Name: "web", Options: o}); err == nil {
			t.Fatal("unsafe launch accepted")
		}
	}
}
