package vms

import (
	"crypto/ed25519"
	"crypto/rsa"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"math/big"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

const (
	upcloudVM         = "00112233-4455-4677-8899-000000000001"
	upcloudDiskID     = "01112233-4455-4677-8899-000000000002"
	upcloudBackupID   = "01112233-4455-4677-8899-000000000003"
	upcloudImageID    = "01112233-4455-4677-8899-000000000004"
	upcloudOther      = "00112233-4455-4677-8899-000000000005"
	upcloudPage       = "?limit=100&order_by=asc&sort_by=title&offset=0"
	upcloudServerURL  = "/server/" + upcloudVM
	upcloudTestSecret = "ucat_0000000000MOCK000000000000"
	upcloudOK         = `{"server":{"uuid":"` + upcloudVM + `"}}`
	upcloudDetails    = `{"server":{"uuid":"` + upcloudVM + `","title":"web","zone":"fi-hel1","state":"stopped","core_number":"1","memory_amount":"1024",
		"plan":"PREMIUM-1xCPU-1GB","remote_access_password":"dont-copy","password":"dont-copy","user_data":"dont-copy",
		"networking":{"interfaces":{"interface":[{"type":"public","mac":"00:11:22:33:44:55","ip_addresses":{"ip_address":[
			{"address":"192.0.2.1"},{"address":"2001:db8::1"},{"address":"bad"},{"address":"127.0.0.1"},{"address":"fe80::1%eth0"},
			{"address":"192.0.2.3","server":"` + upcloudOther + `"},{"address":"192.0.2.4","zone":"de-fra1"}]}}]}},
		"ip_addresses":{"ip_address":[{"access":"public","address":"192.0.2.1"},{"access":"utility","address":"10.0.0.1"}]},
		"storage_devices":{"storage_device":[{"type":"disk","storage":"` + upcloudDiskID + `","storage_size":25,"storage_tier":"maxiops","storage_title":"root","boot_disk":"1"}]}}}`
	upcloudSourceReply = `{"storage":{"uuid":"` + upcloudDiskID + `","state":"online","zone":"fi-hel1","type":"normal","access":"private","size":25,
		"servers":{"server":["` + upcloudVM + `"]},"backups":{"backup":["` + upcloudBackupID + `"]}}}`
	upcloudBackup = `{"uuid":"` + upcloudBackupID + `","title":"before","state":"online","created":"2026-08-26T09:20:00Z","type":"backup",
		"access":"private","origin":"` + upcloudDiskID + `","zone":"fi-hel1","size":25,"servers":{"server":[]}}`
	upcloudPlansReply = `{"plans":{"plan":[
		{"name":"PREMIUM-1xCPU-1GB","current_offering":"yes","family":"premium","core_number":1,"memory_amount":1024,"storage_size":25,"storage_tier":"maxiops"},
		{"name":"PREMIUM-2xCPU-4GB","current_offering":"yes","family":"premium","core_number":2,"memory_amount":4096,"storage_size":50,"storage_tier":"maxiops"},
		{"name":"STARTER-2xCPU-4GB","current_offering":"yes","family":"starter","core_number":2,"memory_amount":4096,"storage_size":50,"storage_tier":"standard"},
		{"name":"GPU-1","current_offering":"yes","family":"gpu","core_number":2,"memory_amount":4096,"storage_size":25,"storage_tier":"maxiops"},
		{"name":"OLD","current_offering":"no","family":"general_purpose","core_number":1,"memory_amount":1024,"storage_size":25,"storage_tier":"maxiops"}]}}`
)

type upcloudTransport func(*http.Request) (*http.Response, error)

func (tr upcloudTransport) RoundTrip(req *http.Request) (*http.Response, error) { return tr(req) }

type upcloudStep struct {
	method, path, body string
	status             int
	response           string
}

func upcloudRead(path, reply string) upcloudStep {
	return upcloudStep{"GET", path, "", 200, reply}
}

func upcloudFixtureMachine(t *testing.T, raw string) Machine {
	t.Helper()
	var response struct{ Server upcloudServer }
	if err := json.Unmarshal([]byte(raw), &response); err != nil {
		t.Fatal(err)
	}
	m, err := response.Server.machine()
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func upcloudTestClient(t *testing.T, steps ...upcloudStep) cloudClient {
	t.Helper()
	i := 0
	t.Cleanup(func() {
		if i != len(steps) {
			t.Errorf("UpCloud called %d of %d endpoints", i, len(steps))
		}
	})
	tr := upcloudTransport(func(r *http.Request) (*http.Response, error) {
		t.Helper()
		if i >= len(steps) {
			t.Fatalf("unexpected %s %s", r.Method, r.URL.Path)
		}
		want := steps[i]
		i++
		if r.Method != want.method || r.URL.Scheme != "https" || r.URL.Host != "api.upcloud.com" || r.URL.RequestURI() != "/1.3"+want.path ||
			r.Header.Get("Authorization") != "Bearer "+upcloudTestSecret || r.Header.Get("Accept") != "application/json" {
			t.Fatalf("unexpected UpCloud request %s %s", r.Method, r.URL.RequestURI())
		}
		data, err := io.ReadAll(r.Body)
		if err != nil || (want.body == "" && len(data) > 0) {
			t.Fatal("unexpected request body")
		}
		if want.body != "" {
			var got, expected any
			if r.Header.Get("Content-Type") != "application/json" || json.Unmarshal(data, &got) != nil || json.Unmarshal([]byte(want.body), &expected) != nil || !reflect.DeepEqual(got, expected) {
				t.Fatalf("wrong body for %s: %s", r.URL.Path, data)
			}
		}
		return &http.Response{StatusCode: want.status, Header: http.Header{"Location": {"https://untrusted.invalid"}}, Body: io.NopCloser(strings.NewReader(want.response))}, nil
	})
	return cloudClient{provider: "upcloud", credentials: CloudCredentials{"token": upcloudTestSecret}, client: &http.Client{Transport: tr}}
}

func TestUpcloudInventory(t *testing.T) {
	d := upcloudDriver{}
	p := d.info()
	if p.ID != "upcloud" || !p.Cloud || p.Create != "cloud" || len(p.Fields) != 1 || !p.Fields[0].Secret {
		t.Fatal("missing UpCloud setup")
	}
	for _, token := range []string{"", "password", "ucat_short", upcloudTestSecret + "\nX: error", strings.Repeat("a", 1000)} {
		if d.validate(CloudCredentials{"token": token}) == nil {
			t.Fatal("invalid token accepted")
		}
	}
	var page []string
	for i := range 100 {
		page = append(page, fmt.Sprintf(`{"uuid":"00000000-0000-4000-8000-%012x","zone":"fi-hel1","title":"v%d","core_number":"2","memory_amount":"2048","state":"maintenance"}`, i, i))
	}
	first := upcloudRead("/server"+upcloudPage, `{"servers":{"server":[`+strings.Join(page, ",")+`]}}`)
	second := strings.TrimSuffix(first.path, "0") + "100"
	c := upcloudTestClient(t, first, upcloudRead(second, `{"servers":{"server":[{"uuid":"`+upcloudVM+`","zone":"fi-hel1","title":"web","state":"started","core_number":1,"memory_amount":1024}]}}`),
		upcloudRead("/ip_address", `{"ip_addresses":{"ip_address":[{"server":"`+upcloudVM+`","address":"192.0.2.1","access":"public"},
			{"server":"`+upcloudVM+`","zone":"de-fra1","address":"192.0.2.2"},{"server":"`+upcloudOther+`","address":"192.0.2.3"}]}}`))
	machines, err := d.list(t.Context(), c)
	if err != nil || len(machines) != 101 || len(machines[0].Actions) != 0 || machines[0].CPUs != 2 || machines[0].MemoryMiB != 2048 {
		t.Fatalf("inventory %d, %v", len(machines), err)
	}
	m := machines[100]
	if m.ID != upcloudVM || m.State != "running" || m.Project != "fi-hel1" || !slices.Equal(m.Addresses, []string{"192.0.2.1"}) || !slices.Equal(m.Actions, []string{"shutdown", "restart", "force-stop"}) {
		t.Fatalf("server %#v", m)
	}
	server := upcloudRead(first.path, `{"servers":{"server":[`+page[0]+`]}}`)
	partial, err := d.list(t.Context(), upcloudTestClient(t, server, upcloudStep{"GET", "/ip_address", "", 403, upcloudTestSecret}))
	if err != nil || len(partial) != 1 || !strings.Contains(partial[0].Note, "Addresses could not be checked") || strings.Contains(partial[0].Note, upcloudTestSecret) {
		t.Fatal("missing IP permissions should leave inventory available")
	}
	for _, bad := range []string{`{}`, `{"servers":{"server":null}}`, `{"servers":{"server":[{"uuid":"../bad"}]}}`, first.response} {
		rows, err := d.list(t.Context(), upcloudTestClient(t, first, upcloudRead(second, bad)))
		if err == nil || rows != nil {
			t.Fatal("accepted a missing or repeated page")
		}
	}
	for _, status := range []int{200, 302, 401, 500} {
		c := upcloudTestClient(t, upcloudStep{"GET", first.path, "", status, "private " + upcloudTestSecret})
		if _, err := d.list(t.Context(), c); err == nil || strings.Contains(err.Error(), upcloudTestSecret) {
			t.Fatal("unsafe error")
		}
	}
}

func TestUpcloudDetailAndBackups(t *testing.T) {
	d := upcloudDriver{}
	server := upcloudRead(upcloudServerURL, upcloudDetails)
	source := upcloudRead("/storage/"+upcloudDiskID, upcloudSourceReply)
	backup := upcloudRead("/storage/"+upcloudBackupID, `{"storage":`+upcloudBackup+`}`)
	batch := upcloudRead("/storage/backup"+upcloudPage, `{"storages":{"storage":[`+upcloudBackup+`]}}`)
	selected := Machine{ID: upcloudVM, Project: "fi-hel1"}
	m, err := d.detail(t.Context(), upcloudTestClient(t, server, source, batch), selected)
	if err != nil || m.State != "stopped" || m.DiskGiB != 25 || len(m.Disks) != 1 || len(m.Networks) != 2 || m.Networks[0].MAC != "00:11:22:33:44:55" ||
		!slices.Equal(m.Addresses, []string{"192.0.2.1", "2001:db8::1"}) || !slices.Equal(m.Networks[1].Addresses, []string{"10.0.0.1"}) ||
		len(m.Snapshots) != 1 || m.Snapshots[0].ID != upcloudBackupID ||
		!slices.Contains(m.Actions, "restore") || !slices.Contains(m.Actions, "resize") {
		t.Fatalf("detail %#v %v", m, err)
	}
	if data, _ := json.Marshal(m); strings.Contains(string(data), "dont-copy") {
		t.Fatal("copied credentials from server details")
	}
	if err := d.change(t.Context(), upcloudTestClient(t), m, Change{Action: "snapshot", Snapshot: "before"}); err == nil {
		t.Fatal("allowed duplicate backup")
	}
	create := upcloudStep{"POST", source.path + "/backup", `{"storage":{"title":"next"}}`, 201, strings.NewReplacer("before", "next", "online", "maintenance", upcloudBackupID, upcloudOther).Replace(backup.response)}
	if err := d.change(t.Context(), upcloudTestClient(t, server, source, create), m, Change{Action: "snapshot", Snapshot: "next"}); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{upcloudOther: upcloudBackupID, "fi-hel1": "de-fra1", "maintenance": "error", "next": "different"} {
		bad := create
		bad.response = strings.ReplaceAll(create.response, k, v)
		if err := d.change(t.Context(), upcloudTestClient(t, server, source, bad), m, Change{Action: "snapshot", Snapshot: "next"}); err == nil {
			t.Fatalf("accepted invalid backup confirmation %s", k)
		}
	}
	for _, tc := range []struct{ action, method, path string }{{"delete-snapshot", "DELETE", backup.path}, {"restore", "POST", backup.path + "/restore"}} {
		change := Change{Action: tc.action, Snapshot: upcloudBackupID}
		checks := []upcloudStep{server, source, backup}
		if tc.action == "restore" {
			checks = append(checks, server, source)
		}
		if err := d.change(t.Context(), upcloudTestClient(t, append(checks, upcloudStep{tc.method, tc.path, "", 204, ""})...), m, change); err != nil {
			t.Fatal(err)
		}
		wrong := upcloudRead(backup.path, strings.ReplaceAll(backup.response, upcloudDiskID, upcloudOther))
		if err := d.change(t.Context(), upcloudTestClient(t, server, source, wrong), m, change); err == nil {
			t.Fatal("changed another disk's backup")
		}
		if err := d.change(t.Context(), upcloudTestClient(t), m, Change{Action: tc.action, Snapshot: upcloudOther}); err == nil {
			t.Fatal("accepted an unlisted backup")
		}
	}
	badSource := upcloudRead(source.path, strings.ReplaceAll(source.response, upcloudVM, upcloudOther))
	other, err := d.detail(t.Context(), upcloudTestClient(t, server, badSource), selected)
	if err != nil || len(other.Snapshots) != 0 || slices.Contains(other.Actions, "snapshot") || !slices.Contains(other.Actions, "start") || !strings.Contains(other.Note, "could not") {
		t.Fatal("unverified storage should disable backup actions only")
	}
	multi := upcloudRead(server.path, strings.Replace(server.response, `"storage_device":[`, `"storage_device":[{"type":"disk","storage":"`+upcloudOther+`","storage_size":"10"},`, 1))
	other, err = d.detail(t.Context(), upcloudTestClient(t, multi), selected)
	if err != nil || len(other.Disks) != 2 || other.DiskGiB != 35 || slices.Contains(other.Actions, "snapshot") {
		t.Fatal("offered partial backup")
	}
	wrongServer := upcloudRead(server.path, strings.ReplaceAll(server.response, upcloudVM, upcloudOther))
	if _, err := d.detail(t.Context(), upcloudTestClient(t, wrongServer), selected); err == nil {
		t.Fatal("wrong server accepted")
	}
}

func TestUpcloudPower(t *testing.T) {
	d := upcloudDriver{}
	running := upcloudRead(upcloudServerURL, strings.Replace(upcloudDetails, "stopped", "started", 1))
	m := upcloudFixtureMachine(t, running.response)
	for _, tc := range []struct{ action, path, body string }{
		{"shutdown", "/stop", `{"stop_server":{"stop_type":"soft"}}`},
		{"force-stop", "/stop", `{"stop_server":{"stop_type":"hard"}}`},
		{"restart", "/restart", `{"restart_server":{"stop_type":"soft","timeout":"60","timeout_action":"ignore"}}`},
	} {
		c := upcloudTestClient(t, running, upcloudStep{"POST", upcloudServerURL + tc.path, tc.body, 200, upcloudOK})
		if err := d.change(t.Context(), c, m, Change{Action: tc.action}); err != nil {
			t.Fatal(err)
		}
	}
	if err := d.change(t.Context(), upcloudTestClient(t), m, Change{Action: "delete"}); err == nil {
		t.Fatal("deleted running server")
	}
	stopped := upcloudRead(upcloudServerURL, upcloudDetails)
	m = upcloudFixtureMachine(t, stopped.response)
	c := upcloudTestClient(t,
		stopped,
		upcloudStep{"POST", upcloudServerURL + "/start", `{"server":{"start_type":"async"}}`, 200, upcloudOK},
		stopped,
		upcloudStep{"DELETE", upcloudServerURL + "?storages=no&backups=keep", "", 204, ""})
	for _, action := range []string{"start", "delete"} {
		if err := d.change(t.Context(), c, m, Change{Action: action}); err != nil {
			t.Fatal(err)
		}
	}
	m.ID = "../other"
	if err := d.change(t.Context(), upcloudTestClient(t), m, Change{Action: "start"}); err == nil {
		t.Fatal("invalid ID accepted")
	}
}

func TestUpcloudResize(t *testing.T) {
	d := upcloudDriver{}
	m := upcloudFixtureMachine(t, upcloudDetails)
	change := Change{Action: "resize", CPUs: 2, MemoryMiB: 4096}
	server := upcloudRead(upcloudServerURL, upcloudDetails)
	plans := upcloudRead("/plan", upcloudPlansReply)
	updated := strings.NewReplacer("PREMIUM-1xCPU-1GB", "PREMIUM-2xCPU-4GB", `"core_number":"1"`, `"core_number":"2"`, `"memory_amount":"1024"`, `"memory_amount":"4096"`).Replace(upcloudDetails)
	put := upcloudStep{"PUT", server.path, `{"server":{"plan":"PREMIUM-2xCPU-4GB"}}`, 202, updated}
	if err := d.change(t.Context(), upcloudTestClient(t, server, plans, server, put), m, change); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{
		strings.ReplaceAll(plans.response, `"storage_size":50`, `"storage_size":10`),
		strings.ReplaceAll(plans.response, `"family":"starter","core_number":2,"memory_amount":4096,"storage_size":50,"storage_tier":"standard"`, `"family":"premium","core_number":2,"memory_amount":4096,"storage_size":50,"storage_tier":"maxiops"`),
	} {
		if err := d.change(t.Context(), upcloudTestClient(t, server, upcloudRead(plans.path, bad)), m, change); err == nil {
			t.Fatal("selected an ambiguous or smaller plan")
		}
	}
	server.response = strings.ReplaceAll(server.response, "PREMIUM-1xCPU-1GB", "custom")
	m = upcloudFixtureMachine(t, server.response)
	put.body = `{"server":{"plan":"custom","core_number":2,"memory_amount":4096}}`
	put.response = strings.ReplaceAll(put.response, "PREMIUM-2xCPU-4GB", "custom")
	sizes := upcloudRead("/server_size", `{"server_sizes":{"server_size":[{"core_number":"2","memory_amount":"4096"}]}}`)
	if err := d.change(t.Context(), upcloudTestClient(t, server, sizes, server, put), m, change); err != nil {
		t.Fatal(err)
	}
	server.response = strings.ReplaceAll(server.response, "stopped", "started")
	if err := d.change(t.Context(), upcloudTestClient(t, server), m, change); err == nil {
		t.Fatal("resized a running server")
	}
}

func TestUpcloudPublicKeys(t *testing.T) {
	for _, bits := range []int{1024, 2048, 4096} {
		// These fixtures need only the public key wire format.
		n := new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), uint(bits)), big.NewInt(1))
		pub, err := ssh.NewPublicKey(&rsa.PublicKey{N: n, E: 65537})
		if err != nil {
			t.Fatal(err)
		}
		key := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
		want := key
		if bits < 2048 {
			want = ""
		}
		if got := upcloudKey(key + " operator@example.test"); got != want {
			t.Errorf("incorrect acceptance or normalization for %d-bit RSA", bits)
		}
		if upcloudKey(strings.Replace(key, "ssh-rsa", "ssh-ed25519", 1)) != "" {
			t.Fatal("accepted a mislabeled key")
		}
	}
}

