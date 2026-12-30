package vms

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/base64"
	"encoding/pem"
	"errors"
	"io"
	"net"
	"net/netip"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
	"golang.org/x/crypto/ssh"
)

// LoginKey belongs to a single console handshake. It is never a credential
// reference, a file path, a command argument or part of the saved inventory.
type LoginKey struct {
	PrivateKey  string `json:"privateKey"`
	Passphrase  string `json:"passphrase"`
	Fingerprint string `json:"fingerprint"`
}

func (LoginKey) String() string   { return "[SSH login key]" }
func (LoginKey) GoString() string { return "[SSH login key]" }

const (
	badVMKey         = explanation("Check the private key and its passphrase. Use a single supported OpenSSH or PEM key.")
	badVMFingerprint = explanation("Provide the guest's SHA256 host key fingerprint from a trusted channel.")
	wrongVMHost      = explanation("The SSH host key does not match. Verify the guest fingerprint through a trusted channel.")
	vmSSHLoginFailed = explanation("SSH could not authenticate with this key. Check the user and the guest's authorized keys.")
)

func (k LoginKey) validate() error {
	fp, ok := strings.CutPrefix(k.Fingerprint, "SHA256:")
	if !ok || len(fp) != 43 {
		return badVMFingerprint
	}
	if digest, err := base64.RawStdEncoding.Strict().DecodeString(fp); err != nil || len(digest) != 32 {
		return badVMFingerprint
	}
	if len(k.PrivateKey) > 8192 || len(k.Passphrase) > 1024 {
		return badVMKey
	}
	text := strings.TrimSpace(k.PrivateKey)
	if !strings.HasPrefix(text, "-----BEGIN ") || strings.Count(text, "-----BEGIN ") != 1 {
		return badVMKey
	}
	encoded := []byte(text)
	defer clear(encoded)
	block, rest := pem.Decode(encoded)
	if block == nil {
		return badVMKey
	}
	defer clear(block.Bytes)
	if len(rest) != 0 || len(block.Headers) != 0 {
		return badVMKey
	}
	switch block.Type {
	case "OPENSSH PRIVATE KEY":
		if !boundedOpenSSHKey(block.Bytes, k.Passphrase != "") {
			return badVMKey
		}
	case "RSA PRIVATE KEY", "EC PRIVATE KEY", "PRIVATE KEY":
		if k.Passphrase != "" {
			return badVMKey
		}
	default:
		return badVMKey
	}
	return nil
}

// Check the public framing defined in OpenSSH PROTOCOL.key before invoking
// the library's non-cancellable password derivation. Round counts are chosen
// by the key file. A web request must not monopolize a CPU or console slot.
func boundedOpenSSHKey(data []byte, passphrase bool) bool {
	data, ok := bytes.CutPrefix(data, []byte("openssh-key-v1\x00"))
	var envelope struct {
		Cipher, KDF     string
		Options         []byte
		Count           uint32
		Public, Private []byte
	}
	if !ok || ssh.Unmarshal(data, &envelope) != nil || envelope.Count != 1 || len(envelope.Public) == 0 || len(envelope.Private) == 0 {
		return false
	}
	if !passphrase {
		return envelope.Cipher == "none" && envelope.KDF == "none" && len(envelope.Options) == 0
	}
	var opts struct {
		Salt   []byte
		Rounds uint32
	}
	return (envelope.Cipher == "aes256-ctr" || envelope.Cipher == "aes256-cbc") &&
		envelope.KDF == "bcrypt" && ssh.Unmarshal(envelope.Options, &opts) == nil &&
		len(opts.Salt) > 0 && len(opts.Salt) <= 64 && opts.Rounds > 0 && opts.Rounds <= 128
}

func (k LoginKey) signer() (ssh.Signer, error) {
	encoded, password := []byte(strings.TrimSpace(k.PrivateKey)), []byte(k.Passphrase)
	defer clear(encoded)
	defer clear(password)
	var key any
	var err error
	if len(password) == 0 {
		key, err = ssh.ParseRawPrivateKey(encoded)
	} else {
		key, err = ssh.ParseRawPrivateKeyWithPassphrase(encoded, password)
	}
	if err != nil {
		return nil, badVMKey
	}
	signer, err := ssh.NewSignerFromKey(key)
	if err != nil {
		return nil, badVMKey
	}
	switch signer.PublicKey().Type() {
	case ssh.KeyAlgoED25519, ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521:
		return signer, nil
	case ssh.KeyAlgoRSA:
		rsaKey, ok := key.(*rsa.PrivateKey)
		alg, canSelect := signer.(ssh.AlgorithmSigner)
		if ok && canSelect && rsaKey.N.BitLen() >= 2048 && rsaKey.N.BitLen() <= 4096 {
			restricted, err := ssh.NewSignerWithAlgorithms(alg, []string{ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256})
			if err == nil {
				return restricted, nil
			}
		}
	}
	return nil, badVMKey
}

