package vms

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// Each fixture accepts one loopback connection. All host and user keys are
// freshly generated in memory and no test dials a real guest.
type vmSSHFixture struct {
	address  string
	login    LoginKey
	auth     atomic.Int32
	channel  chan ssh.Channel
	requests chan *ssh.Request
	done     chan struct{}
}

func vmTestSSHKey(t *testing.T) (ed25519.PrivateKey, ssh.Signer) {
	t.Helper()
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return key, signer
}

func vmTestOpenSSH(t *testing.T, key ed25519.PrivateKey, pass string) string {
	t.Helper()
	var block *pem.Block
	var err error
	if pass == "" {
		block, err = ssh.MarshalPrivateKey(key, "")
	} else {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(key, "", []byte(pass))
	}
	if err != nil {
		t.Fatal(err)
	}
	return string(pem.EncodeToMemory(block))
}

func newVMSSHFixture(t *testing.T, anonymous bool) *vmSSHFixture {
	t.Helper()
	_, host := vmTestSSHKey(t)
	private, user := vmTestSSHKey(t)
	f := &vmSSHFixture{
		login:   LoginKey{PrivateKey: vmTestOpenSSH(t, private, ""), Fingerprint: ssh.FingerprintSHA256(host.PublicKey())},
		channel: make(chan ssh.Channel, 1), requests: make(chan *ssh.Request, 8), done: make(chan struct{}),
	}
	config := &ssh.ServerConfig{
		NoClientAuth:    anonymous,
		AuthLogCallback: func(ssh.ConnMetadata, string, error) { f.auth.Add(1) },
		PublicKeyCallback: func(meta ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
			if meta.User() != "guest" || !bytes.Equal(key.Marshal(), user.PublicKey().Marshal()) {
				return nil, errors.New("private server diagnostic")
			}
			return nil, nil
		},
	}
	config.AddHostKey(host)
	ln, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f.address = ln.Addr().String()
	t.Cleanup(func() {
		_ = ln.Close()
		select {
		case <-f.done:
		case <-time.After(3 * time.Second):
			t.Error("SSH fixture connection survived cleanup")
		}
	})
	go func() {
		defer close(f.done)
		raw, err := ln.Accept()
		if err != nil {
			return
		}
		defer raw.Close()
		_ = raw.SetDeadline(time.Now().Add(20 * time.Second))
		conn, channels, global, err := ssh.NewServerConn(raw, config)
		if err != nil {
			return
		}
		defer conn.Close()
		go ssh.DiscardRequests(global)
		for ch := range channels {
			if ch.ChannelType() != "session" {
				t.Error("unexpected SSH channel")
				return
			}
			stream, requests, err := ch.Accept()
			if err != nil {
				return
			}
			f.channel <- stream
			for req := range requests {
				f.requests <- req
				_ = req.Reply(req.Type == "pty-req" || req.Type == "shell", nil)
			}
		}
	}()
	return f
}

func (f *vmSSHFixture) dial(ctx context.Context, network, address string) (net.Conn, error) {
	if network != "tcp" || address != "[fd00::1]:22" {
		return nil, errInvalid
	}
	return (&net.Dialer{}).DialContext(ctx, "tcp", f.address)
}

func (f *vmSSHFixture) connect(t *testing.T, ctx context.Context) (*keyConsole, ssh.Channel) {
	t.Helper()
	session, err := dialKeyConsole(ctx, f.dial, "fd00::1", "guest", f.login, 30, 90)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(session.Close)
	return session.(*keyConsole), <-f.channel
}

func (f *vmSSHFixture) request(t *testing.T, name string) []byte {
	t.Helper()
	select {
	case req := <-f.requests:
		if req.Type != name {
			t.Fatalf("got %s instead of %s", req.Type, name)
		}
		return req.Payload
	case <-time.After(3 * time.Second):
		t.Fatalf("missing %s request", name)
		return nil
	}
}

