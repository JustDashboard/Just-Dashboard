package vms

import (
	"encoding/json"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func gceTestMachine(t *testing.T, raw string) Machine {
	t.Helper()
	var vm gceInstance
	if err := json.Unmarshal([]byte(raw), &vm); err != nil {
		t.Fatal(err)
	}
	m, err := (gceAPI{project: "demo-project"}).machine(vm, "us-west1-b")
	if err != nil {
		t.Fatal(err)
	}
	return m
}

func TestGCEActions(t *testing.T) {
	for _, test := range []struct {
		action, state, verb, query string
	}{
		{"start", "TERMINATED", "start", ""},
		{"shutdown", "RUNNING", "stop", "noGracefulShutdown=false"},
		{"force-stop", "RUNNING", "stop", "noGracefulShutdown=true"},
		{"pause", "RUNNING", "suspend", ""},
		{"resume", "SUSPENDED", "resume", ""},
		{"resize", "TERMINATED", "setMachineType", ""},
		{"delete", "TERMINATED", "", ""},
		{"snapshot", "RUNNING", "", ""},
		{"delete-snapshot", "TERMINATED", "", ""},
	} {
		t.Run(test.action, func(t *testing.T) {
			raw := strings.Replace(gceTestVM, "RUNNING", test.state, 1)
			m := gceTestMachine(t, raw)
			ch := Change{Action: test.action}
			switch test.action {
			case "resize":
				ch.CPUs, ch.MemoryMiB = 4, 16384
			case "delete":
				f := gceResources()
				f.vm = raw
				m = f.detail(t)
			case "snapshot":
				m = gceResources().detail(t)
				ch.Snapshot = "before"
			case "delete-snapshot":
				m.Actions = append(m.Actions, "delete-snapshot")
				m.Snapshots = []Snapshot{{Name: "backup", ID: "234"}}
				ch.Snapshot = "234"
			}
			writes := 0
			c := gceTestClient(t, func(r *http.Request, path string) string {
				if r.Method == "GET" {
					switch path {
					case gceTestPath:
						return raw
					case gceTestDiskPath:
						return gceTestDisk
					case "/global/machineImages":
						return `{"items":[` + gceTestImage + `]}`
					default:
						t.Fatalf("unexpected read %s", path)
					}
				}
				writes++
				body, _ := io.ReadAll(r.Body)
				var data map[string]string
				if len(body) > 0 && json.Unmarshal(body, &data) != nil {
					t.Fatal("unexpected request data")
				}
				switch test.action {
				case "snapshot":
					if r.Method != "POST" || path != "/global/machineImages" || r.URL.Query().Get("sourceInstance") != "https://compute.googleapis.com"+gceTestRoot+gceTestPath ||
						data["name"] != "before" || data["description"] != gceImageMarker(m) {
						t.Error("unsafe machine image request")
					}
				case "delete-snapshot":
					if r.Method != "DELETE" || path != "/global/machineImages/backup" {
						t.Error("wrong image deletion")
					}
				case "delete":
					if r.Method != "DELETE" || path != gceTestPath || len(body) != 0 {
						t.Error("wrong machine deletion")
					}
				default:
					if path != gceTestPath+"/"+test.verb || r.Method != "POST" || r.URL.RawQuery != test.query {
						t.Errorf("unexpected mutation %s %s", r.Method, r.URL.RequestURI())
					}
					if test.action == "resize" && (len(data) != 1 || data["machineType"] != "zones/us-west1-b/machineTypes/n2-custom-4-16384") {
						t.Error("unexpected resize body")
					}
				}
				return `{"name":"op","status":"DONE"}`
			})
			if err := (gceDriver{}).change(t.Context(), c, m, ch); err != nil || writes != 1 {
				t.Fatalf("writes %d, error %v", writes, err)
			}
		})
	}
}

func TestGCEMutationRefusals(t *testing.T) {
	d := gceDriver{}
	m := gceTestMachine(t, gceTestVM)
	for _, replacement := range []string{
		strings.Replace(gceTestVM, "18446744073709551615", "12", 1),
		strings.Replace(gceTestVM, "RUNNING", "SUSPENDING", 1),
		strings.Replace(gceTestVM, "web-root", "replacement", 1),
	} {
		c := gceTestClient(t, func(r *http.Request, path string) string {
			if r.Method != "GET" {
				t.Fatal("mutated a replacement or transitional VM")
			}
			return replacement
		})
		if err := d.change(t.Context(), c, m, Change{Action: "shutdown"}); err == nil {
			t.Error("accepted stale identity")
		}
	}
	missingIdentity := m
	missingIdentity.identity = ""
	f := gceResources()
	if err := d.change(t.Context(), f.client(t), missingIdentity, Change{Action: "shutdown"}); err == nil || f.writes != 0 {
		t.Fatal("accepted missing immutable identity")
	}
	protected := strings.Replace(gceTestVM, `"status":"RUNNING"`, `"status":"TERMINATED","deletionProtection":true`, 1)
	if slices.Contains(gceTestMachine(t, protected).Actions, "delete") {
		t.Error("offered protected delete")
	}
	local := strings.Replace(gceTestVM, "PERSISTENT", "SCRATCH", 1)
	c := gceTestClient(t, func(r *http.Request, path string) string {
		if r.Method == "GET" {
			return local
		}
		if r.URL.Query().Get("discardLocalSsd") != "false" {
			t.Error("would discard local data")
		}
		return `{"name":"operation","status":"DONE","error":{"errors":[{"message":"secret-provider-error"}]}}`
	})
	if err := d.change(t.Context(), c, gceTestMachine(t, local), Change{Action: "shutdown"}); err == nil || strings.Contains(err.Error(), "secret-provider-error") {
		t.Error("provider error leaked or ignored")
	}
	for _, shape := range []struct {
		kind          string
		cores, memory int
	}{
		{"n2-standard-4", 3, 4096}, {"n2-standard-4", 4, 4097}, {"n2-standard-4", 36, 320000},
		{"e2-standard-4", 36, 150000}, {"a2-highgpu-1g", 4, 4096}, {"n4d-standard-4", 6, 8192},
	} {
		if gceCustomType(shape.kind, shape.cores, shape.memory) != "" {
			t.Errorf("accepted invalid size %+v", shape)
		}
	}
}

func TestGCEMachineImageLimits(t *testing.T) {
	for _, raw := range []string{
		strings.Replace(gceTestVM, "PERSISTENT", "SCRATCH", 1),
		strings.Replace(gceTestVM, "n2-standard-2", "c3d-standard-4", 1),
		strings.Replace(gceTestVM, `"diskSizeGb":"32"`, `"diskSizeGb":"204801"`, 1),
		strings.Replace(gceTestVM, `"boot":true`, `"diskEncryptionKey":{"sha256":"customer-key"}`, 1),
		strings.Replace(gceTestVM, `"disks":`, `"other":`, 1),
	} {
		f := gceResources()
		f.vm = raw
		if slices.Contains(f.detail(t).Actions, "snapshot") || slices.Contains(f.reads, gceTestDiskPath) {
			t.Error("offered a machine image on an unsupported instance")
		}
	}
}

func TestGCETemplateLaunch(t *testing.T) {
	const regional = `{"id":"701","name":"approved","region":"projects/demo-project/regions/us-west1",
		"selfLink":"https://www.googleapis.com/compute/v1/projects/demo-project/regions/us-west1/instanceTemplates/approved",
		"properties":{"machineType":"n2-standard-2","disks":[{"initializeParams":{}}],"networkInterfaces":[{"subnetwork":"regions/us-west1/subnetworks/web"}]}}`
	const global = `{"id":"702","name":"base","selfLink":"projects/demo-project/global/instanceTemplates/base","properties":{"machineType":"e2-small"}}`
	writes, polls := 0, 0
	c := gceTestClient(t, func(r *http.Request, path string) string {
		switch path {
		case "/aggregated/instanceTemplates":
			unsafe := strings.Replace(strings.Replace(regional, "701", "703", 1), `"initializeParams":{}`, `"source":"existing-disk"`, 1)
			return `{"items":{"global":{"instanceTemplates":[` + global + `]},"regions/us-west1":{"instanceTemplates":[` + regional + `,` + unsafe + `]}}}`
		case "/zones":
			return `{"items":[{"name":"us-west1-b","status":"UP","region":"projects/demo-project/regions/us-west1"},{"name":"us-east1-c","status":"UP","region":"projects/demo-project/regions/us-east1"},{"name":"offline","status":"DOWN"}]}`
		case "/zones/us-west1-b/instances":
			writes++
			body, _ := io.ReadAll(r.Body)
			if r.Method != "POST" || string(body) != `{"name":"node"}` || r.URL.Query().Get("sourceInstanceTemplate") != "https://compute.googleapis.com"+gceTestRoot+"/regions/us-west1/instanceTemplates/701" {
				t.Fatal("incorrect instance template creation request")
			}
			return `{"name":"op-01","status":"PENDING","selfLink":"https://evil.example/not-used"}`
		case "/zones/us-west1-b/operations/op-01":
			polls++
			return `{"name":"op-01","status":"DONE"}`
		}
		t.Fatalf("unexpected path %s", path)
		return ""
	})
	d := gceDriver{}
	fields, err := d.choices(t.Context(), c)
	if err != nil || len(fields) != 2 || len(fields[0].Options) != 2 || len(fields[1].Options) != 2 {
		t.Fatalf("choices %v %v", fields, err)
	}
	for _, options := range []map[string]string{
		{"zone": "us-east1-c", "template": "701"}, {"zone": "us-west1-b", "template": "703"}, {"zone": "us-west1-b", "template": "../other"},
		{"zone": "us-west1-b", "template": "701", "metadata": "forbidden"}, {"zone": "us-west1-a", "template": "702"},
	} {
		if err := d.create(t.Context(), c, CreateRequest{Name: "node", Options: options}); err == nil || writes != 0 {
			t.Error("accepted unsafe template options")
		}
	}
	if err := d.create(t.Context(), c, CreateRequest{Name: "node", Options: map[string]string{"zone": "us-west1-b", "template": "701"}}); err != nil || writes != 1 || polls != 1 {
		t.Fatalf("create: %v writes %d polls %d", err, writes, polls)
	}
}
