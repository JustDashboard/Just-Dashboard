package vms

import (
	"strings"
	"testing"
)

const vboxReviewConfig = `name="web"
UUID="` + hvUUID + `"
VMState="poweroff"
storagecontrollername0="SATA=SSD"
"SATA=SSD-0-0"="/sensitive/web.vdi"
"SATA=SSD-ImageUUID-0-0"="` + hvSecondUUID + `"
`

func TestVirtualBoxRejectsReplacedMediaBeforeDeleteOrClone(t *testing.T) {
	show := func(config string) hvCall { return vboxCall(config, "showvminfo", hvUUID, "--machinereadable") }
	read := func(config, registry string) []hvCall {
		return []hvCall{
			vboxCall("\"web\" {"+hvUUID+"}\n", "list", "vms"),
			vboxCall("Name: web\nUUID: "+hvUUID+"\nState: powered off\n", "list", "--long", "vms"),
			show(config),
			vboxCall(registry, "list", "hdds"),
		}
	}
	const other = "66d5eb01-f6a4-8304-79aa-97f2502e193e"
	const fields = "\nStorage format: VDI\nCapacity: 8192 MBytes\n"
	registry := "UUID: " + hvSecondUUID + fields + "UUID: " + other + fields
	replaced := strings.Replace(vboxReviewConfig, hvSecondUUID, other, 1)
	for _, tc := range []struct{ name, config, registry string }{
		{"same capacity", replaced, registry},
		{"no registry", replaced, "<unavailable>"},
		{"same image ID at new location", strings.Replace(vboxReviewConfig, "web.vdi", "new.vdi", 1), registry},
	} {
		t.Run(tc.name, func(t *testing.T) {
			hvCheckReplacedStorage(t, virtualboxDriver{}, hvUUID, read(vboxReviewConfig, tc.registry), read(tc.config, tc.registry), show(tc.config))
		})
	}
}

func TestVirtualBoxRefusesAmbiguousAttachmentsAndRecentlyStartedGuests(t *testing.T) {
	show := func(config string) hvCall { return vboxCall(config, "showvminfo", hvUUID, "--machinereadable") }
	d := virtualboxDriver{}
	r := hvScript(t, show(vboxReviewConfig), vboxCall("", "list", "hdds"))
	m, err := d.detail(t.Context(), r, Machine{ID: hvUUID, Name: "web"})
	if err != nil {
		t.Fatal(err)
	}
	for _, cfg := range []string{
		vboxReviewConfig + `"SATA=SSD-ImageUUID-0-0"="` + hvUUID + `"`,
		strings.Replace(vboxReviewConfig, "poweroff", "running", 1),
		strings.Replace(vboxReviewConfig, "-0-0", "-1-0", 2),
	} {
		if err := d.change(t.Context(), hvScript(t, show(cfg)), m, Change{Action: "delete"}); err != errConflict {
			t.Fatalf("unregistered a changed VM: %v", err)
		}
	}
}