func TestVMKeyConsoleInteractiveShell(t *testing.T) {
	f := newVMSSHFixture(t, false)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	c, guest := f.connect(t, ctx)
	var pty struct {
		Term                      string
		Cols, Rows, Width, Height uint32
		Modes                     string
	}
	if ssh.Unmarshal(f.request(t, "pty-req"), &pty) != nil || pty.Term != "xterm-256color" || pty.Rows != 30 || pty.Cols != 90 {
		t.Fatalf("unexpected PTY request: %+v", pty)
	}
	if len(f.request(t, "shell")) != 0 {
		t.Fatal("expected a plain login shell")
	}
	if err := c.Resize(0, 65535); err != nil {
		t.Fatal(err)
	}
	var size struct{ Cols, Rows, Width, Height uint32 }
	if ssh.Unmarshal(f.request(t, "window-change"), &size) != nil || size.Rows != 1 || size.Cols != 1000 {
		t.Fatalf("incorrect resize request: %+v", size)
	}
	raw := []byte("hello\r\n\x00\x1b")
	if n, err := c.Write(raw); err != nil || n != len(raw) {
		t.Fatal("write failed")
	}
	got := make([]byte, len(raw))
	if _, err := io.ReadFull(guest, got); err != nil || !bytes.Equal(raw, got) {
		t.Fatal("altered terminal input")
	}
	_, _ = guest.Write([]byte("out"))
	_, _ = guest.Stderr().Write([]byte("err"))
	got = make([]byte, 6)
	if _, err := io.ReadFull(c, got); err != nil || (string(got) != "outerr" && string(got) != "errout") {
		t.Fatal("failed to serialize both SSH output streams")
	}
	_ = guest.Close()
	if _, err := c.Read(got); err != io.EOF {
		t.Fatalf("unexpected end of session: %v", err)
	}
}

func TestVMKeyConsoleRejectsWrongHostBeforeAuthentication(t *testing.T) {
	f := newVMSSHFixture(t, false)
	_, other := vmTestSSHKey(t)
	f.login.Fingerprint = ssh.FingerprintSHA256(other.PublicKey())
	c, err := dialKeyConsole(t.Context(), f.dial, "fd00::1", "guest", f.login, 24, 80)
	if err != wrongVMHost || c != nil {
		t.Fatalf("unexpected fingerprint result: %v", err)
	}
	select {
	case <-f.done:
	case <-time.After(3 * time.Second):
		t.Fatal("failed handshake leaked a connection")
	}
	if f.auth.Load() != 0 {
		t.Fatal("authentication reached an unverified host")
	}
}

func TestVMKeyConsoleRequiresTheProvidedKey(t *testing.T) {
	for _, anonymous := range []bool{false, true} {
		f := newVMSSHFixture(t, anonymous)
		untrusted, _ := vmTestSSHKey(t)
		f.login.PrivateKey = vmTestOpenSSH(t, untrusted, "")
		c, err := dialKeyConsole(t.Context(), f.dial, "fd00::1", "guest", f.login, 24, 80)
		if c != nil || err != vmSSHLoginFailed {
			t.Fatalf("server granted unauthenticated access or exposed an internal error: %v", err)
		}
	}
}

