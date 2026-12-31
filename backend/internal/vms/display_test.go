package vms

import (
	"context"
	"errors"
	"io"
	"net"
	"os"
	"testing"
	"time"
)

func displayGuest() *consoleFixture {
	return &consoleFixture{
		provider: Provider{ID: "libvirt", Tool: "virsh"},
		machine:  Machine{ID: hvUUID, Name: "web", State: "running", Display: "vnc"},
	}
}

func TestVMDisplayRequiresFreshGuestAndGrant(t *testing.T) {
	guest := displayGuest()
	s := newService(libvirtDisplayTestRunner{runner: testRunner{}, graphics: func(context.Context, string, *os.File) error {
		t.Fatal("disallowed connection reached libvirt")
		return nil
	}}, guest)
	defer s.Close()
	ctx := t.Context()
	m, err := s.Detail(ctx, "libvirt", hvUUID)
	if err != nil || m.TargetToken == "" {
		t.Fatal("missing review")
	}
	review := Connection{TargetToken: m.TargetToken}
	deny := func(provider, id string, conn Connection, want error) {
		t.Helper()
		stream, err := s.OpenDisplay(ctx, provider, id, conn)
		if stream != nil || err != want || len(s.consoles) != 0 {
			t.Fatalf("unexpected display %v, error %v, want %v and no active consoles, got %d", stream, err, want, len(s.consoles))
		}
	}
	deny("proxmox", hvUUID, review, errUnsupported)
	for _, id := range []string{"", "web", "-c", "127.0.0.1:5900", "/run/guest.sock", "00000000-0000-0000-0000-000000000000"} {
		deny("libvirt", id, review, errInvalid)
	}
	for _, c := range []Connection{{Address: "127.0.0.1"}, {User: "root"}, {Key: &LoginKey{}}} {
		c.TargetToken = m.TargetToken
		deny("libvirt", hvUUID, c, errInvalid)
	}
	deny("libvirt", hvUUID, Connection{}, errConflict)
	deny("libvirt", hvUUID, Connection{TargetToken: "old"}, errConflict)
	deny("libvirt", hvUUID, Connection{TargetToken: m.TargetToken, Authorize: func(context.Context) bool { return false }}, errSession)
	interrupted, cancel := context.WithCancel(ctx)
	c := Connection{TargetToken: m.TargetToken, Authorize: func(context.Context) bool { cancel(); return true }}
	if stream, err := s.OpenDisplay(interrupted, "libvirt", hvUUID, c); stream != nil || err != errSession || len(s.consoles) != 0 {
		t.Fatalf("continued after cancellation during authorization: %v", err)
	}
	cancel()
	guest.machine.ID = hvSecondUUID
	deny("libvirt", hvUUID, review, errMissing)
	deny("libvirt", hvSecondUUID, review, errConflict)
	guest.machine.ID = hvUUID
	guest.machine.Display = ""
	deny("libvirt", hvUUID, review, errConflict)
	deny("libvirt", hvUUID, Connection{TargetToken: targetToken("libvirt", "", guest.machine)}, errUnsupported)
	guest.machine.Display = "vnc"
	guest.machine.State = "paused"
	deny("libvirt", hvUUID, Connection{TargetToken: targetToken("libvirt", "", guest.machine)}, errConflict)
	guest.machine.State = "running"
	for range cap(s.consoles) {
		s.consoles <- struct{}{}
	}
	if stream, err := s.OpenDisplay(ctx, "libvirt", hvUUID, review); stream != nil || err == nil {
		t.Fatal("display exceeded the shared console limit")
	}
	for len(s.consoles) > 0 {
		<-s.consoles
	}
	s.Close()
	deny("libvirt", hvUUID, review, errSession)
}

