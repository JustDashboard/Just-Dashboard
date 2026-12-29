package vms

import (
	"encoding/json"
	"maps"
	"net/http"
	"strings"
	"testing"
)

const linodeTestKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f"

func TestLinodeCreateUsesProfileKeyAndAccountNetwork(t *testing.T) {
	d := linodeDriver{}
	mode, available, posts := "linode_only", true, 0
	backupSetting, backupResult := "false", "false"
	imageSize := "2500"
	lastRead := ""
	missingID := false
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		if r.Method == "GET" {
			lastRead = r.URL.Path
		}
		switch r.Method + " " + r.URL.RequestURI() {
		case "GET /v4/profile/sshkeys?page_size=200&page=1":
			return 200, linodePage(1, 1, 2, `{"id":71,"label":"Laptop","ssh_key":"`+linodeTestKey+` hidden-comment"},
				{"id":72,"label":"Not a key","ssh_key":"malformed"}`)
		case "GET /v4/regions?page_size=200&page=1":
			return 200, linodePage(1, 1, 3, `{"id":"us-east","label":"Newark, NJ, USA","status":"ok","site_type":"core","capabilities":["Linodes"]},
				{"id":"us-west","label":"Unavailable","status":"outage","site_type":"core","capabilities":["Linodes"]},
				{"id":"us-old","label":"Retired","status":"ok","site_type":"distributed","capabilities":["Linodes"]}`)
		case "GET /v4/linode/types?page_size=200&page=1":
			return 200, linodePage(1, 1, 2, `{"id":"g6-standard-1","label":"Linode 2 GB","memory":2048,"disk":51200,"vcpus":1},
				{"id":"g5-standard-1","label":"Previous","memory":2048,"disk":51200,"vcpus":1,"successor":"g6-standard-1"}`)
		case "GET /v4/images?page_size=200&page=1":
			return 200, linodePage(1, 1, 3, `{"id":"linode/debian13","label":"Debian 13","is_public":true,"status":"available","size":`+imageSize+`},
				{"id":"private/123","label":"Custom","is_public":false,"status":"available","size":7000},
				{"id":"linode/debian8","label":"Debian 8","is_public":true,"status":"available","size":2500,"deprecated":true}`)
		case "GET /v4/regions/us-east/availability":
			if available {
				return 200, `[{"region":"us-east","plan":"g6-standard-1","available":true}]`
			}
			return 200, `[{"region":"us-east","plan":"g6-standard-1","available":false},{"region":"us-west","plan":"g6-standard-1","available":true}]`
		case "GET /v4/account/settings":
			if backupSetting == "" {
				return 200, `{"interfaces_for_new_linodes":"` + mode + `"}`
			}
			return 200, `{"interfaces_for_new_linodes":"` + mode + `","backups_enabled":` + backupSetting + `}`
		case "POST /v4/linode/instances":
			posts++
			if lastRead != "/v4/account/settings" {
				t.Fatal("account setting was not rechecked immediately before creation")
			}
			network := `"interface_generation":"legacy_config"`
			if strings.HasPrefix(mode, "linode_") {
				network = `"interface_generation":"linode","interfaces":[{"public":{"ipv4":{"addresses":[{"address":"auto"}]}}}]`
			}
			checkVultrLinodeBody(t, r, `{"label":"example","region":"us-east","image":"linode/debian13",
				"type":"g6-standard-1","booted":true,"swap_size":512,"backups_enabled":`+backupSetting+`,"authorized_keys":["`+linodeTestKey+`"],`+network+`}`)
			if missingID {
				return 200, `{"message":"hidden"}`
			}
			return 200, `{"id":43,"status":"provisioning","backups":{"enabled":` + backupResult + `}}`
		default:
			t.Fatalf("unexpected %s %s", r.Method, r.URL)
			return 500, ""
		}
	})
	fields, err := d.choices(t.Context(), c)
	if err != nil || len(fields) != 5 {
		t.Fatalf("choices: %+v %v", fields, err)
	}
	options := make(map[string]string)
	for _, f := range fields {
		if len(f.Options) != 1 || f.Optional {
			t.Fatalf("included unavailable options %+v", f)
		}
		options[f.Key] = f.Options[0].Value
	}
	if options["backups"] != "disabled" {
		t.Fatal("did not offer the account default for automatic backups")
	}
	data, _ := json.Marshal(fields)
	if strings.Contains(string(data), "hidden-comment") || strings.Contains(string(data), linodeTestKey) {
		t.Fatal("SSH key escaped the adapter")
	}
	req := CreateRequest{Name: "example", Options: options}
	for _, setting := range []string{"linode_only", "legacy_config_only", "linode_default_but_legacy_config_allowed", "legacy_config_default_but_linode_allowed"} {
		mode = setting
		before := posts
		if err := d.create(t.Context(), c, req); err != nil || posts != before+1 {
			t.Fatalf("create %s: %v (%d requests)", setting, err, posts)
		}
	}
	for key, value := range map[string]string{"region": "us-old", "image": "private/123", "sshKey": "72", "plan": "g5-standard-1",
		"backups": "enabled", "metadata": "unsafe", "stackscript_id": "1", "root_pass": "not allowed", "authorized_keys": linodeTestKey} {
		bad := req
		bad.Options = maps.Clone(req.Options)
		bad.Options[key] = value
		if err := d.create(t.Context(), c, bad); err == nil || posts != 4 {
			t.Fatalf("accepted %s", key)
		}
	}
	for _, name := range []string{"x", "my--server", "bad/path"} {
		if err := d.create(t.Context(), c, CreateRequest{Name: name, Options: options}); err == nil || posts != 4 {
			t.Fatalf("accepted name %q", name)
		}
	}
	available = false
	if err := d.create(t.Context(), c, req); err == nil || posts != 4 {
		t.Fatal("created using an unavailable plan")
	}
	mode, available = "unknown", true
	if err := d.create(t.Context(), c, req); err == nil || posts != 4 {
		t.Fatal("created with unknown network defaults")
	}
	mode, missingID = "linode_only", true
	if err := d.create(t.Context(), c, req); err == nil || posts != 5 || strings.Contains(err.Error(), "hidden") {
		t.Fatalf("unsafe creation acknowledgement: %v / %d", err, posts)
	}
	missingID = false
	for _, setting := range []string{"", "null", `"true"`} {
		backupSetting = setting
		if fields, err := d.choices(t.Context(), c); err == nil || len(fields) != 0 {
			t.Fatal("offered creation with an unknown automatic backup setting")
		}
		if err := d.create(t.Context(), c, req); err == nil || posts != 5 {
			t.Fatal("created with an unknown automatic backup setting")
		}
	}
	backupSetting, backupResult = "true", "true"
	if err := d.create(t.Context(), c, req); err == nil || posts != 5 {
		t.Fatal("created when mandatory paid backups changed after review")
	}
	fields, err = d.choices(t.Context(), c)
	if err != nil || len(fields) != 5 || fields[4].Key != "backups" || fields[4].Optional || len(fields[4].Options) != 1 ||
		fields[4].Options[0].Value != "enabled" || !strings.Contains(fields[4].Options[0].Label, "additional charge") {
		t.Fatalf("mandatory charges missing from review: %+v, %v", fields, err)
	}
	delete(options, "backups")
	if err := d.create(t.Context(), c, req); err == nil || posts != 5 {
		t.Fatal("created without explicit backup confirmation")
	}
	options["backups"] = fields[4].Options[0].Value
	imageSize = "50689"
	if err := d.create(t.Context(), c, req); err == nil || posts != 5 {
		t.Fatal("created without room for the full 512 MB of swap")
	}
	imageSize = "50688"
	if err := d.create(t.Context(), c, req); err != nil || posts != 6 {
		t.Fatalf("confirmed backups with exactly enough space for swap: %v / %d", err, posts)
	}
	backupSetting = "false"
	if err := d.create(t.Context(), c, req); err == nil || posts != 6 {
		t.Fatal("created when mandatory backups were disabled after review")
	}
	options["backups"] = "disabled"
	if err := d.create(t.Context(), c, req); err == nil || posts != 7 || !strings.Contains(err.Error(), "charges") {
		t.Fatalf("did not report an unexpected backup charge without retry: %v / %d", err, posts)
	}
}

