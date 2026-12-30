package vms

import (
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

const (
	scwProject   = "10000000-0000-4000-8000-000000000001"
	scwVM        = "10000000-0000-4000-8000-000000000002"
	scwDisk      = "10000000-0000-4000-8000-000000000003"
	scwSnap      = "10000000-0000-4000-8000-000000000004"
	scwImage     = "10000000-0000-4000-8000-000000000005"
	scwLocal     = "10000000-0000-4000-8000-000000000006"
	scwKey       = "10000000-0000-4000-8000-000000000007"
	scwIP        = "10000000-0000-4000-8000-000000000008"
	scwSecret    = "10000000-0000-4000-8000-000000000009"
	scwOther     = "10000000-0000-4000-8000-000000000010"
	scwRoot      = "/instance/v1/zones/fr-par-1"
	scwList      = scwRoot + "/servers?project=" + scwProject + "&order=creation_date_asc&per_page=100&page="
	scwServerURL = scwRoot + "/servers/" + scwVM
	scwBlock     = "/block/v1/zones/fr-par-1/snapshots"
	scwServer    = `{"id":"` + scwVM + `","project":"` + scwProject + `","zone":"fr-par-1","name":"web","commercial_type":"DEV1-S","arch":"x86_64",
		"state":"stopped","protected":false,"allowed_actions":["poweron","terminate"],"image":{"name":"Debian 12"},
		"volumes":{"0":{"id":"` + scwDisk + `","name":"root","size":21474836480,"volume_type":"sbs_volume","state":"available"}},
		"public_ips":[{"address":"192.0.2.7","state":"attached"},{"address":"2001:db8::1"},{"address":"::1"},{"address":"bad"},{"address":"192.0.2.8","state":"detached"}],
		"public_ip":{"address":"192.0.2.9"},"private_ip":"10.0.0.2","private_nics":[{"mac_address":"00:11:22:33:44:55","private_network_id":"net"}],
		"admin_password_encrypted_value":"hidden","tags":["hidden"]}`
	scwOne   = `{"server":` + scwServer + `}`
	scwTypes = `{"servers":{
		"DEV1-S":{"arch":"x86_64","ncpus":2,"ram":2147483648,"capabilities":{"block_storage":true},"volumes_constraint":{"min_size":20000000000,"max_size":80000000000}},
		"DEV1-M":{"arch":"x86_64","ncpus":3,"ram":4294967296,"capabilities":{"block_storage":true}},
		"OTHER-M":{"arch":"x86_64","ncpus":3,"ram":4294967296,"capabilities":{"block_storage":true}},
		"GPU-M":{"arch":"x86_64","ncpus":3,"ram":4294967296,"gpu":1,"capabilities":{"block_storage":true}},
		"DEV1-L":{"arch":"x86_64","ncpus":4,"ram":8589934592,"capabilities":{"block_storage":true}}}}`
	scwStock = `{"servers":{"DEV1-S":{"availability":"available"},"DEV1-M":{"availability":"scarce"},"OTHER-M":{"availability":"available"},
		"DEV1-L":{"availability":"shortage"},"GPU-M":{"availability":"available"}}}`
	scwSnapshot = `{"id":"` + scwSnap + `","name":"before","status":"available","project_id":"` + scwProject + `","zone":"fr-par-1",
		"created_at":"2026-09-02T12:00:00Z","parent_volume":{"id":"` + scwDisk + `"},"public":false,"references":[]}`
)

type scalewayTransport func(*http.Request) (*http.Response, error)

func (tr scalewayTransport) RoundTrip(r *http.Request) (*http.Response, error) { return tr(r) }

type scalewayStep struct {
	method, path, body string
	status, total      int
	response           string
}

func scwRead(path string, total int, response string) scalewayStep {
	return scalewayStep{"GET", path, "", 200, total, response}
}

func scwProducts() scalewayStep {
	return scwRead(scwRoot+"/products/servers?per_page=100&page=1", 5, scwTypes)
}
func scwAvailability() scalewayStep {
	return scwRead(scwRoot+"/products/servers/availability?per_page=100&page=1", 5, scwStock)
}

func scwFixture(t *testing.T) scalewayServer {
	t.Helper()
	var s scalewayServer
	if err := json.Unmarshal([]byte(scwServer), &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func scwReadFixture(t *testing.T, s scalewayServer) scalewayStep {
	t.Helper()
	data, err := json.Marshal(map[string]scalewayServer{"server": s})
	if err != nil {
		t.Fatal(err)
	}
	return scwRead(scwServerURL, -1, string(data))
}

func scalewayTestClient(t *testing.T, steps ...scalewayStep) cloudClient {
	t.Helper()
	i := 0
	t.Cleanup(func() {
		if i != len(steps) {
			t.Errorf("Scaleway called %d of %d endpoints", i, len(steps))
		}
	})
	tr := scalewayTransport(func(r *http.Request) (*http.Response, error) {
		t.Helper()
		if i >= len(steps) {
			t.Fatalf("unexpected request %s %s", r.Method, r.URL.RequestURI())
		}
		step := steps[i]
		i++
		token := scwSecret
		if strings.HasPrefix(step.path, "/marketplace/") {
			token = ""
		}
		if r.URL.Scheme != "https" || r.URL.Host != "api.scaleway.com" || r.URL.RequestURI() != step.path || r.Method != step.method ||
			r.Header.Get("Authorization") != "" || r.Header.Get("X-Auth-Token") != token || r.Header.Get("Accept") != "application/json" {
			t.Fatalf("unexpected Scaleway request %s %s, wanted %s %s", r.Method, r.URL.RequestURI(), step.method, step.path)
		}
		data, err := io.ReadAll(r.Body)
		if err != nil || (step.body == "" && len(data) != 0) {
			t.Fatal("unexpected body")
		}
		if step.body != "" {
			var got, want any
			if r.Header.Get("Content-Type") != "application/json" || json.Unmarshal(data, &got) != nil || json.Unmarshal([]byte(step.body), &want) != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("wrong body for %s: %s", step.path, data)
			}
		}
		header := http.Header{"Location": {"https://untrusted.invalid"}, "Link": {"<https://elsewhere.invalid>; rel=next"}}
		if step.total >= 0 {
			header.Set("X-Total-Count", strconv.Itoa(step.total))
		}
		return &http.Response{StatusCode: step.status, Header: header, Body: io.NopCloser(strings.NewReader(step.response))}, nil
	})
	return cloudClient{provider: "scaleway", credentials: CloudCredentials{"secretKey": scwSecret, "project": scwProject, "zone": "fr-par-1"}, client: &http.Client{Transport: tr}}
}

func TestScalewayList(t *testing.T) {
	d := scalewayDriver{}
	p := d.info()
	if p.ID != "scaleway" || !p.Cloud || p.Create != "cloud" || len(p.Fields) != 3 || !p.Fields[2].Secret || len(p.Fields[1].Options) < 9 ||
		!strings.Contains(p.Fields[2].Help, "Block Storage") {
		t.Fatal("incorrect setup")
	}
	for k, v := range map[string]string{"project": scwProject + "&project=" + scwOther, "zone": "../servers", "secretKey": scwSecret + "\nHeader: value"} {
		c := scalewayTestClient(t)
		c.credentials[k] = v
		if d.validate(c.credentials) == nil {
			t.Fatalf("accepted invalid %s", k)
		}
		if _, err := d.list(t.Context(), c); err == nil {
			t.Fatalf("sent invalid %s", k)
		}
	}
	var rows []string
	for i := range 100 {
		rows = append(rows, fmt.Sprintf(`{"id":"20000000-0000-4000-8000-%012x","project":"%s","zone":"fr-par-1","name":"v%d","commercial_type":"DEV1-S","state":"starting"}`, i, scwProject, i))
	}
	first := scwRead(scwList+"1", 101, `{"servers":[`+strings.Join(rows, ",")+`]}`)
	second := scwRead(scwList+"2", 101, `{"servers":[`+scwServer+`]}`)
	machines, err := d.list(t.Context(), scalewayTestClient(t, first, second, scwProducts()))
	if err != nil || len(machines) != 101 || len(machines[0].Actions) != 0 {
		t.Fatalf("inventory %d %v", len(machines), err)
	}
	m := machines[100]
	if m.ID != scwVM || m.Name != "web" || m.State != "stopped" || m.Project != "fr-par-1" || m.CPUs != 2 || m.MemoryMiB != 2048 ||
		m.DiskGiB != 20 || m.OS != "Debian 12" || len(m.Networks) != 3 || len(m.Disks) != 1 ||
		!slices.Equal(m.Addresses, []string{"192.0.2.7", "2001:db8::1"}) || !slices.Equal(m.Networks[1].Addresses, []string{"10.0.0.2"}) ||
		!slices.Equal(m.Actions, []string{"start", "resize", "delete"}) {
		t.Fatalf("wrong server %#v", m)
	}
	if data, _ := json.Marshal(m); strings.Contains(string(data), "hidden") {
		t.Fatal("provider credentials or raw tags entered inventory")
	}
	for _, bad := range []scalewayStep{scwRead(second.path, 101, `{"servers":[]}`), scwRead(second.path, 102, second.response),
		scwRead(second.path, -1, second.response), scwRead(second.path, 101, `{"servers":[`+rows[0]+`]}`)} {
		if out, err := d.list(t.Context(), scalewayTestClient(t, first, bad)); err == nil || out != nil {
			t.Fatal("accepted partial list")
		}
	}
	empty := `{"servers":[],"total_count":0}`
	if machines, err := d.list(t.Context(), scalewayTestClient(t, scwRead(first.path, -1, empty))); err != nil || len(machines) != 0 {
		t.Fatal("rejected an empty inventory with a body count")
	}
	for _, bad := range []string{empty, `{}`, `{"servers":null}`, `{"servers":[{"id":"../other"}]}`} {
		if _, err := d.list(t.Context(), scalewayTestClient(t, scwRead(first.path, 1, bad))); err == nil {
			t.Fatal("accepted malformed row")
		}
	}
	for _, status := range []int{200, 302, 403, 500} {
		c := scalewayTestClient(t, scalewayStep{"GET", first.path, "", status, 0, "hidden " + scwSecret})
		if _, err := d.list(t.Context(), c); err == nil || strings.Contains(err.Error(), scwSecret) || strings.Contains(err.Error(), "hidden") {
			t.Fatal("leaked error")
		}
	}
}

func TestScalewayScopeAndPower(t *testing.T) {
	d := scalewayDriver{}
	selected := Machine{ID: scwVM, Project: "fr-par-1"}
	for k, v := range map[string]string{scwProject: scwOther, "fr-par-1": "fr-par-2", scwVM: scwOther} {
		c := scalewayTestClient(t, scwRead(scwServerURL, -1, strings.ReplaceAll(scwOne, k, v)))
		if _, err := d.detail(t.Context(), c, selected); err == nil {
			t.Fatal("accepted wrong server, project or zone")
		}
	}
	s := scwFixture(t)
	p := scalewayPlan{Arch: s.Arch, CPUs: 2, RAM: 2 << 30}
	s.Public = []scalewayIP{}
	if slices.Contains(s.machine(p).Addresses, s.Legacy.Address) {
		t.Fatal("revived a detached IP")
	}
	s.Public = nil
	if !slices.Contains(s.machine(p).Addresses, s.Legacy.Address) {
		t.Fatal("missing legacy IP")
	}
	for _, tc := range []struct{ state, action, vendor string }{
		{"stopped", "start", "poweron"}, {"stopped", "delete", "terminate"}, {"stopped in place", "start", "poweron"}, {"running", "force-stop", "poweroff"},
	} {
		s.State = tc.state
		s.Allowed = []string{tc.vendor}
		m := s.machine(p)
		if slices.Contains(m.Actions, "restart") || slices.Contains(m.Actions, "shutdown") || (tc.state == "stopped in place" && slices.Contains(m.Actions, "delete")) {
			t.Fatalf("unsafe actions %#v", m.Actions)
		}
		step := scalewayStep{"POST", scwServerURL + "/action", `{"action":"` + tc.vendor + `"}`, 200, -1, `{"task":{"status":"pending"}}`}
		read := scwReadFixture(t, s)
		if err := d.change(t.Context(), scalewayTestClient(t, read, step), m, Change{Action: tc.action}); err != nil {
			t.Fatal(err)
		}
		revoked := s
		revoked.Allowed = nil
		if err := d.change(t.Context(), scalewayTestClient(t, scwReadFixture(t, revoked)), m, Change{Action: tc.action}); err != errConflict {
			t.Fatalf("Scaleway withdrew %s: %v", tc.action, err)
		}
		if tc.action == "force-stop" {
			step.response = `{"task":{"status":"failure","description":"hidden"}}`
			if err := d.change(t.Context(), scalewayTestClient(t, read, step), m, Change{Action: tc.action}); err == nil || strings.Contains(err.Error(), "hidden") {
				t.Fatal("accepted failed task")
			}
		}
	}
	for _, protection := range []*bool{nil, new(true)} {
		s.Protected = protection
		if m := s.machine(p); len(m.Actions) != 0 {
			t.Fatal("allowed poweroff on a protected server")
		}
		s.State = "stopped"
		s.Allowed = []string{"terminate"}
		if m := s.machine(p); len(m.Actions) != 0 {
			t.Fatal("allowed deletion or resize on a protected server")
		}
	}
	selected.ID = "../bad"
	if _, err := d.detail(t.Context(), scalewayTestClient(t), selected); err == nil {
		t.Fatal("accepted invalid ID")
	}
}

func TestScalewayVolumeSnapshots(t *testing.T) {
	d := scalewayDriver{}
	selected := Machine{ID: scwVM, Project: "fr-par-1"}
	server := scwRead(scwServerURL, -1, scwOne)
	query := scwBlock + "?project_id=" + scwProject + "&volume_id=" + scwDisk + "&include_deleted=false&page_size=100&page=1"
	rows := scwRead(query, -1, `{"total_count":1,"snapshots":[`+scwSnapshot+`]}`)
	m, err := d.detail(t.Context(), scalewayTestClient(t, server, scwProducts(), rows), selected)
	if err != nil || len(m.Snapshots) != 1 || m.Snapshots[0].ID != scwSnap || !slices.Contains(m.Actions, "delete-snapshot") ||
		!slices.Contains(m.Actions, "snapshot") || slices.Contains(m.Actions, "restore") {
		t.Fatalf("snapshots %#v %v", m, err)
	}
	create := scalewayStep{"POST", scwBlock, `{"project_id":"` + scwProject + `","volume_id":"` + scwDisk + `","name":"next","public":false}`, 200, -1,
		strings.NewReplacer("before", "next", "available", "creating", scwSnap, scwOther).Replace(scwSnapshot)}
	if err := d.change(t.Context(), scalewayTestClient(t, server, create), m, Change{Action: "snapshot", Snapshot: "next"}); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{"creating": "unknown_status", "next": "different", `"public":false`: `"public":true`} {
		bad := create
		bad.response = strings.ReplaceAll(create.response, k, v)
		if err := d.change(t.Context(), scalewayTestClient(t, server, bad), m, Change{Action: "snapshot", Snapshot: "next"}); err == nil {
			t.Fatalf("accepted invalid backup confirmation %s", k)
		}
	}
	remove := Change{Action: "delete-snapshot", Snapshot: scwSnap}
	read := scwRead(scwBlock+"/"+scwSnap, -1, scwSnapshot)
	if err := d.change(t.Context(), scalewayTestClient(t, server, read, server, scalewayStep{"DELETE", read.path, "", 204, -1, ""}), m, remove); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{scwProject: scwOther, scwVM: scwOther, scwDisk: scwOther, "available": "in_use", `"references":[]`: `"references":[{}]`, `"public":false`: `"public":true`} {
		steps := []scalewayStep{server, scwRead(read.path, -1, strings.ReplaceAll(read.response, k, v))}
		if k == scwVM {
			steps = []scalewayStep{scwRead(server.path, -1, strings.ReplaceAll(server.response, k, v))}
		}
		if err := d.change(t.Context(), scalewayTestClient(t, steps...), m, remove); err == nil {
			t.Fatalf("deleted after change in %s", k)
		}
	}
	partial := scwRead(query, -1, `{"total_count":1,"snapshots":[]}`)
	m, err = d.detail(t.Context(), scalewayTestClient(t, server, scwProducts(), partial), selected)
	if err != nil || len(m.Snapshots) > 0 || slices.Contains(m.Actions, "snapshot") || !strings.Contains(m.Note, "could not") {
		t.Fatal("incomplete snapshot response enabled an action")
	}
	multi := scwRead(server.path, -1, strings.Replace(server.response, `"volumes":{`, `"volumes":{"1":{"id":"`+scwOther+`","size":1073741824},`, 1))
	m, err = d.detail(t.Context(), scalewayTestClient(t, multi, scwProducts()), selected)
	if err != nil || len(m.Disks) != 2 || m.DiskGiB != 21 || slices.Contains(m.Actions, "snapshot") {
		t.Fatal("offered a partial snapshot")
	}
	local := scwRead(server.path, -1, strings.ReplaceAll(server.response, "sbs_volume", "l_ssd"))
	localBase := scwRoot + "/snapshots"
	localRow := `{"id":"` + scwSnap + `","project":"` + scwProject + `","zone":"fr-par-1","name":"before","state":"available","volume_type":"l_ssd","base_volume":{"id":"` + scwDisk + `"}}`
	localList := scwRead(localBase+"?project="+scwProject+"&base_volume_id="+scwDisk+"&per_page=100&page=1", 1, `{"snapshots":[`+localRow+`]}`)
	m, err = d.detail(t.Context(), scalewayTestClient(t, local, scwProducts(), localList), selected)
	if err != nil || len(m.Snapshots) != 1 || !slices.Contains(m.Actions, "snapshot") || slices.Contains(m.Actions, "delete-snapshot") {
		t.Fatalf("local snapshots %#v %v", m, err)
	}
	step := scalewayStep{"POST", localBase, `{"project":"` + scwProject + `","volume_id":"` + scwDisk + `","name":"next"}`, 201, -1,
		`{"snapshot":` + strings.NewReplacer("before", "next", "available", "snapshotting", scwSnap, scwOther).Replace(localRow) + `}`}
	if err := d.change(t.Context(), scalewayTestClient(t, local, step), m, Change{Action: "snapshot", Snapshot: "next"}); err != nil {
		t.Fatal(err)
	}
}

func TestScalewayResize(t *testing.T) {
	d := scalewayDriver{}
	m := scwFixture(t).machine(scalewayPlan{Arch: "x86_64", CPUs: 2, RAM: 2 << 30})
	change := Change{Action: "resize", CPUs: 3, MemoryMiB: 4096}
	compatible := scwRead(scwServerURL+"/compatible-types", -1, `{"compatible_types":["DEV1-M","OTHER-M","GPU-M","DEV1-L"]}`)
	server := scwRead(scwServerURL, -1, scwOne)
	patch := scalewayStep{"PATCH", scwServerURL, `{"commercial_type":"DEV1-M"}`, 200, -1, strings.ReplaceAll(scwOne, "DEV1-S", "DEV1-M")}
	c := scalewayTestClient(t, scwProducts(), scwAvailability(), compatible, server, patch)
	if err := d.change(t.Context(), c, m, change); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{`"protected":false`: `"protected":true`, `"protected":false,`: `"protected":false,"placement_group":{},`, "stopped": "running", "x86_64": "arm64", "DEV1-S": "DEV1-L"} {
		c := scalewayTestClient(t, scwProducts(), scwAvailability(), compatible, scwRead(scwServerURL, -1, strings.ReplaceAll(scwOne, k, v)))
		if err := d.change(t.Context(), c, m, change); err == nil {
			t.Fatalf("ignored change in %s", k)
		}
	}
	if err := d.change(t.Context(), scalewayTestClient(t, scwProducts(), scwAvailability(), compatible, server), m, Change{Action: "resize", CPUs: 4, MemoryMiB: 8192}); err == nil {
		t.Fatal("resized to an unavailable plan")
	}
	for _, list := range []string{`["OTHER-M"]`, `["DEV1-M","DEV1-M"]`, `["DEV1-L"]`} {
		c := scalewayTestClient(t, scwProducts(), scwAvailability(), scwRead(compatible.path, -1, `{"compatible_types":`+list+`}`), server)
		if err := d.change(t.Context(), c, m, change); err == nil {
			t.Fatal("ambiguous or unsupported resize")
		}
	}
}

func TestScalewayCreate(t *testing.T) {
	d := scalewayDriver{}
	catalog := []scalewayStep{
		scwRead("/iam/v1alpha1/ssh-keys?disabled=false&project_id="+scwProject+"&page_size=100&page=1", -1,
			`{"total_count":1,"ssh_keys":[{"id":"`+scwKey+`","name":"operator","project_id":"`+scwProject+`","disabled":false,"public_key":"hidden"}]}`),
		scwProducts(), scwAvailability(),
		scwRead("/marketplace/v2/images?include_eol=false&page_size=100&page=1", -1, `{"total_count":2,"images":[
			{"id":"`+scwImage+`","name":"Debian 12","label":"debian_bookworm"},{"id":"`+scwOther+`","name":"Windows","label":"windows_server"}]}`),
		scwRead(scwRoot+"/ips?detached=true&project="+scwProject+"&per_page=100&page=1", 2, `{"ips":[
			{"id":"`+scwIP+`","project":"`+scwProject+`","zone":"fr-par-1","type":"routed_ipv4","address":"192.0.2.7","state":"detached","server":null},
			{"id":"`+scwOther+`","project":"`+scwProject+`","zone":"fr-par-1","type":"routed_ipv4","address":"192.0.2.8","state":"attached","server":{"id":"`+scwVM+`"}}]}`),
	}
	fields, err := d.choices(t.Context(), scalewayTestClient(t, catalog...))
	if err != nil || len(fields) != 5 || len(fields[0].Options) != 3 || len(fields[1].Options) != 1 || len(fields[3].Options) != 2 ||
		fields[4].Options[0].Value != scwKey || !strings.Contains(fields[4].Help, "Other project keys") {
		t.Fatalf("catalog %#v %v", fields, err)
	}
	if !slices.ContainsFunc(fields[0].Options, func(option CloudOption) bool {
		return option.Value == "DEV1-S" && strings.Contains(option.Label, "20/40/80 GB")
	}) {
		t.Fatalf("missing per-type boot volume options: %v", fields[0].Options)
	}
	if data, _ := json.Marshal(fields); strings.Contains(string(data), "hidden") || strings.Contains(string(data), scwSecret) {
		t.Fatal("leaked key material")
	}
	// If the other types sell out, remove disk sizes that no longer fit
	// any of the available plans.
	limited := slices.Clone(catalog)
	limited[2].response = strings.NewReplacer(`"scarce"`, `"shortage"`, `"OTHER-M":{"availability":"available"`, `"OTHER-M":{"availability":"shortage"`).Replace(scwStock)
	fields, err = d.choices(t.Context(), scalewayTestClient(t, limited...))
	if err != nil || len(fields) != 5 || len(fields[0].Options) != 1 ||
		!slices.Equal(fields[2].Options, []CloudOption{{"20", "20 GB"}, {"40", "40 GB"}, {"80", "80 GB"}}) {
		t.Fatalf("limited catalog %#v %v", fields, err)
	}
	local := scwRead("/marketplace/v2/local-images?image_id="+scwImage+"&zone=fr-par-1&arch=x86_64&type=instance_sbs&page_size=100&page=1", -1,
		`{"total_count":1,"local_images":[{"id":"`+scwLocal+`","label":"debian_bookworm","zone":"fr-par-1","arch":"x86_64","type":"instance_sbs","compatible_commercial_types":["DEV1-S"]}]}`)
	opts := map[string]string{"plan": "DEV1-S", "image": scwImage, "disk": "20", "ip": scwIP, "sshKey": scwKey}
	// The two endpoints of the Instance type's byte range are inclusive.
	for _, tc := range []struct{ ip, size string }{{scwIP, "20"}, {"none", "80"}} {
		ip := tc.ip
		ips := `["` + scwIP + `"]`
		if ip == "none" {
			ips = "[]"
		}
		o := maps.Clone(opts)
		o["ip"], o["disk"] = ip, tc.size
		want := `{"name":"web","project":"` + scwProject + `","commercial_type":"DEV1-S","image":"` + scwLocal + `","dynamic_ip_required":false,"public_ips":` + ips + `,
			"volumes":{"0":{"name":"web-root","volume_type":"sbs_volume","boot":true,"size":` + tc.size + `000000000}}}`
		create := scalewayStep{"POST", scwRoot + "/servers", want, 201, -1, scwOne}
		if err := d.create(t.Context(), scalewayTestClient(t, append(catalog, local, create)...), CreateRequest{Name: "web", Options: o}); err != nil {
			t.Fatal(err)
		}
	}
	// Other types still offer the requested size. Enforce this type's
	// freshly returned byte bounds before resolving an image or charging.
	for _, tc := range []struct{ previous, current, size string }{
		{"20000000000", "20000000001", "20"},
		{"80000000000", "79999999999", "80"},
		{"20000000000", "90000000000", "40"},
		{"80000000000", "80000000000", "160"},
	} {
		steps := slices.Clone(catalog)
		steps[1].response = strings.Replace(steps[1].response, tc.previous, tc.current, 1)
		o := maps.Clone(opts)
		o["disk"] = tc.size
		if err := d.create(t.Context(), scalewayTestClient(t, steps...), CreateRequest{Name: "web", Options: o}); err == nil {
			t.Fatalf("accepted %s GB outside the selected type's volume limits", tc.size)
		}
	}
	for k, v := range map[string]string{"plan": "DEV1-L", "ip": scwOther, "image": scwOther, "sshKey": scwOther, "disk": "21"} {
		o := maps.Clone(opts)
		o[k] = v
		if err := d.create(t.Context(), scalewayTestClient(t, catalog...), CreateRequest{Name: "web", Options: o}); err == nil {
			t.Fatalf("accepted stale %s", k)
		}
	}
	for k, v := range map[string]string{"fr-par-1": "nl-ams-1", "x86_64": "arm64", "instance_sbs": "instance_local", "DEV1-S": "PLATINUM-M", "debian_bookworm": "ubuntu_focal"} {
		bad := scwRead(local.path, -1, strings.ReplaceAll(local.response, k, v))
		if err := d.create(t.Context(), scalewayTestClient(t, append(catalog, bad)...), CreateRequest{Name: "web", Options: opts}); err == nil {
			t.Fatalf("mismatched local image %s", k)
		}
	}
	bad := scwRead(catalog[0].path, -1, strings.ReplaceAll(catalog[0].response, scwProject, scwOther))
	if err := d.create(t.Context(), scalewayTestClient(t, bad), CreateRequest{Name: "web", Options: opts}); err == nil {
		t.Fatal("accepted key from another project")
	}
	opts["user_data"] = "id"
	if err := d.create(t.Context(), scalewayTestClient(t), CreateRequest{Name: "web", Options: opts}); err == nil {
		t.Fatal("accepted user data")
	}
}