func TestVMDisplayOwnsOnlyItsSocketAndReleasesAdmission(t *testing.T) {
	for _, reason := range []string{"close", "cancel", "shutdown", "expired grant", "helper failed"} {
		t.Run(reason, func(t *testing.T) {
			guest := displayGuest()
			var remote net.Conn
			var handedOff *os.File
			host := libvirtDisplayTestRunner{runner: testRunner{}, graphics: func(ctx context.Context, id string, socket *os.File) error {
				if _, bounded := ctx.Deadline(); !bounded || id != hvUUID || socket == nil {
					t.Fatal("invalid libvirt handoff")
				}
				handedOff = socket
				var err error
				// Duplicate the fd just as QEMU receives it through libvirt.
				remote, err = net.FileConn(socket)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { remote.Close() })
				if reason == "helper failed" {
					return errors.New("sensitive libvirt error")
				}
				return nil
			}}
			s := newService(host, guest)
			defer s.Close()
			s.consoles = make(chan struct{}, 1)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			review := Connection{TargetToken: targetToken("libvirt", "", guest.machine), Authorize: func(context.Context) bool {
				return reason != "expired grant" || handedOff == nil
			}}
			stream, err := s.OpenDisplay(ctx, "libvirt", hvUUID, review)
			if handedOff == nil {
				t.Fatalf("no socket handoff: %v", err)
			}
			if _, statErr := handedOff.Stat(); !errors.Is(statErr, os.ErrClosed) {
				t.Fatal("retained the hypervisor end of the socket")
			}
			deadline := time.Now().Add(3 * time.Second)
			if deadlineErr := remote.SetDeadline(deadline); deadlineErr != nil {
				t.Fatal(deadlineErr)
			}
			if reason == "expired grant" || reason == "helper failed" {
				want := errSession
				if reason == "helper failed" {
					want = errCommand
				}
				if err != want {
					t.Fatalf("unexpected public error %v, want %v", err, want)
				}
				if stream != nil || len(s.consoles) != 0 {
					t.Fatal("rejected display leaked a connection or slot")
				}
				if _, e := remote.Read(make([]byte, 1)); e != io.EOF {
					t.Fatalf("rejected display remained open: %v", e)
				}
				return
			}
			if err != nil || len(s.consoles) != 1 || stream.LocalAddr().Network() != "unix" {
				t.Fatalf("display %v, %v", stream, err)
			}
			defer stream.Close()
			if err := stream.SetDeadline(deadline); err != nil {
				t.Fatal(err)
			}
			for _, pair := range [][2]net.Conn{{remote, stream}, {stream, remote}} {
				const data = "RFB 003.008\n\x00\xff"
				if _, err := io.WriteString(pair[0], data); err != nil {
					t.Fatal(err)
				}
				buf := make([]byte, len(data))
				if _, err := io.ReadFull(pair[1], buf); err != nil || string(buf) != data {
					t.Fatalf("data %q %v", buf, err)
				}
			}
			done := make(chan error, 2)
			go func() { _, err := stream.Read(make([]byte, 1)); done <- err }()
			go func() { _, err := stream.Write(make([]byte, 4<<20)); done <- err }()
			switch reason {
			case "close":
				_ = stream.Close()
			case "cancel":
				cancel()
			case "shutdown":
				s.Close()
			}
			for range 2 {
				if err := <-done; !errors.Is(err, net.ErrClosed) {
					t.Fatalf("blocked I/O survived %s: %v", reason, err)
				}
			}
			select {
			case s.consoles <- struct{}{}:
				<-s.consoles
			case <-time.After(time.Second):
				t.Fatal("console slot not released")
			}
			_ = stream.Close()
		})
	}
}

func TestVMDisplayShutdownDuringHandoff(t *testing.T) {
	guest := displayGuest()
	started := make(chan struct{})
	host := libvirtDisplayTestRunner{runner: testRunner{}, graphics: func(ctx context.Context, id string, socket *os.File) error {
		close(started)
		<-ctx.Done()
		return ctx.Err()
	}}
	s := newService(host, guest)
	defer s.Close()
	done := make(chan error, 1)
	go func() {
		_, err := s.OpenDisplay(t.Context(), "libvirt", hvUUID, Connection{TargetToken: targetToken("libvirt", "", guest.machine)})
		done <- err
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("handoff never began")
	}
	s.Close()
	select {
	case err := <-done:
		if err != errTimeout || len(s.consoles) != 0 {
			t.Fatalf("shutdown leaked the pending display: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("shutdown did not interrupt the handoff")
	}
}
