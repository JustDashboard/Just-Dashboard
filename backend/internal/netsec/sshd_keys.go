package netsec

import (
	"bufio"
	"bytes"
	"crypto/ecdsa"
	"crypto/rsa"
	"errors"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"golang.org/x/crypto/ssh"
)

// Who holds a key is the question every lockout guard on this page turns on,
// and an operator deciding whether to turn passwords off needs to see *which*
// keys exist, not that "ubuntu has 2". So the files are read the way sshd
// reads them: AuthorizedKeysFile from `sshd -T`, its %h, %u and %U tokens, a
// relative path taken from the account's home, both of the default files.
//
// Only what identifies a key leaves this file: its type, its size, its SHA256
// fingerprint, its comment and its options. The key material itself is never
// returned, though it is public, because nothing on the page needs it.

// AuthorizedKey is one key line sshd would accept.
type AuthorizedKey struct {
	Type        string   `json:"type"`
	Bits        int      `json:"bits,omitempty"`
	Fingerprint string   `json:"fingerprint"`
	Comment     string   `json:"comment,omitempty"`
	Options     []string `json:"options,omitempty"`
	File        string   `json:"file"`
	Line        int      `json:"line"`
}

// KeyedAccount is an account with at least one authorized key.
type KeyedAccount struct {
	User string `json:"user"`
	Keys int    `json:"keys"`
	// NoShell marks an account whose shell refuses a login (nologin, false):
	// its key opens forwards or a forced command, never a shell, so it is
	// not a way back in when passwords are turned off.
	NoShell bool `json:"noShell,omitempty"`
	// Confined marks an account whose every key runs a forced command or is
	// a certificate authority: neither opens a shell with the key alone, so
	// neither is a way back in when passwords are turned off.
	Confined bool            `json:"confined,omitempty"`
	Entries  []AuthorizedKey `json:"entries,omitempty"`
	// Groups are the account's groups, for AllowGroups and DenyGroups.
	Groups []string `json:"groups,omitempty"`
}

// SSHKeySources says where the keys were looked for, so "nobody holds a key"
// can be told apart from "keys are not kept in files here".
type SSHKeySources struct {
	// Files are AuthorizedKeysFile's patterns as sshd reports them.
	Files []string `json:"files"`
	// Command is AuthorizedKeysCommand when one is set: sshd then asks a
	// program (LDAP, a cloud's metadata service, a CA) for keys, and who
	// holds one cannot be known from the files at all.
	Command string `json:"command,omitempty"`
	// Partial says the command may hand out keys no file shows, so the list
	// of accounts holding one may be short. Arch's userdbctl command answers
	// only for systemd-homed accounts and leaves this false.
	Partial bool `json:"partial,omitempty"`
	// Unreadable counts homes whose key files exist but could not be read,
	// which leaves the list short rather than wrong.
	Unreadable int `json:"unreadable,omitempty"`
}

// commandIsPartial reports whether an AuthorizedKeysCommand can answer for
// accounts the files do not. systemd's userdbctl, which Arch configures by
// default, serves only systemd-homed accounts: on a server it adds nobody, and
// treating it as "keys could be anywhere" turned off every lockout guard on
// a stock Arch install.
func commandIsPartial(cmd string) bool {
	fields := strings.Fields(cmd)
	if len(fields) == 0 {
		return false
	}
	return !(strings.HasSuffix(fields[0], "/userdbctl") || fields[0] == "userdbctl")
}

// HostKey is one of the server's own public keys: what a client is asked to
// trust the first time it connects.
type HostKey struct {
	Type        string `json:"type"`
	Bits        int    `json:"bits,omitempty"`
	Fingerprint string `json:"fingerprint"`
	File        string `json:"file"`
}

// Bounds for a read that walks every account's files: a key file is a few
// lines, and anything larger is not one sshd would be pleased to read either.
const (
	maxKeyFileBytes   = 1 << 20
	maxKeysPerAccount = 500
	maxKeyedAccounts  = 1000
)

// defaultAuthorizedKeysFiles is sshd's own default, used when `sshd -T` could
// not run and the files do not say.
var defaultAuthorizedKeysFiles = []string{".ssh/authorized_keys", ".ssh/authorized_keys2"}

// passwdEntry is the part of an /etc/passwd line the key read needs.
type passwdEntry struct {
	User, UID, GID, Home, Shell string
}

