package vms

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestUpcloudSSHRequiresPublicAttachments(t *testing.T) {
	d := upcloudDriver{}
	const summary = `"uuid":"` + upcloudVM + `","zone":"fi-hel1","title":"web","state":"started","core_number":1,"memory_amount":1024`
	const interfaces = `"networking":{"interfaces":{"interface":[
		{"type":"public","ip_addresses":{"ip_address":[
			{"address":"8.8.8.1"},{"address":"8.8.8.2","access":"private"},{"address":"8.8.8.3","access":"utility"},
			{"address":"8.8.8.4","access":"unknown"},{"address":"8.8.8.5"},{"address":"8.8.8.6"},{"address":"10.0.0.4"}]}},
		{"type":"private","ip_addresses":{"ip_address":[{"address":"8.8.8.7","access":"public"},{"address":"8.8.8.8"}]}},
		{"type":"utility","ip_addresses":{"ip_address":[{"address":"8.8.8.9"}]}},
		{"type":"unknown","ip_addresses":{"ip_address":[{"address":"8.8.8.10"}]}},
		{"ip_addresses":{"ip_address":[{"address":"8.8.8.11","access":"public"}]}},
		{"type":"public","ip_addresses":{"ip_address":[{"address":"8.8.8.8"},{"address":"2606:4700:4700::1111"}]}}
	]}}`
	const addressList = `{"ip_addresses":{"ip_address":[
		{"address":"8.8.8.12","access":"public"},{"address":"8.8.8.13","access":"utility"},
		{"address":"8.8.8.14","access":"private"},{"address":"8.8.8.15","access":"unrecognized"},
		{"address":"8.8.8.16"},{"address":"::ffff:8.8.8.5","access":"private"},{"address":"8.8.8.6"},
		{"address":"8.8.8.17","access":"public"},{"address":"8.8.8.17","access":"utility"},
		{"address":"8.8.8.18","access":"utility"},{"address":"8.8.8.18","access":"public"}
	]}}`
	details := `{"server":{` + summary + `,` + interfaces + `,` + addressList[1:] + `}`
	server := upcloudRead("/server"+upcloudPage, `{"servers":{"server":[{`+summary+`,`+interfaces+`}]}}`)
	addresses := upcloudRead("/ip_address", strings.ReplaceAll(addressList, `{"address":`, `{"server":"`+upcloudVM+`","address":`))
	inventory, err := d.list(t.Context(), upcloudTestClient(t, server, addresses))
	if err != nil || len(inventory) != 1 {
		t.Fatal("reading UpCloud inventory", err)
	}
	detail, err := d.detail(t.Context(), upcloudTestClient(t, upcloudRead(upcloudServerURL, details)), Machine{ID: upcloudVM, Project: "fi-hel1"})
	if err != nil {
		t.Fatal(err)
	}
	for _, m := range []Machine{inventory[0], detail} {
		m.Cloud = true
		want := []string{"8.8.8.1", "2606:4700:4700::1111", "8.8.8.12"}
		if !slices.Equal(m.Addresses, want) || !slices.Equal(sshAddresses(m), want) {
			t.Fatalf("unverified SSH targets %v", m.Addresses)
		}
		for _, address := range []string{
			"8.8.8.2", "8.8.8.3", "8.8.8.4", "8.8.8.5", "8.8.8.6", "8.8.8.7", "8.8.8.8", "8.8.8.9",
			"8.8.8.10", "8.8.8.11", "8.8.8.13", "8.8.8.14", "8.8.8.15", "8.8.8.16", "8.8.8.17", "8.8.8.18", "10.0.0.4",
		} {
			if !slices.ContainsFunc(m.Networks, func(n Network) bool { return slices.Contains(n.Addresses, address) }) {
				t.Errorf("missing interface detail for %s", address)
			}
		}
	}
	// A server detail response alone must not turn an account-wide private
	// attachment into a public target.
	conflict := upcloudRead(upcloudServerURL, `{"server":{`+summary+`,"ip_addresses":{"ip_address":[{"access":"public","address":"8.8.8.14"}]}}}`)
	got, err := d.detail(t.Context(), upcloudTestClient(t, conflict), inventory[0])
	if err != nil || len(got.Addresses) != 0 || len(got.Networks) != 1 {
		t.Fatal("server overrode a private address in inventory", err)
	}
}

