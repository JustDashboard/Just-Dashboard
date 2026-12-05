package backups

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
)

// The keeper's side of a hand-over, served from memory: a request server over
// sftp.InMemHandler, so no path the sender names ever reaches this machine's
// file system.

const handOverAge = "age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq"

type memKeeper struct {
	files  sftp.Handlers
	host   ssh.Signer
	client ssh.PublicKey
}

func (m *memKeeper) serve(listener net.Listener, host ssh.Signer) {
	config := &ssh.ServerConfig{
		PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if meta.User() == "jdpeer-7a0d3c1e" && string(key.Marshal()) == string(m.client.Marshal()) {
				return nil, nil
			}
			return nil, errors.New("denied")
		},
	}
	config.AddHostKey(host)
	for {
		raw, err := listener.Accept()
		if err != nil {
			return
		}
		go func() {
			conn, channels, requests, err := ssh.NewServerConn(raw, config)
			if err != nil {
				_ = raw.Close()
				return
			}
			defer conn.Close()
			go ssh.DiscardRequests(requests)
			for request := range channels {
				channel, sessionRequests, err := request.Accept()
				if err != nil {
					return
				}
				go func() {
					for r := range sessionRequests {
						ok := r.Type == "subsystem" && len(r.Payload) > 4 && string(r.Payload[4:]) == "sftp"
						_ = r.Reply(ok, nil)
						if ok {
							_ = sftp.NewRequestServer(channel, m.files).Serve()
							_ = channel.Close()
						}
					}
				}()
			}
		}()
	}
}

// local is an SFTP client straight onto the keeper's files, for laying them
// out and reading them back.
func (m *memKeeper) local(t *testing.T) *sftp.Client {
	t.Helper()
	server, client := net.Pipe()
	go func() { _ = sftp.NewRequestServer(server, m.files).Serve() }()
	c, err := sftp.NewClientPipe(client, client)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.Close() })
	return c
}

func (m *memKeeper) write(t *testing.T, name, text string) {
	t.Helper()
	f, err := m.local(t).Create(name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte(text)); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
}

func (m *memKeeper) read(t *testing.T, name string) (string, bool) {
	t.Helper()
	f, err := m.local(t).Open(name)
	if err != nil {
		return "", false
	}
	defer f.Close()
	raw, _ := io.ReadAll(f)
	return string(raw), true
}

// handOverFixture is a sender with a partner job to fixtureKeeper whose
// connections reach an in-memory keeper; one that answers with another host
// key than the one pinned when anotherHost.
func handOverFixture(t *testing.T, anotherHost bool) (*Store, *memKeeper) {
	t.Helper()
	s, source := jobUpdateFixture(t)
	signer, private := clientKey(t)
	m := &memKeeper{files: sftp.InMemHandler(), host: testHostSigner(t), client: signer.PublicKey()}
	if _, err := s.Create(t.Context(), &Job{
		Name: "nightly on keeper", Sources: source.Sources, Schedule: source.Schedule, Retention: 3, Enabled: true,
		TargetKind: TargetSFTP, Encrypt: true,
		Target: TargetConfig{Host: "100.101.1.2", Port: 22, Username: "jdpeer-7a0d3c1e", Path: "/backups",
			HostKey: string(ssh.MarshalAuthorizedKey(m.host.PublicKey()))},
		Peer: fixtureKeeper, SourceJobID: source.ID, PeerName: "keeper",
	}, &TargetSecrets{PrivateKey: private}); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	served := m.host
	if anotherHost {
		served = testHostSigner(t)
	}
	go m.serve(listener, served)
	old := sftpDial
	sftpDial = func(ctx context.Context, address string) (net.Conn, error) {
		if address != "100.101.1.2:22" {
			return nil, errors.New("dialled " + address + ", not the partner job's tailnet address")
		}
		var d net.Dialer
		return d.DialContext(ctx, "tcp", listener.Addr().String())
	}
	t.Cleanup(func() { sftpDial = old })
	return s, m
}