func parsePasswd(r io.Reader) []passwdEntry {
	out := []passwdEntry{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 8192), 1<<20)
	for sc.Scan() {
		line := sc.Text()
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		fields := strings.Split(line, ":")
		if len(fields) < 7 || fields[0] == "" {
			continue
		}
		out = append(out, passwdEntry{User: fields[0], UID: fields[2], GID: fields[3], Home: fields[5], Shell: fields[6]})
	}
	return out
}

// loginShell reports whether a shell lets an account log in interactively.
func loginShell(shell string) bool {
	switch path.Base(strings.TrimSpace(shell)) {
	case "nologin", "false", "sync", "halt", "shutdown":
		return false
	}
	return true
}

// expandKeyFile turns one AuthorizedKeysFile pattern into the path sshd opens
// for an account: %% is a percent sign, %h the home, %u the name, %U the uid,
// and a relative result is taken from the home. An unknown token makes sshd
// refuse the pattern, and so it is refused here.
func expandKeyFile(pattern string, acct passwdEntry) (string, bool) {
	var b strings.Builder
	for i := 0; i < len(pattern); i++ {
		c := pattern[i]
		if c != '%' {
			b.WriteByte(c)
			continue
		}
		if i+1 >= len(pattern) {
			return "", false
		}
		i++
		switch pattern[i] {
		case '%':
			b.WriteByte('%')
		case 'h':
			b.WriteString(acct.Home)
		case 'u':
			b.WriteString(acct.User)
		case 'U':
			b.WriteString(acct.UID)
		default:
			return "", false
		}
	}
	p := b.String()
	if p == "" {
		return "", false
	}
	if !filepath.IsAbs(p) {
		if acct.Home == "" {
			return "", false
		}
		p = filepath.Join(acct.Home, p)
	}
	return filepath.Clean(p), true
}

// readAuthorizedKeys reads one file's keys. A missing file is no keys; a file
// that exists and cannot be read is reported, so the caller can say the list
// is short.
//
// The file sits in a directory its account controls, so it is opened the way
// sshd opens it: without blocking, and read only when it is a regular file. A
// FIFO there made a plain open wait forever for a writer, and with it every
// page and every save that asks who holds a key. sshd refuses anything but a
// regular file, so whatever else is there holds no key sshd would accept.
func readAuthorizedKeys(opened, shown string) ([]AuthorizedKey, error) {
	b, err := readKeyFile(opened, maxKeyFileBytes)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) || errors.Is(err, errNotRegular) {
			return nil, nil
		}
		return nil, err
	}
	return parseAuthorizedKeys(bytes.NewReader(b), shown), nil
}

// readKeyFile reads a file an account controls the way sshd's auth_openfile
// does: without blocking, and only if it is a regular file. Any account can
// make ~/.ssh/authorized_keys a FIFO, a link to /proc/kmsg, which calls itself
// regular and blocks on read, or a link to a device such as /dev/watchdog,
// which the dashboard as root could open where sshd, opening it as the
// account, cannot. Read plainly, the first two hang every read of this page
// and every SSH apply's plan, and the last arms the watchdog. Such a file
// holds no key and is never opened; a read that would wait is a file that
// cannot be read (`readRegularWithoutWaiting`). Links are followed, as sshd
// follows them.
func readKeyFile(p string, limit int64) ([]byte, error) {
	return readRegularWithoutWaiting(p, 0, limit)
}

// parseAuthorizedKeys reads the lines sshd would accept, in one pass. A line
// x/crypto cannot parse is one sshd would refuse too, so it is not a key.
func parseAuthorizedKeys(r io.Reader, file string) []AuthorizedKey {
	out := []AuthorizedKey{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 8192), 1<<20)
	n := 0
	for sc.Scan() {
		n++
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, comment, options, _, err := ssh.ParseAuthorizedKey([]byte(line))
		if err != nil {
			continue
		}
		out = append(out, describeKey(key, comment, options, file, n))
		if len(out) >= maxKeysPerAccount {
			break
		}
	}
	return out
}

func describeKey(key ssh.PublicKey, comment string, options []string, file string, line int) AuthorizedKey {
	k := AuthorizedKey{
		Type:        key.Type(),
		Bits:        keyBits(key),
		Fingerprint: ssh.FingerprintSHA256(key),
		Comment:     clipText(comment, 120),
		File:        file,
		Line:        line,
	}
	for _, o := range options {
		k.Options = append(k.Options, clipText(o, 160))
	}
	return k
}

