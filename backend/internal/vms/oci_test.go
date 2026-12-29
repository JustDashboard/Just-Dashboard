package vms

import (
	"crypto"
	"crypto/md5"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
)

const (
	ociTestCompartment = "ocid1.compartment.oc1..team"
	ociTestInstance    = "ocid1.instance.oc1.iad.test"
	ociTestImage       = "ocid1.image.oc1.iad.linux"
	ociTestSubnet      = "ocid1.subnet.oc1.us-ashburn-1.subnet"
	ociTestDomain      = "BxYz:US-ASHBURN-AD-1"
	ociTestVM          = `{"id":"ocid1.instance.oc1.iad.test","compartmentId":"ocid1.compartment.oc1..team","displayName":"web","lifecycleState":"RUNNING",
		"region":"iad","availabilityDomain":"BxYz:US-ASHBURN-AD-1","shape":"VM.Standard.E5.Flex","imageId":"ocid1.image.oc1.iad.linux",
		"shapeConfig":{"ocpus":2,"vcpus":4,"memoryInGBs":12,"localDisks":0,"localDiskDescription":null,"localDisksTotalSizeInGBs":null,"localVolumeSizeInGBs":null},
		"metadata":{"user_data":"do-not-return"},"freeformTags":{"secret":"do-not-return"}}`
	ociTestLinux = `{"id":"ocid1.image.oc1.iad.linux","displayName":"Oracle-Linux-9","operatingSystem":"Oracle Linux","operatingSystemVersion":"9","lifecycleState":"AVAILABLE","compartmentId":null}`
	ociTestShape = `{"shape":"VM.Standard.E5.Flex","isFlexible":true,"ocpuOptions":{"min":1,"max":64},
		"memoryOptions":{"minInGBs":1,"maxInGBs":1024,"minPerOcpuInGBs":1,"maxPerOcpuInGBs":64}}`
)

var (
	ociFixtureKey = sync.OnceValues(func() (*rsa.PrivateKey, error) { return rsa.GenerateKey(rand.Reader, 2048) })
	ociSignature  = regexp.MustCompile(`^Signature version="1",keyId="([^"]+)",algorithm="rsa-sha256",headers="([^"]+)",signature="([^"]+)"$`)
)

func ociTestCredentials(t *testing.T) (CloudCredentials, *rsa.PrivateKey) {
	t.Helper()
	key, err := ociFixtureKey()
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	var fingerprint []string
	for _, b := range md5.Sum(der) {
		fingerprint = append(fingerprint, fmt.Sprintf("%02x", b))
	}
	return CloudCredentials{
		"region": "us-ashburn-1", "tenancy": "ocid1.tenancy.oc1..org", "user": "ocid1.user.oc1..worker",
		"compartment": ociTestCompartment, "fingerprint": strings.Join(fingerprint, ":"),
		"privateKey": string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(key)})),
	}, key
}

type ociTestTransport func(*http.Request) *http.Response

func (fn ociTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r), nil }

func ociReply(body string, headers ...string) *http.Response {
	h := http.Header{}
	for i := 0; i < len(headers); i += 2 {
		h.Add(headers[i], headers[i+1])
	}
	return &http.Response{StatusCode: http.StatusOK, Header: h, Body: io.NopCloser(strings.NewReader(body))}
}