func TestUpcloudStartRequiresStorage(t *testing.T) {
	d := upcloudDriver{}
	selected := Machine{ID: upcloudVM, Project: "fi-hel1"}
	for _, devices := range []string{`[]`, `[{"type":"cdrom","storage":""}]`, `[{"type":"disk","storage_size":25}]`} {
		server := upcloudRead(upcloudServerURL, `{"server":{"uuid":"`+upcloudVM+`","zone":"fi-hel1","title":"web","state":"stopped","core_number":1,"memory_amount":1024,"storage_devices":{"storage_device":`+devices+`}}}`)
		m, err := d.detail(t.Context(), upcloudTestClient(t, server), selected)
		if err != nil || slices.Contains(m.Actions, "start") || !slices.Contains(m.Actions, "delete") || !strings.Contains(m.Note, "floating IPs") || !strings.Contains(m.Note, "charges") {
			t.Fatal("misleading actions or deletion consequences for diskless server", err)
		}
		if err := d.change(t.Context(), upcloudTestClient(t), m, Change{Action: "start"}); err != errConflict {
			t.Fatal("attempted to start without storage", err)
		}
	}
}

func TestUpcloudRechecksServerAfterBackupLookup(t *testing.T) {
	d := upcloudDriver{}
	for _, action := range []string{"start", "delete", "shutdown", "restart", "force-stop"} {
		t.Run(action, func(t *testing.T) {
			raw := upcloudDetails
			if action != "start" && action != "delete" {
				raw = strings.Replace(raw, "stopped", "started", 1)
			}
			reviewed := upcloudFixtureMachine(t, raw)
			latest := upcloudRead(upcloudServerURL, strings.Replace(raw, upcloudDiskID, upcloudImageID, 1))
			if err := d.change(t.Context(), upcloudTestClient(t, latest), reviewed, Change{Action: action}); err != errConflict {
				t.Fatalf("accepted a replacement boot disk: %v", err)
			}
		})
	}
}

func TestUpcloudRestoreRejectsReassignedDisks(t *testing.T) {
	d := upcloudDriver{}
	server := upcloudRead(upcloudServerURL, upcloudDetails)
	source := upcloudRead("/storage/"+upcloudDiskID, upcloudSourceReply)
	backup := upcloudRead("/storage/"+upcloudBackupID, `{"storage":`+upcloudBackup+`}`)
	batch := upcloudRead("/storage/backup"+upcloudPage, `{"storages":{"storage":[`+upcloudBackup+`]}}`)
	m, err := d.detail(t.Context(), upcloudTestClient(t, server, source, batch), Machine{ID: upcloudVM, Project: "fi-hel1"})
	if err != nil || !slices.Contains(m.Actions, "restore") {
		t.Fatal("fixture has no restore action", err)
	}
	replace := func(step upcloudStep, old, next string) upcloudStep {
		step.response = strings.ReplaceAll(step.response, old, next)
		return step
	}
	swapped := replace(server, upcloudDiskID, upcloudImageID)
	if targetToken("upcloud", "rev", upcloudFixtureMachine(t, swapped.response)) == targetToken("upcloud", "rev", upcloudFixtureMachine(t, server.response)) {
		t.Fatal("a same-size replacement disk reused the reviewed target")
	}
	// Each script ends in a GET. Any operation after the recorded reads
	// causes upcloudTestClient to fail, including a restore to a moved disk.
	for name, reads := range map[string][]upcloudStep{
		"substitution before preflight": {swapped},
		"different backup UUID":         {server, source, replace(backup, upcloudBackupID, upcloudImageID)},
		"renamed backup":                {server, source, replace(backup, "before", "after")},
		"recreated backup":              {server, source, replace(backup, "09:20:00", "09:20:01")},
		"unknown backup age":            {server, source, replace(backup, "2026-08-26T09:20:00Z", "")},
		"disk replaced":                 {server, source, backup, swapped},
		"disk detached from server":     {server, source, backup, replace(server, upcloudDiskID, "")},
		"server started":                {server, source, backup, replace(server, "stopped", "started")},
		"server plan changed":           {server, source, backup, replace(server, "PREMIUM-1xCPU-1GB", "custom")},
		"origin detached":               {server, source, backup, server, replace(source, `["`+upcloudVM+`"]`, `[]`)},
		"origin transferred":            {server, source, backup, server, replace(source, upcloudVM, upcloudOther)},
		"origin shared":                 {server, source, backup, server, replace(source, upcloudVM, upcloudVM+`","`+upcloudOther)},
		"backup no longer linked":       {server, source, backup, server, replace(source, upcloudBackupID, upcloudImageID)},
	} {
		t.Run(name, func(t *testing.T) {
			err := d.change(t.Context(), upcloudTestClient(t, reads...), m, Change{Action: "restore", Snapshot: upcloudBackupID})
			if err != errConflict {
				t.Fatal("did not reject stale restore", err)
			}
		})
	}
	for _, created := range []string{"", "yesterday"} {
		bad := replace(batch, "2026-08-26T09:20:00Z", created)
		latest, err := d.detail(t.Context(), upcloudTestClient(t, server, source, bad), m)
		if err != nil || len(latest.Snapshots) != 0 || slices.Contains(latest.Actions, "restore") {
			t.Fatal("an undated backup was offered for restore", err)
		}
	}
}