// confined reports whether a key line cannot open a shell by itself: command=
// runs that command whatever the login asks for, and a cert-authority line is
// a CA, which only a certificate it signed gets past.
func (k AuthorizedKey) confined() bool {
	for _, o := range k.Options {
		o = strings.ToLower(strings.TrimSpace(o))
		if o == "cert-authority" || strings.HasPrefix(o, "command=") {
			return true
		}
	}
	return false
}

// keyBits is the size ssh-keygen -l prints. A certificate is the size of the
// key it certifies.
func keyBits(key ssh.PublicKey) int {
	if cert, ok := key.(*ssh.Certificate); ok {
		return keyBits(cert.Key)
	}
	switch key.Type() {
	case ssh.KeyAlgoED25519, ssh.KeyAlgoSKED25519:
		return 256
	case ssh.KeyAlgoSKECDSA256:
		return 256
	}
	if c, ok := key.(ssh.CryptoPublicKey); ok {
		switch pk := c.CryptoPublicKey().(type) {
		case *rsa.PublicKey:
			return pk.N.BitLen()
		case *ecdsa.PublicKey:
			return pk.Curve.Params().BitSize
		}
	}
	// DSA, which x/crypto still parses: its size is p's. Not worth an import
	// of a deprecated package to print; the type already says what it is.
	return 0
}

func clipText(s string, n int) string {
	s = strings.TrimSpace(s)
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// keyedAccountsFrom reads every account's key files. open maps a host path to
// one this process can open; passwd is the host's /etc/passwd.
func keyedAccountsFrom(passwd io.Reader, patterns []string, open func(string) string) ([]KeyedAccount, int) {
	if len(patterns) == 0 {
		patterns = defaultAuthorizedKeysFiles
	}
	out := []KeyedAccount{}
	unreadable := 0
	for _, acct := range parsePasswd(passwd) {
		seen := map[string]bool{}
		var keys []AuthorizedKey
		failed := false
		for _, pattern := range patterns {
			if strings.EqualFold(pattern, "none") {
				continue
			}
			p, ok := expandKeyFile(pattern, acct)
			if !ok || seen[p] {
				continue
			}
			seen[p] = true
			found, err := readAuthorizedKeys(open(p), p)
			if err != nil {
				failed = true
				continue
			}
			keys = append(keys, found...)
			if len(keys) >= maxKeysPerAccount {
				keys = keys[:maxKeysPerAccount]
				break
			}
		}
		if failed {
			unreadable++
		}
		if len(keys) == 0 {
			continue
		}
		confined := true
		for _, k := range keys {
			if !k.confined() {
				confined = false
				break
			}
		}
		out = append(out, KeyedAccount{User: acct.User, Keys: len(keys), NoShell: !loginShell(acct.Shell), Confined: confined, Entries: keys})
		if len(out) >= maxKeyedAccounts {
			break
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].User < out[j].User })
	return out, unreadable
}

// readHostKeys reads the public halves of the keys sshd says it loads, or the
// usual files when it does not say. A private key is never opened.
func readHostKeys(paths []string, open func(string) string) []HostKey {
	if len(paths) == 0 {
		for _, t := range []string{"rsa", "ecdsa", "ed25519"} {
			paths = append(paths, filepath.Join(sshConfigDir, "ssh_host_"+t+"_key"))
		}
	}
	out := []HostKey{}
	seen := map[string]bool{}
	for _, p := range paths {
		if !filepath.IsAbs(p) || seen[p] {
			continue
		}
		seen[p] = true
		pub := p + ".pub"
		raw, err := readKeyFile(open(pub), 64<<10+1)
		if err != nil || len(raw) > 64<<10 {
			continue
		}
		key, _, _, _, err := ssh.ParseAuthorizedKey(raw)
		if err != nil {
			continue
		}
		out = append(out, HostKey{Type: key.Type(), Bits: keyBits(key), Fingerprint: ssh.FingerprintSHA256(key), File: pub})
	}
	return out
}

// groupMembers reads /etc/group into name → members, for AllowGroups and
// DenyGroups. Primary groups are added from passwd by the caller.
func groupMembers(r io.Reader) (map[string][]string, map[string]string) {
	members := map[string][]string{}
	byGID := map[string]string{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 8192), 1<<20)
	for sc.Scan() {
		fields := strings.Split(sc.Text(), ":")
		if len(fields) < 4 || fields[0] == "" {
			continue
		}
		byGID[fields[2]] = fields[0]
		for _, m := range strings.Split(fields[3], ",") {
			if m = strings.TrimSpace(m); m != "" {
				members[fields[0]] = append(members[fields[0]], m)
			}
		}
	}
	return members, byGID
}