// Verify against the request actually observed by the transport, including
// opaque pagination tokens and bodyless POSTs.
func ociTestClient(t *testing.T, reply func(*http.Request, string, []byte) *http.Response) cloudClient {
	t.Helper()
	creds, key := ociTestCredentials(t)
	return cloudClient{provider: "oci", credentials: creds, client: &http.Client{Transport: ociTestTransport(func(r *http.Request) *http.Response {
		t.Helper()
		path, ok := strings.CutPrefix(r.URL.Path, "/20160918")
		host := "iaas.us-ashburn-1.oraclecloud.com"
		if path == "/availabilityDomains" {
			host = "identity.us-ashburn-1.oci.oraclecloud.com"
		}
		if !ok || r.URL.Scheme != "https" || r.URL.Host != host || strings.Contains(r.URL.RawQuery, "+") {
			t.Fatal("wrong OCI destination or encoding")
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Fatal(err)
		}
		h := r.Header
		if _, err := http.ParseTime(h.Get("Date")); err != nil {
			t.Fatal("missing OCI date")
		}
		match := ociSignature.FindStringSubmatch(h.Get("Authorization"))
		if match == nil || match[1] != creds["tenancy"]+"/"+creds["user"]+"/"+creds["fingerprint"] {
			t.Fatal("invalid key identifier or signature syntax")
		}
		names := "(request-target) host date"
		if r.Method == http.MethodPost || r.Method == http.MethodPut {
			names += " content-type content-length x-content-sha256"
			sum := sha256.Sum256(body)
			if h.Get("Content-Type") != "application/json" || h.Get("Content-Length") != strconv.Itoa(len(body)) ||
				r.ContentLength != int64(len(body)) || h.Get("X-Content-Sha256") != base64.StdEncoding.EncodeToString(sum[:]) {
				t.Fatal("incorrect OCI body headers")
			}
		}
		if r.Method == http.MethodPost {
			names += " opc-retry-token"
			if h.Get("opc-retry-token") == "" {
				t.Fatal("missing OCI retry token")
			}
		}
		if h.Get("If-Match") != "" {
			names += " if-match"
		}
		if match[2] != names {
			t.Fatalf("incorrect signed headers %q", match[2])
		}
		var lines []string
		for _, name := range strings.Fields(match[2]) {
			value := h.Get(name)
			switch name {
			case "(request-target)":
				value = strings.ToLower(r.Method) + " " + r.URL.RequestURI()
			case "host":
				value = r.Host
			}
			lines = append(lines, name+": "+value)
		}
		sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
		sig, err := base64.StdEncoding.DecodeString(match[3])
		if err != nil || rsa.VerifyPKCS1v15(&key.PublicKey, crypto.SHA256, sum[:], sig) != nil {
			t.Fatal("OCI signature did not cover the observed request")
		}
		return reply(r, path, body)
	})}}
}

func TestOCIConnection(t *testing.T) {
	d := ociDriver{}
	p := d.info()
	creds, key := ociTestCredentials(t)
	if !p.Cloud || p.ID != "oci" || p.Create != "cloud" || !validConnectionFields(p.Fields, creds) || d.validate(creds) != nil {
		t.Fatal("cannot use OCI credentials")
	}
	if !slices.ContainsFunc(p.Fields, func(f CloudField) bool { return f.Key == "privateKey" && f.Secret && f.Multiline }) {
		t.Fatal("signing key field would expose a secret")
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	flat := strings.ReplaceAll(string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der})), "\n", "") + "OCI_API_KEY"
	values := maps.Clone(creds)
	values["privateKey"], values["compartment"] = flat, creds["tenancy"]
	values["fingerprint"] = strings.ToUpper(values["fingerprint"])
	if err := d.validate(values); err != nil {
		t.Fatal(err)
	}
	for field, bad := range map[string][]string{
		"region":      {"us-gov-ashburn-1", "us-ashburn-1.attacker.example", "eu-jovanovac-1"},
		"compartment": {"ocid1.tenancy.oc1..other", "ocid1.compartment.oc1..other/../../foo"},
		"user":        {"ocid1.user.oc1..user\na", "ocid1.user.oc1..user\"", creds["tenancy"]},
		"tenancy":     {"ocid1.tenancy.oc1.iad.name", "ocid1.tenancy.oc2..name"},
		"privateKey":  {creds["privateKey"] + flat, "not-a-key", "-----BEGIN ENCRYPTED PRIVATE KEY-----"},
		"fingerprint": {"x", strings.Repeat("00:", 15) + "00"},
	} {
		for _, value := range bad {
			invalid := maps.Clone(creds)
			invalid[field] = value
			if err := d.validate(invalid); err == nil || strings.Contains(err.Error(), "BEGIN") {
				t.Errorf("unsafe %s validation", field)
			}
		}
	}
	seen := map[string]bool{}
	for _, region := range ociRegions {
		if seen[region.Value] || ociHost(region.Value) == "" || ociIdentityHost(region.Value) == "" {
			t.Fatalf("bad region %s", region.Value)
		}
		seen[region.Value] = true
	}
	if len(seen) != 45 || ociHost("eu-jovanovac-1") != "iaas.eu-jovanovac-1.oraclecloud20.com" || ociHost("other") != "" {
		t.Fatal("wrong commercial OCI region or realm")
	}
	c := cloudClient{provider: "oci", credentials: creds}
	for _, raw := range []string{
		"http://iaas.us-ashburn-1.oraclecloud.com/20160918/instances",
		"https://iaas.us-phoenix-1.oraclecloud.com/20160918/instances",
		"https://identity.us-ashburn-1.oci.oraclecloud.com/20160918/users",
		"https://iaas.us-ashburn-1.oraclecloud.com.attacker.example/20160918/instances",
		"https://iaas.us-ashburn-1.oraclecloud.com/20160918/../../users",
	} {
		if u, err := url.Parse(raw); err != nil || c.allowedEndpoint(u) {
			t.Errorf("unsafe endpoint %s", raw)
		}
	}
}