func TestUpcloudCreate(t *testing.T) {
	d := upcloudDriver{}
	pub, err := ssh.NewPublicKey(ed25519.NewKeyFromSeed(make([]byte, ed25519.SeedSize)).Public())
	if err != nil {
		t.Fatal(err)
	}
	key := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
	opts := map[string]string{"zone": "fi-hel1", "plan": "PREMIUM-1xCPU-1GB", "image": upcloudImageID, "sshKey": key + " operator@example.test"}
	catalog := []upcloudStep{
		upcloudRead("/zone", `{"zones":{"zone":[{"id":"fi-hel1","description":"Helsinki","public":"yes"},{"id":"fi-hel2","public":"no"}]}}`),
		upcloudRead("/plan", upcloudPlansReply),
		upcloudRead("/storage/template/public"+upcloudPage, `{"storages":{"storage":[
			{"uuid":"`+upcloudImageID+`","title":"Ubuntu Server 26.04 LTS","access":"public","type":"template","template_type":"cloud-init","state":"online","size":10},
			{"uuid":"`+upcloudOther+`","title":"Windows","access":"public","type":"template","template_type":"native","state":"online","size":10}]}}`),
	}
	fields, err := d.choices(t.Context(), upcloudTestClient(t, catalog...))
	if err != nil || len(fields) != 4 || len(fields[0].Options) != 1 || len(fields[1].Options) != 3 || len(fields[2].Options) != 1 || fields[2].Options[0].Value != upcloudImageID {
		t.Fatalf("choices %#v, %v", fields, err)
	}
	want := `{"server":{"zone":"fi-hel1","title":"web","hostname":"web","plan":"PREMIUM-1xCPU-1GB","metadata":"yes","remote_access_enabled":"no",
		"login_user":{"username":"root","create_password":"no","ssh_keys":{"ssh_key":["` + key + `"]}},
		"storage_devices":{"storage_device":[{"action":"clone","storage":"` + upcloudImageID + `","size":25,"tier":"maxiops","title":"web-disk0"}]}}}`
	c := upcloudTestClient(t, append(catalog, upcloudStep{"POST", "/server", want, 202, upcloudDetails})...)
	if err := d.create(t.Context(), c, CreateRequest{Name: "web", Options: opts}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", key + "\n" + key, "command=\"id\" " + key, "restrict " + key, "ssh-ed25519 invalid", "-----BEGIN OPENSSH PRIVATE KEY-----"} {
		o := maps.Clone(opts)
		o["sshKey"] = bad
		if err := d.create(t.Context(), upcloudTestClient(t), CreateRequest{Name: "web", Options: o}); err == nil {
			t.Fatal("accepted unsafe key")
		}
	}
	for k, v := range map[string]string{"plan": "OLD", "image": upcloudOther, "zone": "fi-hel2"} {
		o := maps.Clone(opts)
		o[k] = v
		if err := d.create(t.Context(), upcloudTestClient(t, catalog...), CreateRequest{Name: "web", Options: o}); err == nil {
			t.Fatalf("accepted stale %s", k)
		}
	}
	opts["user_data"] = "id"
	if err := d.create(t.Context(), upcloudTestClient(t), CreateRequest{Name: "web", Options: opts}); err == nil {
		t.Fatal("accepted script")
	}
}
