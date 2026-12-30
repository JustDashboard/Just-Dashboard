package vms

import (
	"context"
	"net"
	"os"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"golang.org/x/sys/unix"
)

func (d libvirtDomain) hasVNC() bool {
	count := 0
	for _, device := range d.Graphics {
		if device.Type == "vnc" {
			count++
		}
	}
	return count == 1
}

func libvirtDisplayID(id string) bool {
	return vmUUID.MatchString(id) && id != "00000000-0000-0000-0000-000000000000"
}

// A probe has neither a domain nor a socket. Only the host runner knows
// how to pass an already-open socket to a system libvirt client.
type libvirtDisplayRunner interface {
	libvirtGraphics(context.Context, string, *os.File) error
}

func libvirtDisplayAvailable(ctx context.Context, r runner) bool {
	host, ok := r.(libvirtDisplayRunner)
	if !ok || ctx.Err() != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return host.libvirtGraphics(ctx, "", nil) == nil && ctx.Err() == nil
}

// libvirt indexes all graphics devices, including SPICE. Resolve that
// index at attachment using the active, non-secret XML, never a port,
// listen address or socket path. Flags zero preserve VNC authentication.
const libvirtGraphicsPython = `
import sys
import xml.etree.ElementTree as ET
import libvirt

if not callable(getattr(libvirt.virDomain, "openGraphics", None)):
    sys.exit(1)
if len(sys.argv) == 1:
    sys.exit(0)

guest = sys.argv[1]
conn = libvirt.open("qemu:///system")
try:
    dom = conn.lookupByUUIDString(guest)
    if dom.UUIDString() != guest:
        sys.exit(1)
    xml = dom.XMLDesc(0)
    if len(xml) > 8 * 1024 * 1024 or "<!DOCTYPE" in xml or "<!ENTITY" in xml:
        sys.exit(1)
    root = ET.fromstring(xml)
    if root.tag != "domain" or root.findtext("uuid") != guest:
        sys.exit(1)
    devices = root.findall("./devices/graphics")
    vnc = [i for i, device in enumerate(devices) if device.get("type") == "vnc"]
    if len(vnc) != 1 or dom.state(0)[0] != libvirt.VIR_DOMAIN_RUNNING:
        sys.exit(1)
    if dom.openGraphics(vnc[0], sys.stdin.fileno(), 0) not in (0, None):
        sys.exit(1)
finally:
    conn.close()
`

func (hostRunner) libvirtGraphics(ctx context.Context, id string, socket *os.File) error {
	args := []string{"-I", "-B", "-c", libvirtGraphicsPython}
	if id != "" || socket != nil {
		if !libvirtDisplayID(id) || socket == nil {
			return errInvalid
		}
		args = append(args, id)
	}
	cmd := hostexec.CommandOnHost(ctx, "/usr/bin/python3", args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "LC_ALL=C", "LANG=C", "HOME=/"}
	if socket != nil {
		cmd.Stdin = socket
	}
	_, err := hostexec.RunGroup(ctx, cmd, time.Second)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		return fail("Libvirt could not open this VNC display. Check the guest and the server’s Python 3 libvirt bindings.")
	}
	return nil
}

func openLibvirtDisplay(ctx context.Context, r runner, id string) (net.Conn, error) {
	host, ok := r.(libvirtDisplayRunner)
	if !ok || !libvirtDisplayID(id) {
		return nil, errUnsupported
	}
	// Only stdin reaches the short-lived helper. libvirt hands that end
	// to QEMU, so neither the helper nor a listener needs to stay alive.
	fds, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_STREAM|unix.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, errUnavailable
	}
	local := os.NewFile(uintptr(fds[0]), "vm-display")
	peer := os.NewFile(uintptr(fds[1]), "vm-graphics")
	defer local.Close()
	defer peer.Close()
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := host.libvirtGraphics(ctx, id, peer); err != nil {
		return nil, publicError(err)
	}
	if ctx.Err() != nil {
		return nil, errTimeout
	}
	// FileConn duplicates the local fd and registers it with the poller.
	// Closing the connection can then interrupt blocked reads and writes.
	conn, err := net.FileConn(local)
	if err != nil {
		return nil, errUnavailable
	}
	return conn, nil
}