func TestOCIPagedInventory(t *testing.T) {
	const next = "https://bad.example/?x=+ /&y=9"
	calls := 0
	c := ociTestClient(t, func(r *http.Request, path string, body []byte) *http.Response {
		calls++
		query := r.URL.Query()
		if r.Method != "GET" || path != "/instances" || query.Get("compartmentId") != ociTestCompartment || query.Get("limit") != "100" || len(body) != 0 {
			t.Fatal("wrong scope for ListInstances")
		}
		if calls == 1 && !query.Has("page") {
			return ociReply("[]", "opc-next-page", next)
		}
		if calls != 2 || query.Get("page") != next || len(query) != 3 {
			t.Fatal("page token changed the request")
		}
		return ociReply("[" + ociTestVM + "," +
			strings.NewReplacer(".iad.test", ".iad.bare", "VM.Standard.E5.Flex", "BM.Standard.E5.192").Replace(ociTestVM) + "," +
			strings.NewReplacer(".iad.test", ".iad.gone", "RUNNING", "TERMINATED").Replace(ociTestVM) + "]")
	})
	machines, err := (ociDriver{}).list(t.Context(), c)
	if err != nil || calls != 2 || len(machines) != 1 {
		t.Fatalf("inventory: %v, %d calls, %d machines", err, calls, len(machines))
	}
	m := machines[0]
	if m.ID != ociTestInstance || m.Name != "web" || m.CPUs != 4 || m.MemoryMiB != 12288 || m.State != "running" || !slices.Equal(m.Actions, []string{"force-stop"}) {
		t.Fatalf("unexpected VM: %+v", m)
	}
	if data, _ := json.Marshal(m); strings.Contains(string(data), "do-not-return") {
		t.Fatal("metadata leaked")
	}
}

func TestOCIRejectsIncompleteInventory(t *testing.T) {
	for _, tc := range []struct {
		data    string
		headers []string
	}{
		{"null", nil}, {"not-json-secret", nil},
		{"[" + ociTestVM + "," + ociTestVM + "]", nil},
		{"[" + strings.Replace(ociTestVM, ociTestCompartment, "ocid1.compartment.oc1..other", 1) + "]", nil},
		{"[" + strings.Replace(ociTestVM, ".iad.test", ".phx.test", 1) + "]", nil},
		{"[" + strings.Replace(ociTestVM, ".iad.test", ".iad.test/../other", 1) + "]", nil},
		{"[]", []string{"opc-next-page", "loop"}}, {"[]", []string{"opc-next-page", ""}}, {"[]", []string{"opc-next-page", "a", "opc-next-page", "b"}},
	} {
		calls := 0
		c := ociTestClient(t, func(*http.Request, string, []byte) *http.Response {
			calls++
			return ociReply(tc.data, tc.headers...)
		})
		if got, err := (ociDriver{}).list(t.Context(), c); err == nil || got != nil || calls > 2 || strings.Contains(err.Error(), "secret") {
			t.Fatalf("ambiguous or incomplete response accepted: %v", err)
		}
	}
	for _, status := range []int{302, 401, 403, 429, 500} {
		calls := 0
		c := ociTestClient(t, func(*http.Request, string, []byte) *http.Response {
			calls++
			resp := ociReply("secret", "Location", "https://another.example/steal")
			resp.StatusCode = status
			return resp
		})
		if _, err := (ociDriver{}).list(t.Context(), c); err == nil || calls != 1 || strings.Contains(err.Error(), "secret") {
			t.Fatalf("unsafe error handling for HTTP %d", status)
		}
	}
}

func TestOCIPaginationLimit(t *testing.T) {
	calls := 0
	c := ociTestClient(t, func(r *http.Request, path string, _ []byte) *http.Response {
		calls++
		if calls > 20 {
			t.Fatal("unbounded pagination")
		}
		return ociReply("[]", "opc-next-page", strconv.Itoa(calls))
	})
	if got, err := (ociDriver{}).list(t.Context(), c); err == nil || got != nil || calls != 20 {
		t.Fatal("partial inventory returned when page limit was reached")
	}
}