func TestLinodeProfileKeysRejectOptionsAndExtraLines(t *testing.T) {
	for _, raw := range []string{"", "not a key", `command="anything" ` + linodeTestKey, linodeTestKey + "\n" + linodeTestKey, linodeTestKey + "\x00"} {
		if key := (linodeKey{ID: 1, Public: raw}).authorizedKey(); key != "" {
			t.Fatal("accepted malformed or restricted profile key")
		}
	}
}

func TestLinodeAndVultrConnections(t *testing.T) {
	for _, d := range []cloudDriver{linodeDriver{}, vultrDriver{}} {
		p := d.info()
		if !p.Cloud || p.Create != "cloud" || len(p.Fields) != 1 || p.Fields[0].Key != "token" || !p.Fields[0].Secret || p.Fields[0].Optional ||
			!strings.HasPrefix(p.SetupURL, "https://") || d.validate(CloudCredentials{"token": strings.Repeat("a", 64)}) != nil {
			t.Fatalf("invalid connection description %+v", p)
		}
		for _, value := range []string{"", "fake\r\nbad", "Bearer fake", "\x00bad", " leading", strings.Repeat("x", 1024)} {
			if err := d.validate(CloudCredentials{"token": value}); err == nil {
				t.Fatalf("%s accepted a malformed token", p.ID)
			}
		}
	}
}

func TestLinodeAndVultrEmptyAndDeniedInventory(t *testing.T) {
	for _, test := range []struct {
		driver cloudDriver
		client cloudClient
	}{
		{linodeDriver{}, linodeTestClient(t, func(*http.Request) (int, string) { return 200, linodePage(1, 1, 0, "") })},
		{vultrDriver{}, vultrTestClient(t, func(*http.Request) (int, string) { return 200, vultrPage("instances", 0, "", "") })},
	} {
		if machines, err := test.driver.list(t.Context(), test.client); err != nil || len(machines) != 0 {
			t.Fatalf("%s empty account: %v / %v", test.driver.info().ID, machines, err)
		}
	}
	denied := func(*http.Request) (int, string) {
		return 403, `{"error":"hidden token","errors":[{"reason":"hidden token"}]}`
	}
	for _, test := range []struct {
		driver cloudDriver
		client cloudClient
	}{
		{linodeDriver{}, linodeTestClient(t, denied)}, {vultrDriver{}, vultrTestClient(t, denied)},
	} {
		if machines, err := test.driver.list(t.Context(), test.client); err == nil || len(machines) != 0 || strings.Contains(err.Error(), "hidden") {
			t.Fatalf("%s denied account: %v / %v", test.driver.info().ID, machines, err)
		}
	}
}