func vmSSHClient(ctx context.Context, raw net.Conn, destination, user string, key LoginKey) (*ssh.Client, error) {
	// The host callback is kept for rekeys. Capture only the fingerprint.
	fingerprint := key.Fingerprint
	used := false
	algorithms := ssh.SupportedAlgorithms()
	config := &ssh.ClientConfig{
		User:   user,
		Config: ssh.Config{Ciphers: algorithms.Ciphers, KeyExchanges: algorithms.KeyExchanges, MACs: algorithms.MACs},
		HostKeyAlgorithms: []string{
			ssh.KeyAlgoED25519, ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521,
			ssh.KeyAlgoRSASHA512, ssh.KeyAlgoRSASHA256,
		},
		HostKeyCallback: func(_ string, _ net.Addr, host ssh.PublicKey) error {
			if ssh.FingerprintSHA256(host) != fingerprint {
				return wrongVMHost
			}
			return nil
		},
		// This callback runs only after host verification. Never try another
		// credential, even if a server asks for another authentication step.
		Auth: []ssh.AuthMethod{ssh.PublicKeysCallback(func() ([]ssh.Signer, error) {
			if used || ctx.Err() != nil {
				return nil, vmSSHLoginFailed
			}
			used = true
			signer, err := key.signer()
			key = LoginKey{}
			if err != nil {
				return nil, badVMKey
			}
			return []ssh.Signer{signer}, nil
		})},
	}
	conn, channels, requests, err := ssh.NewClientConn(raw, destination, config)
	switch {
	case ctx.Err() != nil:
		return nil, errTimeout
	case errors.Is(err, wrongVMHost):
		return nil, wrongVMHost
	case errors.Is(err, badVMKey):
		return nil, badVMKey
	case err != nil || !used: // Reject a server accepting the initial "none" probe.
		return nil, vmSSHLoginFailed
	}
	return ssh.NewClient(conn, channels, requests), nil
}

type keyConsole struct {
	raw          net.Conn
	session      *ssh.Session
	input        io.Writer
	output       *io.PipeReader
	stop         func() bool
	done         chan struct{}
	writeTimeout time.Duration
}

func openKeyConsole(ctx context.Context, address, user string, key LoginKey, rows, cols uint16) (Console, error) {
	dialer := net.Dialer{Timeout: 10 * time.Second}
	return dialKeyConsole(ctx, dialer.DialContext, address, user, key, rows, cols)
}

func dialKeyConsole(ctx context.Context, dial func(context.Context, string, string) (net.Conn, error), address, user string, key LoginKey, rows, cols uint16) (Console, error) {
	// The service has already checked membership in the selected guest's
	// fresh addresses. Preserve the canonical IP all the way to the socket.
	ip, err := netip.ParseAddr(address)
	if err != nil || ip.Zone() != "" || ip.Unmap().String() != address || (!ip.IsPrivate() && !publicnet.IsPublic(ip)) || !sshUser.MatchString(user) {
		return nil, errInvalid
	}
	if err := key.validate(); err != nil {
		return nil, err
	}
	if ctx.Err() != nil {
		return nil, errTimeout
	}
	destination := netip.AddrPortFrom(ip, 22).String()
	raw, err := dial(ctx, "tcp", destination)
	if err != nil {
		return nil, fail("Could not reach the guest's SSH service on port 22.")
	}
	// io.Pipe serializes concurrent writes from SSH stdout and stderr.
	// Backpressure stays bounded even when the browser stops reading.
	reader, writer := io.Pipe()
	c := &keyConsole{raw: raw, output: reader, done: make(chan struct{}), writeTimeout: 10 * time.Second}
	c.stop = context.AfterFunc(ctx, c.abort)
	attached := false
	defer func() {
		if !attached {
			c.stop()
			c.abort()
			_ = writer.Close()
		}
	}()
	if raw.SetDeadline(time.Now().Add(20*time.Second)) != nil {
		return nil, errTimeout
	}
	client, err := vmSSHClient(ctx, raw, destination, user, key)
	if err != nil {
		return nil, err
	}
	c.session, err = client.NewSession()
	if err != nil {
		return nil, fail("The SSH server refused a new session.")
	}
	c.input, err = c.session.StdinPipe()
	if err != nil {
		return nil, errUnavailable
	}
	c.session.Stdout, c.session.Stderr = writer, writer
	size := terminalSize(rows, cols)
	if c.session.RequestPty("xterm-256color", int(size.Rows), int(size.Cols), nil) != nil || c.session.Shell() != nil {
		return nil, fail("The SSH server refused an interactive shell.")
	}
	if ctx.Err() != nil || raw.SetDeadline(time.Time{}) != nil {
		return nil, errTimeout
	}
	attached = true
	go func() {
		defer close(c.done)
		_ = c.session.Wait()
		_ = writer.Close()
		_ = client.Close()
		c.stop()
	}()
	return c, nil
}

func (c *keyConsole) Read(p []byte) (int, error) { return c.output.Read(p) }

func (c *keyConsole) Write(p []byte) (int, error) {
	// A TCP deadline alone cannot interrupt a wait for SSH window credit.
	timer := time.AfterFunc(c.writeTimeout, c.abort)
	defer timer.Stop()
	n, err := c.input.Write(p)
	if err != nil {
		return n, io.ErrClosedPipe
	}
	return n, nil
}

func (c *keyConsole) Resize(rows, cols uint16) error {
	timer := time.AfterFunc(c.writeTimeout, c.abort)
	defer timer.Stop()
	size := terminalSize(rows, cols)
	if c.session.WindowChange(int(size.Rows), int(size.Cols)) != nil {
		return io.ErrClosedPipe
	}
	return nil
}

// Interrupt the transport first. Neither cancellation nor Close can wait
// on a graceful channel handshake with an unresponsive peer.
func (c *keyConsole) abort() {
	_ = c.raw.Close()
	_ = c.output.Close()
}

func (c *keyConsole) Close() {
	c.stop()
	c.abort()
	<-c.done
}