func TestVMKeyConsoleEncryptedAndPEMKeys(t *testing.T) {
	key, _ := vmTestSSHKey(t)
	k := LoginKey{PrivateKey: vmTestOpenSSH(t, key, "test passphrase"), Passphrase: "test passphrase", Fingerprint: "SHA256:" + strings.Repeat("A", 43)}
	if text := fmt.Sprintf("%+v %#v", k, k); strings.Contains(text, "PRIVATE KEY") || strings.Contains(text, k.Passphrase) {
		t.Fatal("formatting a login key leaked credentials")
	}
	if k.validate() != nil {
		t.Fatal("rejected an encrypted OpenSSH key")
	}
	if _, err := k.signer(); err != nil {
		t.Fatal(err)
	}
	k.Passphrase = "wrong passphrase"
	if _, err := k.signer(); err != badVMKey {
		t.Fatalf("unexpected passphrase error: %v", err)
	}
	k.Passphrase = ""
	if k.validate() != badVMKey {
		t.Fatal("accepted a missing passphrase")
	}
	der, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	k.PrivateKey = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: der}))
	if _, err := k.signer(); k.validate() != nil || err != nil {
		t.Fatal("rejected PKCS#8 key")
	}
	rsaKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	k.PrivateKey = string(pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: x509.MarshalPKCS1PrivateKey(rsaKey)}))
	signer, err := k.signer()
	if k.validate() != nil || err != nil || !slices.Equal(signer.(ssh.MultiAlgorithmSigner).Algorithms(), []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256}) {
		t.Fatal("expected RSA-SHA2 signatures only")
	}
}

func TestVMKeyConsoleRejectsInvalidInputBeforeDial(t *testing.T) {
	private, host := vmTestSSHKey(t)
	key := LoginKey{PrivateKey: vmTestOpenSSH(t, private, ""), Fingerprint: ssh.FingerprintSHA256(host.PublicKey())}
	check := func(address, user string, k LoginKey) {
		t.Helper()
		dial := func(context.Context, string, string) (net.Conn, error) {
			t.Fatal("invalid input reached network")
			return nil, errInvalid
		}
		if c, err := dialKeyConsole(t.Context(), dial, address, user, k, 24, 80); c != nil || err == nil || err != publicError(err) {
			t.Fatal("expected safe rejection before dial")
		}
	}
	for _, addr := range []string{"example.org", "127.0.0.1", "::1", "fd00::1%eth0", "::ffff:10.0.0.1", "10.0.0.1:2222", "/dev/tty", "169.254.169.254"} {
		check(addr, "guest", key)
	}
	for _, user := range []string{"guest@host", "-F", "bad\nname", "/root", ""} {
		check("10.0.0.1", user, key)
	}
	for _, fp := range []string{"", "MD5:abcd", "SHA256:abc", key.Fingerprint + "=", "SHA256:" + strings.Repeat("!", 43)} {
		k := key
		k.Fingerprint = fp
		check("10.0.0.1", "guest", k)
	}
	for _, value := range []string{"/root/.ssh/id_rsa", "/dev/stdin", "ssh-ed25519 AAAA", key.PrivateKey + key.PrivateKey, key.PrivateKey + "secret", strings.Repeat("x", 8193)} {
		k := key
		k.PrivateKey = value
		check("10.0.0.1", "guest", k)
	}
	key.Passphrase = strings.Repeat("x", 1025)
	check("10.0.0.1", "guest", key)
	// An oversized work factor must be refused without performing the KDF.
	opts := ssh.Marshal(struct {
		Salt   []byte
		Rounds uint32
	}{[]byte("random-salt"), 129})
	header := ssh.Marshal(struct {
		Cipher, KDF     string
		Options         []byte
		Count           uint32
		Public, Private []byte
	}{"aes256-ctr", "bcrypt", opts, 1, []byte("public"), []byte("secret")})
	key.Passphrase = "test"
	key.PrivateKey = string(pem.EncodeToMemory(&pem.Block{Type: "OPENSSH PRIVATE KEY", Bytes: append([]byte("openssh-key-v1\x00"), header...)}))
	check("10.0.0.1", "guest", key)
}

