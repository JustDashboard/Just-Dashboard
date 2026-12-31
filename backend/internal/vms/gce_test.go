package vms

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"
)

const (
	gceTestRoot     = "/compute/v1/projects/demo-project"
	gceTestPath     = "/zones/us-west1-b/instances/web"
	gceTestDiskPath = "/zones/us-west1-b/disks/web-root"
	gceTestDisk     = `{"name":"web-root","id":"123","status":"READY","sizeGb":"32",
	"selfLink":"https://www.googleapis.com` + gceTestRoot + gceTestDiskPath + `",
	"type":"https://www.googleapis.com` + gceTestRoot + `/zones/us-west1-b/diskTypes/pd-balanced",
	"users":["https://www.googleapis.com` + gceTestRoot + gceTestPath + `"]}`
	gceTestVM = `{"id":"18446744073709551615","name":"web","zone":"https://www.googleapis.com/compute/v1/projects/demo-project/zones/us-west1-b",
	"machineType":"https://compute.googleapis.com/compute/v1/projects/demo-project/zones/us-west1-b/machineTypes/n2-standard-2","status":"RUNNING",
	"disks":[{"boot":true,"deviceName":"root","autoDelete":true,"diskSizeGb":"32","type":"PERSISTENT","source":"https://www.googleapis.com` + gceTestRoot + gceTestDiskPath + `","licenses":["projects/debian-cloud/global/licenses/debian-12-bookworm"]}],
	"metadata":{"items":[{"key":"secret","value":"never-return"}]},
	"networkInterfaces":[{"name":"nic0","network":"projects/demo-project/global/networks/default","networkIP":"1.2.3.4","ipv6Address":"2001:db8::2",
	"accessConfigs":[{"natIP":"192.0.2.5"},{"natIP":"invalid"}],"ipv6AccessConfigs":[{"externalIpv6":"2001:db8::1"}]}]}`
	gceTestImage = `{"id":"234","name":"backup","description":"Just Dashboard instance 18446744073709551615","status":"READY",
	"sourceInstance":"projects/demo-project/zones/us-west1-b/instances/web","creationTimestamp":"2026-10-10T10:10:10Z"}`
)

type gceTestTransport func(*http.Request) *http.Response

func (f gceTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r), nil
}

func gceReply(data string) *http.Response {
	return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(data))}
}

func gceTestClient(t *testing.T, handler func(*http.Request, string) string) cloudClient {
	t.Helper()
	return gceResponseClient(t, func(r *http.Request, path string) *http.Response {
		return gceReply(handler(r, path))
	})
}

func gceResponseClient(t *testing.T, handler func(*http.Request, string) *http.Response) cloudClient {
	t.Helper()
	return cloudClient{provider: "gce", credentials: CloudCredentials{"token": "access-token", "project": "demo-project"},
		client: &http.Client{Transport: gceTestTransport(func(r *http.Request) *http.Response {
			if r.URL.Scheme != "https" || r.URL.Host != "compute.googleapis.com" || !strings.HasPrefix(r.URL.Path, gceTestRoot+"/") ||
				r.Header.Get("Authorization") != "Bearer access-token" || strings.Contains(r.URL.RawQuery, "access-token") {
				t.Fatal("unexpected Google destination or authorization")
			}
			return handler(r, strings.TrimPrefix(r.URL.Path, gceTestRoot))
		})}}
}

func TestGCEServiceAccount(t *testing.T) {
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	account := gceAccount{Type: "service_account", Email: "dash@demo-project.iam.gserviceaccount.com", KeyID: strings.Repeat("a", 40),
		Key: string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), TokenURI: gceTokenURL, Universe: "googleapis.com"}
	data, _ := json.Marshal(account)
	creds := CloudCredentials{"project": "demo-project", "serviceAccount": string(data)}
	d := gceDriver{}
	if err := d.validate(creds); err != nil {
		t.Fatal(err)
	}
	for _, f := range d.info().Fields {
		if f.Key != "project" && (!f.Secret || !f.Optional) {
			t.Error("key or token would be visible")
		}
	}
	requests := 0
	c := cloudClient{provider: "gce", credentials: creds, client: &http.Client{Transport: gceTestTransport(func(r *http.Request) *http.Response {
		requests++
		switch requests {
		case 1:
			if r.URL.String() != gceTokenURL || r.Method != "POST" || r.Header.Get("Authorization") != "" ||
				r.ParseForm() != nil || r.Form.Get("grant_type") != "urn:ietf:params:oauth:grant-type:jwt-bearer" || len(r.Form) != 2 {
				t.Fatal("invalid token exchange")
			}
			parts := strings.Split(r.Form.Get("assertion"), ".")
			if len(parts) != 3 {
				t.Fatal("missing signed assertion")
			}
			decode := base64.RawURLEncoding.DecodeString
			head, _ := decode(parts[0])
			body, _ := decode(parts[1])
			signature, _ := decode(parts[2])
			hash := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
			var header struct{ Alg, Typ, Kid string }
			var claims struct {
				Iss, Scope, Aud string
				Exp, Iat        int64
			}
			if json.Unmarshal(head, &header) != nil || header.Alg != "RS256" || header.Typ != "JWT" || header.Kid != account.KeyID ||
				json.Unmarshal(body, &claims) != nil || claims.Iss != account.Email || claims.Scope != "https://www.googleapis.com/auth/compute" ||
				claims.Aud != gceTokenURL || claims.Exp-claims.Iat != 300 || claims.Exp <= time.Now().Unix() ||
				rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA256, hash[:], signature) != nil {
				t.Fatal("invalid signature or JWT claims")
			}
			return gceReply(`{"token_type":"Bearer","access_token":"temporary-token"}`)
		case 2:
			if r.URL.Host != "compute.googleapis.com" || r.URL.Path != gceTestRoot+"/aggregated/instances" || r.Header.Get("Authorization") != "Bearer temporary-token" {
				t.Fatal("wrong API request")
			}
			return gceReply(`{"warning":{"code":"NO_RESULTS_ON_PAGE"}}`)
		default:
			t.Fatal("unexpected request")
		}
		return nil
	})}}
	if _, err := d.list(t.Context(), c); err != nil || requests != 2 || creds["token"] != "" {
		t.Fatalf("sign-in failed or changed stored credentials: %v", err)
	}
	for _, invalid := range []CloudCredentials{
		{"project": "../demo-project", "token": "token"}, {"project": "demo-project", "token": "\nsecret"},
		{"project": "demo-project", "token": "ok", "serviceAccount": string(data)},
		{"project": "demo-project", "serviceAccount": strings.Replace(string(data), gceTokenURL, "https://other.example/token", 1)},
		{"project": "demo-project", "serviceAccount": strings.Replace(string(data), "service_account", "external_account", 1)},
		{"project": "demo-project", "serviceAccount": strings.Replace(string(data), "PRIVATE KEY", "INVALID", 1)},
	} {
		if err := d.validate(invalid); err == nil {
			t.Error("invalid credential accepted")
		}
	}
}

