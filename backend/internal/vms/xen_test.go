package vms

import (
	"slices"
	"strings"
	"testing"
)

const (
	xenHeader    = "Name                                        ID   Mem VCPUs\tState\tTime(s)   UUID                            Reason-Code\tSecurity Label\n"
	xenWeb       = "web  14 4096 4 -b----  120.3 " + hvUUID + " - -\n"
	xenWebConfig = `[{"domid":14,"config":{"c_info":{"name":"web","uuid":"` + hvUUID + `","driver_domain":"False"},
		"disks":[{"vdev":"xvda","format":"raw","pdev_path":"/sensitive"},{"vdev":"xvdc","is_cdrom":1}],
		"nics":[{"devid":0,"mac":"52:54:00:aa:bb:cc","ip":"10.1.2.3/24","bridge":"xenbr0","script":"sensitive"}]}}]`
)

func TestXenExcludesHostAndUsesNamedGuestWithConfirmedUUID(t *testing.T) {
	d := xenDriver{}
	r := hvScript(t,
		hvCall{[]string{"xl", "list", "--verbose"}, xenHeader + "control 0 8192 8 r----- 203.0 " + hvSecondUUID + " - -\n" + xenWeb + "staging server 16 1024 2 --p--- 0.2 " + hvSecondUUID + " - -\n"},
		hvCall{[]string{"xl", "list", "--long", "web"}, xenWebConfig},
		hvCall{[]string{"xl", "pause", "web"}, ""},
		hvCall{[]string{"xl", "list", "--verbose", "web"}, xenHeader + strings.Replace(xenWeb, "-b----", "--p---", 1)},
		hvCall{[]string{"xl", "unpause", "web"}, ""},
		hvCall{[]string{"xl", "list", "--verbose", "web"}, xenHeader + xenWeb},
		hvCall{[]string{"xl", "shutdown", "web"}, ""},
		hvCall{[]string{"xl", "reboot", "web"}, ""},
		hvCall{[]string{"xl", "destroy", "web"}, ""})
	list, err := d.list(t.Context(), r)
	if err != nil || len(list) != 2 || list[0].ID != hvUUID || list[0].MemoryMiB != 4096 || list[0].CPUs != 4 || list[0].State != "running" ||
		list[1].Name != "staging server" || list[1].State != "paused" {
		t.Fatalf("list: %+v, %v", list, err)
	}
	m, err := d.detail(t.Context(), r, list[0])
	if err != nil || len(m.Disks) != 1 || m.Disks[0].Name != "xvda" || len(m.Networks) != 1 || m.Networks[0].Network != "xenbr0" || !slices.Equal(m.Addresses, []string{"10.1.2.3"}) {
		t.Fatalf("detail: %+v, %v", m, err)
	}
	hvCheckActions(t, m, []string{"shutdown", "restart", "pause", "force-stop"}, []string{"start", "delete", "clone"})
	if argv, err := d.console(m); err != nil || !slices.Equal(argv, []string{"xl", "console", "web"}) {
		t.Fatalf("console: %q %v", argv, err)
	}
	for _, action := range []string{"pause", "resume", "shutdown", "restart", "force-stop"} {
		if err := d.change(t.Context(), r, m, Change{Action: action}); err != nil {
			t.Fatal(err)
		}
	}
}

func TestXenNeverControlsAmbiguousOrHostDomains(t *testing.T) {
	d := xenDriver{}
	r := hvScript(t)
	for _, name := range []string{"Domain-0", "dom0", "0", "000", "4294967296", "31", "xenstore", "web-dm", "xen-stubdom", "--help", "name with space", "bad\nname"} {
		m := Machine{ID: hvUUID, Name: name, State: "running", Console: "serial"}
		if _, err := d.console(m); err == nil {
			t.Errorf("console accepted %q", name)
		}
		if err := d.change(t.Context(), r, m, Change{Action: "shutdown"}); err == nil {
			t.Errorf("shutdown accepted %q", name)
		}
	}
	for _, bad := range []string{"", xenHeader + "bad row", xenHeader + xenWeb + xenWeb} {
		if _, err := xenDomains([]byte(bad)); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	for _, bad := range []string{strings.Replace(xenWebConfig, "14", "0", 1), strings.Replace(xenWebConfig, hvUUID, hvSecondUUID, 1), strings.Replace(xenWebConfig, "web", "other", 1)} {
		r := hvScript(t, hvCall{[]string{"xl", "list", "--long", "web"}, bad})
		if _, err := d.detail(t.Context(), r, Machine{ID: hvUUID, Name: "web", State: "running"}); err != errConflict {
			t.Errorf("expected conflict for %q, got %v", bad, err)
		}
	}
	for _, unavailable := range []string{strings.Replace(xenWebConfig, "False", "True", 1), "<unavailable>", "[]"} {
		r := hvScript(t, hvCall{[]string{"xl", "list", "--long", "web"}, unavailable})
		m, err := d.detail(t.Context(), r, Machine{ID: hvUUID, Name: "web", State: "running"})
		if err != nil || m.Note == "" || len(m.Actions) != 0 || m.Console != "" {
			t.Errorf("unsafe domain controllable: %+v %v", m, err)
		}
	}
}

func TestXenPauseVerifiesResult(t *testing.T) {
	r := hvScript(t, hvCall{[]string{"xl", "pause", "web"}, ""}, hvCall{[]string{"xl", "list", "--verbose", "web"}, xenHeader + xenWeb})
	err := (xenDriver{}).change(t.Context(), r, Machine{ID: hvUUID, Name: "web"}, Change{Action: "pause"})
	if err != errCommand {
		t.Errorf("unapplied pause appeared to work: %v", err)
	}
}

func TestXenRespectsCustomPowerPolicies(t *testing.T) {
	out := strings.Replace(xenWebConfig, `"c_info"`, `"on_reboot":"destroy","on_poweroff":"restart","c_info"`, 1)
	r := hvScript(t, hvCall{[]string{"xl", "list", "--long", "web"}, out})
	m, err := (xenDriver{}).detail(t.Context(), r, Machine{ID: hvUUID, Name: "web", State: "running"})
	if err != nil {
		t.Fatal(err)
	}
	hvCheckActions(t, m, []string{"pause"}, []string{"restart", "shutdown"})
}