func TestVMKeyConsoleDialIsLiteralAndDoesNotExposeErrors(t *testing.T) {
	private, host := vmTestSSHKey(t)
	key := LoginKey{PrivateKey: vmTestOpenSSH(t, private, ""), Fingerprint: ssh.FingerprintSHA256(host.PublicKey())}
	called := false
	dial := func(_ context.Context, network, address string) (net.Conn, error) {
		called = true
		if network != "tcp" || address != "1.1.1.1:22" {
			t.Fatal("changed an inventory address or port")
		}
		return nil, errors.New("private diagnostic")
	}
	_, err := dialKeyConsole(t.Context(), dial, "1.1.1.1", "guest", key, 24, 80)
	if !called || err == nil || strings.Contains(err.Error(), "private diagnostic") {
		t.Fatal("unexpected public dial failure")
	}
}

func TestVMKeyConsoleServiceRechecksAddressesWithoutSSHBinary(t *testing.T) {
	ctx := t.Context()
	d := &consoleFixture{
		provider: Provider{ID: "fixture", Tool: "client"},
		machine:  Machine{ID: "guest", State: "running", Addresses: []string{"10.1.2.3"}},
	}
	s := newService(testRunner{availableFunc: func(_ context.Context, tool string) bool { return tool != "ssh" }}, d)
	defer s.Close()
	m, err := s.Detail(ctx, "fixture", "guest")
	if err != nil || len(m.SSH) != 0 || !slices.Equal(m.KeySSH, d.machine.Addresses) {
		t.Fatal("key login should be independent of the host SSH executable")
	}
	conn := Connection{TargetToken: m.TargetToken, Key: &LoginKey{}, Address: m.KeySSH[0], User: "guest"}
	d.machine.Addresses = []string{"10.1.2.4"}
	if _, err := s.Connect(ctx, "fixture", "guest", conn, 24, 80); err != errConflict {
		t.Fatal("a stale address reached key validation")
	}
	conn.Address = "10.1.2.4"
	if _, err := s.Connect(ctx, "fixture", "guest", conn, 24, 80); err != badVMFingerprint || len(s.consoles) != 0 {
		t.Fatal("invalid key login fell back to a native console or leaked a slot")
	}
}

func TestVMKeyConsoleCancelsHandshake(t *testing.T) {
	user, host := vmTestSSHKey(t)
	key := LoginKey{PrivateKey: vmTestOpenSSH(t, user, ""), Fingerprint: ssh.FingerprintSHA256(host.PublicKey())}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	a, b := net.Pipe()
	defer b.Close()
	started := make(chan struct{})
	result := make(chan error, 1)
	go func() {
		_, err := dialKeyConsole(ctx, func(context.Context, string, string) (net.Conn, error) { close(started); return a, nil }, "10.1.1.1", "guest", key, 1, 1)
		result <- err
	}()
	<-started
	cancel()
	select {
	case err := <-result:
		if err != errTimeout {
			t.Fatalf("unexpected handshake error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("handshake survived cancellation")
	}
}

func TestVMKeyConsoleStopsBlockedIO(t *testing.T) {
	for _, mode := range []string{"cancel", "close", "timeout"} {
		t.Run(mode, func(t *testing.T) {
			f := newVMSSHFixture(t, false)
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			c, guest := f.connect(t, ctx)
			// Leave SSH output unread. The copy to the browser pipe blocks.
			_, _ = guest.Write([]byte("blocked"))
			if mode == "timeout" {
				c.writeTimeout = 200 * time.Millisecond
			}
			result := make(chan error, 1)
			go func() {
				// More than a complete channel window with no receiver.
				_, err := c.Write(make([]byte, 4<<20))
				result <- err
			}()
			select {
			case <-result:
				t.Fatal("write finished before the guest consumed data")
			case <-time.After(25 * time.Millisecond):
			}
			switch mode {
			case "cancel":
				cancel()
			case "close":
				go c.Close()
			}
			select {
			case err := <-result:
				if err == nil {
					t.Fatal("unexpected success after interruption")
				}
			case <-time.After(3 * time.Second):
				t.Fatal("write survived interruption")
			}
			select {
			case <-c.done:
			case <-time.After(3 * time.Second):
				t.Fatal("unread output blocked shutdown")
			}
			c.Close()
		})
	}
}