func TestGCEInventoryAndDetail(t *testing.T) {
	d := gceDriver{}
	pages := 0
	c := gceTestClient(t, func(r *http.Request, path string) string {
		if r.Method != "GET" {
			t.Fatal("unexpected mutation")
		}
		switch path {
		case "/aggregated/instances":
			pages++
			if pages == 1 {
				return `{"items":{"zones/us-west1-b":{"instances":[` + gceTestVM + `]}},"nextPageToken":"opaque&evil=1+two"}`
			}
			if r.URL.Query().Get("pageToken") != "opaque&evil=1+two" || r.URL.Query().Has("evil") {
				t.Fatal("raw page token in query")
			}
			return `{"items":{"zones/us-east1-a":{"warning":{"code":"NO_RESULTS_ON_PAGE"}}}}`
		case gceTestPath:
			return gceTestVM
		case gceTestDiskPath:
			return gceTestDisk
		case "/zones/us-west1-b/machineTypes/n2-standard-2":
			return `{"name":"n2-standard-2","guestCpus":2,"memoryMb":8192}`
		case "/global/machineImages":
			if !strings.Contains(r.URL.Query().Get("filter"), "18446744073709551615") {
				t.Fatal("missing VM identity filter")
			}
			return `{"items":[` + gceTestImage + `,` + strings.Replace(gceTestImage, "18446744073709551615", "9", 1) + `,` + strings.Replace(gceTestImage, "demo-project", "other-project", 1) + `]}`
		}
		t.Fatalf("unexpected path %s", path)
		return ""
	})
	machines, err := d.list(t.Context(), c)
	if err != nil || len(machines) != 1 || pages != 2 || machines[0].identity != "18446744073709551615" || slices.Contains(machines[0].Actions, "snapshot") {
		t.Fatalf("list %v %v", machines, err)
	}
	m, err := d.detail(t.Context(), c, machines[0])
	if err != nil || m.Project != "us-west1-b" || m.State != "running" || m.CPUs != 2 || m.MemoryMiB != 8192 || m.DiskGiB != 32 ||
		m.identity != machines[0].identity || m.OS != "debian-12-bookworm" || len(m.Networks) != 1 || !slices.Equal(m.Addresses, []string{"192.0.2.5", "2001:db8::1"}) ||
		!slices.Equal(m.Networks[0].Addresses, []string{"1.2.3.4", "2001:db8::2", "192.0.2.5", "2001:db8::1"}) || !slices.Contains(m.Actions, "snapshot") ||
		len(m.Snapshots) != 1 || m.Snapshots[0].ID != "234" || !slices.Contains(m.Actions, "pause") || !slices.Contains(m.Actions, "delete-snapshot") {
		t.Fatalf("detail %+v %v", m, err)
	}
	data, _ := json.Marshal(m)
	if strings.Contains(string(data), "never-return") || strings.Contains(string(data), "access-token") {
		t.Error("exposed private data")
	}
}

func TestGCERejectsIncompleteOrAmbiguousInventory(t *testing.T) {
	for _, body := range []string{
		`{}`, `{"items":{},"unreachables":["zone"]}`, `{"items":{},"nextPageToken":"repeat"}`,
		`{"items":{"zones/us-west1-b":{"warning":{"code":"UNREACHABLE"}}}}`,
		`{"items":{"zones/us-west1-b":{"instances":[` + gceTestVM + `,` + gceTestVM + `]}}}`,
		`{"items":{"zones/us-west1-b":{"instances":[` + strings.Replace(gceTestVM, "demo-project", "wrong-project", 1) + `]}}}`,
		`{"items":{"zones/us-west1-c":{"instances":[` + gceTestVM + `]}}}`,
		`{"items":{"zones/us-west1-b":{"instances":[` + strings.Replace(gceTestVM, "18446744073709551615", "1/..", 1) + `]}}}`,
	} {
		count := 0
		c := gceTestClient(t, func(*http.Request, string) string { count++; return body })
		if v, err := (gceDriver{}).list(t.Context(), c); err == nil || len(v) != 0 || count > 2 {
			t.Fatalf("unsafe partial inventory: %v %v count %d", v, err, count)
		}
	}
}
