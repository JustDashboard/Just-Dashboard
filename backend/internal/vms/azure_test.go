package vms

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

const (
	azureTestSub    = "11111111-1111-1111-1111-111111111111"
	azureTestTenant = "22222222-2222-2222-2222-222222222222"
	azureTestApp    = "33333333-3333-3333-3333-333333333333"
	azureTestID     = "44444444-4444-4444-4444-444444444444"
	azureTestRoot   = "/subscriptions/" + azureTestSub + "/resourceGroups/rg-lab/providers/"
	azureTestVM     = azureVMs + "/Web_01"
	azureTestNIC    = azureNICs + "/test-nic"
	azureTestIP     = azureIPs + "/test-ip"
	azureTestSizes  = `{"value":[{"name":"Standard_D2s_v5","numberOfCores":2,"memoryInMB":8192},
		{"name":"Standard_D4s_v5","numberOfCores":4,"memoryInMB":16384},{"name":"Standard_D4as_v5","numberOfCores":4,"memoryInMB":16384}]}`
)

func azureTestInstance(state string) string {
	status := ""
	if state != "" {
		status = `{"code":"PowerState/` + state + `"}`
	}
	if state == "hibernated" {
		status = `{"code":"PowerState/deallocated"},{"code":"HibernationState/Hibernated"}`
	}
	return `{"id":"` + azureTestRoot + azureTestVM + `","name":"Web_01","location":"West US","etag":"\"v1\"",
		"properties":{"vmId":"` + azureTestID + `","provisioningState":"Succeeded","additionalCapabilities":{"hibernationEnabled":true},
		"hardwareProfile":{"vmSize":"Standard_D2s_v5"},"instanceView":{"statuses":[` + status + `]},
		"storageProfile":{"osDisk":{"name":"os-disk","osType":"Linux","diskSizeGB":32,"managedDisk":{"id":"` + azureTestRoot + `Microsoft.Compute/disks/os-disk"}}},
		"networkProfile":{"networkInterfaces":[{"id":"` + azureTestRoot + azureTestNIC + `"},{"id":"/subscriptions/other/resourceGroups/unrelated/providers/Microsoft.Network/networkInterfaces/other"}]},
		"osProfile":{"customData":"private-data"}}}`
}

func azureTestMachine(t *testing.T, state string) Machine {
	t.Helper()
	var vm azureVM
	if err := json.Unmarshal([]byte(azureTestInstance(state)), &vm); err != nil {
		t.Fatal(err)
	}
	m, err := (azureAPI{root: azureTestRoot}).machine(vm)
	if err != nil {
		t.Fatal(err)
	}
	return m
}

type azureTestTransport func(*http.Request) *http.Response

func (f azureTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r), nil
}

func azureReply(code int, body string) *http.Response {
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}
}

func azureTestCredentials() CloudCredentials {
	return CloudCredentials{"subscription": azureTestSub, "resourceGroup": "rg-lab", "tenant": azureTestTenant, "clientId": azureTestApp, "clientSecret": "secret.+&=%"}
}

func azureTestClient(t *testing.T, handler func(*http.Request, string) *http.Response) cloudClient {
	t.Helper()
	creds := azureTestCredentials()
	return cloudClient{provider: "azure", credentials: creds, client: &http.Client{Transport: azureTestTransport(func(r *http.Request) *http.Response {
		if r.URL.String() == "https://login.microsoftonline.com/"+azureTestTenant+"/oauth2/v2.0/token" {
			if r.Method != "POST" || r.Header.Get("Authorization") != "" || r.ParseForm() != nil || len(r.Form) != 4 ||
				r.Form.Get("client_id") != azureTestApp || r.Form.Get("client_secret") != "secret.+&=%" ||
				r.Form.Get("scope") != "https://management.azure.com//.default" || r.Form.Get("grant_type") != "client_credentials" {
				t.Error("incorrect Entra sign-in request")
			}
			return azureReply(200, `{"access_token":"issued.temporary-token","token_type":"Bearer"}`)
		}
		path, ok := strings.CutPrefix(r.URL.Path, azureTestRoot)
		if r.URL.Scheme != "https" || r.URL.Host != "management.azure.com" || !ok || r.Header.Get("Authorization") != "Bearer issued.temporary-token" ||
			r.URL.Query().Get("api-version") != azureVersion(path) || strings.Contains(r.URL.RawQuery, "temporary-token") {
			t.Error("wrong Azure resource scope, version or authorization")
			return azureReply(403, "")
		}
		return handler(r, path)
	})}}
}

func TestAzureScopeAndCredentials(t *testing.T) {
	d := azureDriver{}
	if err := d.validate(azureTestCredentials()); err != nil {
		t.Fatal(err)
	}
	for _, f := range d.info().Fields {
		if f.Key == "clientSecret" && !f.Secret {
			t.Error("secret marked visible")
		}
	}
	for field, value := range map[string]string{"tenant": "common", "subscription": "foo/../../other", "resourceGroup": "../another", "clientId": "abc", "clientSecret": "a\r\nb"} {
		creds := azureTestCredentials()
		creds[field] = value
		if err := d.validate(creds); err == nil {
			t.Errorf("unsafe %s accepted", field)
		}
	}
	for _, response := range []string{`{"access_token":"secret\nexample","token_type":"Bearer"}`, `{"access_token":"secret","token_type":"Basic"}`, `{"error_description":"secret"}`, `secret`} {
		c := cloudClient{provider: "azure", credentials: azureTestCredentials(), client: &http.Client{Transport: azureTestTransport(func(r *http.Request) *http.Response {
			if r.URL.Host != "login.microsoftonline.com" {
				t.Fatal("invalid bearer used")
			}
			return azureReply(200, response)
		})}}
		if _, err := d.list(t.Context(), c); err == nil || strings.Contains(err.Error(), "secret") {
			t.Error("bad token accepted or exposed")
		}
	}
}

