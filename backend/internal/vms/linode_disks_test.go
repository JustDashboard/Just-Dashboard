package vms

import (
	"fmt"
	"net/http"
	"slices"
	"testing"
)

func TestLinodeProtectsReplacementDisks(t *testing.T) {
	current, writes := 61, 0
	c := linodeTestClient(t, func(r *http.Request) (int, string) {
		if r.Method != "GET" {
			writes++
			return 200, "{}"
		}
		switch r.URL.Path {
		case "/v4/linode/instances":
			return 200, linodePage(1, 1, 1, linodeTestVM)
		case "/v4beta/linode/instances/42":
			return 200, linodeTestUnlocked
		case "/v4/linode/instances/42/disks":
			return 200, linodePage(1, 1, 1, fmt.Sprintf(`{"id":%d,"label":"boot","size":81408,"filesystem":"ext4","status":"ready"}`, current))
		case "/v4/linode/instances/42/backups":
			return 200, `{"automatic":[{"id":73,"status":"successful","available":true}],"snapshot":{"current":null,"in_progress":null}}`
		case "/v4/linode/instances/42/ips":
			return 200, linodeTestIPs
		default:
			t.Fatalf("unexpected %s", r.URL)
			return 500, ""
		}
	})
	ctx := t.Context()
	st := vmAccountsFixture(t)
	local := newService(testRunner{})
	t.Cleanup(local.Close)
	cloud := newCloud(NewAccounts(st.Store, st.Sealer), local, linodeDriver{})
	t.Cleanup(cloud.Close)
	cloud.client = c.client
	v := cloud.For(1)
	if err := v.Save(ctx, "linode", "", c.credentials); err != nil {
		t.Fatal(err)
	}
	inv := v.Inventory(ctx, "linode")
	if len(inv.Machines) != 1 {
		t.Fatal("expected one test guest")
	}
	guest := inv.Machines[0]
	for _, name := range []string{"db", "a--b", "api-worker"} {
		err := v.ValidateCreate(ctx, "linode", CreateRequest{Name: name, Revision: inv.Providers[0].Revision})
		if (name == "api-worker") != (err == nil) {
			t.Fatalf("preflight %s: %v", name, err)
		}
	}
	reviewed, err := v.Detail(ctx, "linode", guest.ID)
	if err != nil {
		t.Fatal(err)
	}
	driver := linodeDriver{}
	native, err := driver.detail(ctx, c, Machine{ID: "42", State: "stopped"})
	if err != nil {
		t.Fatal(err)
	}
	current = 62
	for _, change := range []Change{{Action: "delete"}, {Action: "restore", Snapshot: "73"}} {
		if !slices.Contains(reviewed.Actions, change.Action) {
			t.Fatal("unusable fixture")
		}
		change.TargetToken = reviewed.TargetToken
		if err := v.Change(ctx, "linode", guest.ID, change); err != errConflict {
			t.Fatalf("replacement accepted after review: %v", err)
		}
		if err := driver.change(ctx, c, native, change); err != errConflict {
			t.Fatalf("replacement accepted during dispatch: %v", err)
		}
	}
	current = 0
	unavailable, err := v.Detail(ctx, "linode", guest.ID)
	if err != nil || slices.Contains(unavailable.Actions, "delete") || slices.Contains(unavailable.Actions, "restore") || writes != 0 {
		t.Fatal("unverified disk permitted destructive action", err, writes)
	}
	a, b := linodeDisk{ID: 1, Size: 4096}, linodeDisk{ID: 2, Size: 4096}
	if linodeDiskRevision([]linodeDisk{a, b}) != linodeDiskRevision([]linodeDisk{b, a}) || linodeDiskRevision([]linodeDisk{a, a}) != "" {
		t.Fatal("disk identity ambiguous or unstable")
	}
}