func TestTheKeyIsHandedOverOnlyToTheRecipientTheKeeperNames(t *testing.T) {
	ctx := t.Context()
	s, m := handOverFixture(t, false)
	sealed := 0
	seal := func(recipient string) ([]byte, error) {
		sealed++
		if recipient != handOverAge {
			t.Fatalf("sealed to %q", recipient)
		}
		return []byte("SEALED FILE"), nil
	}

	// No partner job writes to this one.
	if _, err := s.HandOverKey(ctx, "9c0d3c1e-0000-4000-8000-000000000009", seal); !errors.Is(err, ErrNotFound) {
		t.Fatalf("no partner = %v", err)
	}
	// The keeper has not named a recipient.
	if _, err := s.HandOverKey(ctx, fixtureKeeper, seal); !errors.Is(err, ErrNoRecipient) {
		t.Fatalf("no recipient = %v", err)
	}
	// What is not one age recipient on one line is never sealed to.
	for _, text := range []string{
		"hello\n",
		handOverAge + "\n" + handOverAge + "\n",
		handOverAge + "\r\n",
		"AGE-SECRET-KEY-1QQQQ\n",
		"age1" + string(make([]byte, 2000)),
	} {
		m.write(t, "/archive-recipient", text)
		if _, err := s.HandOverKey(ctx, fixtureKeeper, seal); !errors.Is(err, ErrBadRecipient) {
			t.Fatalf("%q = %v", text, err)
		}
	}
	m.write(t, "/archive-recipient", handOverAge+"\n")
	// The keeper made no /transfer.
	if _, err := s.HandOverKey(ctx, fixtureKeeper, seal); err == nil {
		t.Fatal("written with no /transfer folder")
	}
	if err := m.local(t).Mkdir("/transfer"); err != nil {
		t.Fatal(err)
	}
	m.write(t, "/transfer/archive-key.age", "an earlier move's")
	sealed = 0
	got, err := s.HandOverKey(ctx, fixtureKeeper, seal)
	if err != nil || got != handOverAge || sealed != 1 {
		t.Fatalf("hand-over = %q %v (sealed %d)", got, err, sealed)
	}
	if text, ok := m.read(t, "/transfer/archive-key.age"); !ok || text != "SEALED FILE" {
		t.Fatalf("on the keeper = %q %v", text, ok)
	}
	if _, ok := m.read(t, "/transfer/archive-key.age.partial"); ok {
		t.Fatal("the partial file was left")
	}

	// A refusal from seal leaves the keeper's file as it was.
	refused := errors.New("not this one")
	if _, err := s.HandOverKey(ctx, fixtureKeeper, func(string) ([]byte, error) { return nil, refused }); !errors.Is(err, refused) {
		t.Fatalf("refused = %v", err)
	}
	if text, _ := m.read(t, "/transfer/archive-key.age"); text != "SEALED FILE" {
		t.Fatalf("after a refusal = %q", text)
	}
}

func TestTheKeyIsNeverHandedToAServerWithAnotherHostKey(t *testing.T) {
	ctx := t.Context()
	s, m := handOverFixture(t, true)
	m.write(t, "/archive-recipient", handOverAge+"\n")
	if err := m.local(t).Mkdir("/transfer"); err != nil {
		t.Fatal(err)
	}
	// The keeper answers with a host key other than the one pinned at pairing.
	called := false
	_, err := s.HandOverKey(ctx, fixtureKeeper, func(string) ([]byte, error) { called = true; return []byte("x"), nil })
	if !errors.Is(err, ErrHostKeyChanged) || called {
		t.Fatalf("another host key = %v (sealed %v)", err, called)
	}
	if _, ok := m.read(t, "/transfer/archive-key.age"); ok {
		t.Fatal("a file was written")
	}
}