func TestAzureInventoryAndDetail(t *testing.T) {
	d := azureDriver{}
	pageCount := 0
	c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
		if r.Method != "GET" {
			t.Error("unexpected mutation")
		}
		switch path {
		case azureVMs:
			pageCount++
			if pageCount == 1 {
				return azureReply(200, `{"value":[`+azureTestInstance("")+`],"nextLink":"https://management.azure.com`+azureTestRoot+azureVMs+`?api-version=2026-04-01&$skiptoken=opaque%26query%3D1"}`)
			}
			if r.URL.Query().Get("$skiptoken") != "opaque&query=1" || r.URL.Query().Has("query") {
				t.Error("unsafe pagination query")
			}
			return azureReply(200, `{"value":[]}`)
		case azureTestVM:
			if r.URL.Query().Get("$expand") != "instanceView" {
				t.Error("missing runtime state request")
			}
			return azureReply(200, azureTestInstance("running"))
		case azureTestNIC:
			return azureReply(200, `{"id":"`+azureTestRoot+azureTestNIC+`","name":"test-nic","properties":{"virtualMachine":{"id":"`+azureTestRoot+azureTestVM+`"},
			"macAddress":"00-11-22-33-44-55","ipConfigurations":[{"id":"`+azureTestRoot+azureTestNIC+`/ipConfigurations/ip1","properties":{"privateIPAddress":"1.2.3.4",
			"publicIPAddress":{"id":"`+azureTestRoot+azureTestIP+`"}}},{"properties":{"privateIPAddress":"invalid"}}]}}`)
		case azureTestIP:
			return azureReply(200, `{"id":"`+azureTestRoot+azureTestIP+`","name":"test-ip","properties":{"ipAddress":"192.0.2.7","ipConfiguration":{"id":"`+azureTestRoot+azureTestNIC+`/ipConfigurations/ip1"}}}`)
		case azureTestVM + "/vmSizes":
			return azureReply(200, azureTestSizes)
		case azureCollections:
			return azureReply(200, `{"value":[]}`)
		default:
			t.Errorf("unexpected read %s", path)
		}
		return azureReply(404, "")
	})
	ms, err := d.list(t.Context(), c)
	if err != nil || pageCount != 2 || len(ms) != 1 || ms[0].ID != azureTestID || ms[0].identity != azureTestID || ms[0].State != "running" {
		t.Fatalf("list %v %v", ms, err)
	}
	m, err := d.detail(t.Context(), c, ms[0])
	if err != nil || m.Project != "westus" || m.State != "running" || m.CPUs != 2 || m.MemoryMiB != 8192 || m.DiskGiB != 32 || m.OS != "Linux" ||
		m.identity != azureTestID || !slices.Equal(m.Addresses, []string{"192.0.2.7"}) || len(m.Networks) != 1 || m.Networks[0].MAC != "00:11:22:33:44:55" ||
		!slices.Equal(m.Networks[0].Addresses, []string{"1.2.3.4", "192.0.2.7"}) ||
		!slices.Contains(m.Actions, "snapshot") || !slices.Contains(m.Actions, "pause") || !strings.Contains(m.Note, "billed") {
		t.Fatalf("detail %+v %v", m, err)
	}
	data, _ := json.Marshal(m)
	if strings.Contains(string(data), "private-data") || strings.Contains(string(data), "issued.") || strings.Contains(string(data), "secret.") || c.credentials["token"] != "" {
		t.Error("exposed private data or changed saved credentials")
	}
}

func TestAzurePaginationAndScopeRefusals(t *testing.T) {
	prefix := azureARM + azureTestRoot + azureVMs + "?api-version=" + azureComputeVersion
	valid := prefix + "&$skiptoken=opaque"
	for _, link := range []string{
		strings.Replace(valid, "management.azure.com", "evil.example", 1), strings.Replace(valid, "rg-lab", "rg-other", 1),
		strings.Replace(valid, "2026-04-01", "2020-01-01", 1), strings.Replace(valid, "https:", "http:", 1),
		valid + "&extra=yes", valid + "&$skiptoken=second", valid + "#fragment", prefix, valid,
	} {
		count := 0
		c := azureTestClient(t, func(r *http.Request, path string) *http.Response {
			count++
			if path != azureVMs {
				t.Error("followed altered path")
			}
			return azureReply(200, `{"value":[],"nextLink":"`+link+`"}`)
		})
		want := 1
		if link == valid {
			want = 2
		}
		if ms, err := (azureDriver{}).list(t.Context(), c); err == nil || len(ms) != 0 || count != want {
			t.Errorf("accepted untrusted or repeated cursor, made %d calls", count)
		}
	}
	vm := azureTestInstance("running")
	for _, body := range []string{`{}`, `{"value":null}`, `{"value":[` + vm + `,` + vm + `]}`, `{"value":[` + strings.Replace(vm, "rg-lab", "other-group", 1) + `]}`, `{"value":[` + strings.Replace(vm, azureTestID, "bad/id", 1) + `]}`} {
		c := azureTestClient(t, func(r *http.Request, path string) *http.Response { return azureReply(200, body) })
		if ms, err := (azureDriver{}).list(t.Context(), c); err == nil || len(ms) != 0 {
			t.Error("accepted incomplete or ambiguous listing")
		}
	}
}