func TestUpcloudResizeRejectsStaleAllocation(t *testing.T) {
	d := upcloudDriver{}
	change := Change{Action: "resize", CPUs: 2, MemoryMiB: 4096}
	for _, tc := range []struct {
		plan, replacement string
		catalog           upcloudStep
	}{
		{"PREMIUM-1xCPU-1GB", "STARTER-1xCPU-1GB", upcloudRead("/plan", upcloudPlansReply)},
		{"custom", "PREMIUM-1xCPU-1GB", upcloudRead("/server_size", `{"server_sizes":{"server_size":[{"core_number":"2","memory_amount":"4096"}]}}`)},
	} {
		t.Run(tc.plan, func(t *testing.T) {
			server := upcloudRead(upcloudServerURL, strings.Replace(upcloudDetails, "PREMIUM-1xCPU-1GB", tc.plan, 1))
			m := upcloudFixtureMachine(t, server.response)
			for _, changeToServer := range [][2]string{
				{tc.plan, tc.replacement},
				{"stopped", "started"},
				{`"core_number":"1"`, `"core_number":"2"`},
				{`"memory_amount":"1024"`, `"memory_amount":"2048"`},
				{`"plan":`, `"devices":{"device":[{"type":"gpu"}]},"plan":`},
				{upcloudDiskID, upcloudImageID},
			} {
				latest := upcloudRead(server.path, strings.Replace(server.response, changeToServer[0], changeToServer[1], 1))
				if targetToken("upcloud", "rev", upcloudFixtureMachine(t, latest.response)) == targetToken("upcloud", "rev", m) {
					t.Error("target token missed a resource change", changeToServer[0])
				}
				for _, steps := range [][]upcloudStep{{latest}, {server, tc.catalog, latest}} {
					if err := d.change(t.Context(), upcloudTestClient(t, steps...), m, change); err != errConflict {
						t.Fatal("did not reject a stale resize", changeToServer[0], err)
					}
				}
			}
		})
	}
}

func TestUpcloudResizeRequiresConfirmedAllocation(t *testing.T) {
	d := upcloudDriver{}
	server := upcloudRead(upcloudServerURL, upcloudDetails)
	m := upcloudFixtureMachine(t, upcloudDetails)
	plans := upcloudRead("/plan", upcloudPlansReply)
	change := Change{Action: "resize", CPUs: 2, MemoryMiB: 4096}
	put := upcloudStep{"PUT", server.path, `{"server":{"plan":"PREMIUM-2xCPU-4GB"}}`, 202, upcloudOK}
	if err := d.change(t.Context(), upcloudTestClient(t, server, plans, server, put), m, change); err == nil {
		t.Fatal("a UUID alone was accepted as a confirmed allocation")
	}
	for key, value := range map[string]any{"zone": "de-fra1", "uuid": upcloudOther, "plan": "STARTER-2xCPU-4GB", "memory_amount": 1024, "core_number": 1} {
		res := map[string]any{"uuid": upcloudVM, "zone": "fi-hel1", "core_number": 2, "memory_amount": 4096, "plan": "PREMIUM-2xCPU-4GB"}
		res[key] = value
		raw, err := json.Marshal(map[string]any{"server": res})
		if err != nil {
			t.Fatal(err)
		}
		put.response = string(raw)
		err = d.change(t.Context(), upcloudTestClient(t, server, plans, server, put), m, change)
		if err == nil || !strings.Contains(err.Error(), "before retrying") {
			t.Error("a mismatched allocation was reported as successful", key, err)
		}
	}
}
