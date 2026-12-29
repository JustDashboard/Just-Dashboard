package vms

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

type libvirtDisplayTestRunner struct {
	runner
	graphics func(context.Context, string, *os.File) error
}

func (r libvirtDisplayTestRunner) libvirtGraphics(ctx context.Context, id string, f *os.File) error {
	if r.graphics != nil {
		return r.graphics(ctx, id, f)
	}
	if id != "" || f != nil {
		return errUnsupported
	}
	return nil
}

func withLibvirtDisplay(r runner) runner {
	return libvirtDisplayTestRunner{runner: r}
}

func TestLibvirtDisplayDiscovery(t *testing.T) {
	const vnc = `<graphics type="vnc" port="6123" passwd="sensitive"><listen type="socket" socket="/sensitive/path"/></graphics>`
	const spice = `<graphics type="spice"/>`
	for _, tc := range []struct {
		name, state, devices string
		bindings, want       bool
	}{
		{"VNC", "running", vnc, true, true},
		{"mixed graphics", "running", spice + vnc, true, true},
		{"SPICE", "running", spice, true, false},
		{"no display", "running", "", true, false},
		{"ambiguous", "running", vnc + vnc, true, false},
		{"paused", "paused", vnc, true, false},
		{"off", "shut off", vnc, true, false},
		{"missing bindings", "running", vnc, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			doc := "<domain><name>web</name><uuid>" + hvUUID + "</uuid><devices><console type='pty'/>" + tc.devices + "</devices></domain>"
			var host runner = hvScript(t,
				virshCall(hvUUID+" web\n", "list", "--all", "--uuid", "--name"),
				virshCall("Domain: 'web'\n state.state=1\n", "domstats", "--state", "--vcpu", "--balloon", "--raw", "--nowait"),
				virshCall(strings.Replace(libvirtInfo, "running", tc.state, 1), "dominfo", hvUUID),
				virshCall(doc, "dumpxml", hvUUID),
				virshCall("", "domblkinfo", hvUUID, "--all"),
				virshCall("", "snapshot-list", hvUUID, "--name"),
			)
			if tc.bindings {
				host = withLibvirtDisplay(host)
			}
			d := libvirtDriver{}
			list, err := d.list(t.Context(), host)
			if err != nil || len(list) != 1 || list[0].Display != "" {
				t.Fatalf("unexpected inventory %+v %v", list, err)
			}
			m, err := d.detail(t.Context(), host, list[0])
			if err != nil || (m.Display == "vnc") != tc.want || (m.Console == "serial") != (tc.state == "running") {
				t.Fatalf("wrong display or serial console %+v %v", m, err)
			}
			if data, err := json.Marshal(m); err != nil || strings.Contains(string(data), "sensitive") || strings.Contains(string(data), "6123") {
				t.Fatalf("exposed the graphics configuration: %s %v", data, err)
			}
		})
	}
}

// Exercise the actual isolated helper against an in-process Python double.
// It never imports the real libvirt module or connects to a system service.
const libvirtGraphicsDouble = `
import os
import socket
import sys
import types

case = os.environ["DISPLAY_TEST"]
expected = "6695eb01-f6a4-8304-79aa-97f2502e193f"
class Domain:
    def UUIDString(self):
        return "different" if case == "identity" else expected
    def state(self, flags):
        assert flags == 0
        return (3 if case == "paused" else 1, 0)
    def XMLDesc(self, flags):
        assert flags == 0
        vnc = '<graphics type="vnc" port="6123" listen="1.2.3.4"/>'
        devices = '<graphics type="spice"/>'
        if case != "spice":
            devices += vnc
        if case == "duplicates":
            devices += vnc
        guest = "different" if case == "xml" else expected
        prefix = "<!DOCTYPE domain>" if case == "doctype" else ""
        return prefix + "<domain><uuid>" + guest + "</uuid><devices>" + devices + "</devices></domain>"
    def openGraphics(self, index, fd, flags):
        assert index == 1 and fd == 0 and flags == 0
        with socket.socket(fileno=fd) as stream:
            assert stream.family == socket.AF_UNIX and stream.type == socket.SOCK_STREAM
            assert not stream.getsockname() and not stream.getpeername()
            stream.sendall(b"RFB 003.008\n")
        return 0

class Session:
    def lookupByUUIDString(self, guest):
        assert guest == expected
        return Domain()
    def close(self):
        pass

def connect(uri):
    assert uri == "qemu:///system"
    return Session()

sys.modules["libvirt"] = types.SimpleNamespace(open=connect, virDomain=Domain, VIR_DOMAIN_RUNNING=1)
`

func TestLibvirtDisplayHelper(t *testing.T) {
	if _, err := os.Stat("/usr/bin/python3"); os.IsNotExist(err) {
		t.Skip("requires Python 3 for the isolated libvirt client double")
	}
	for _, tc := range []string{"mixed", "identity", "xml", "paused", "spice", "duplicates", "doctype"} {
		t.Run(tc, func(t *testing.T) {
			host := libvirtDisplayTestRunner{runner: testRunner{}, graphics: func(ctx context.Context, id string, f *os.File) error {
				cmd := exec.CommandContext(ctx, "/usr/bin/python3", "-I", "-B", "-c", libvirtGraphicsDouble+libvirtGraphicsPython, id)
				cmd.Env = []string{"DISPLAY_TEST=" + tc, "LANG=C"}
				cmd.Stdin = f
				return cmd.Run()
			}}
			stream, err := openLibvirtDisplay(t.Context(), host, hvUUID)
			if tc != "mixed" {
				if err == nil || stream != nil {
					t.Fatalf("the helper attached after a change to %s", tc)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			defer stream.Close()
			if err := stream.SetReadDeadline(time.Now().Add(3 * time.Second)); err != nil {
				t.Fatal(err)
			}
			// EOF after the fixture exits verifies that the parent did not
			// keep a duplicate of the endpoint transferred to libvirt.
			payload, err := io.ReadAll(stream)
			if err != nil || string(payload) != "RFB 003.008\n" {
				t.Fatalf("graphics bytes: %q %v", payload, err)
			}
		})
	}
}
