package linuxusers

import (
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/sys/unix"
)

// The rules a key from outside the Users page is held to (keyholders.go):
// Just Hub's ssh.keys, which is a shell on the server when it adds a key.

func pubLine(t *testing.T, key any, comment string) string {
	t.Helper()
	pub, err := ssh.NewPublicKey(key)
	if err != nil {
		t.Fatal(err)
	}
	line := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub)))
	if comment != "" {
		line += " " + comment
	}
	return line
}

func ecdsaLine(t *testing.T, c elliptic.Curve) string {
	t.Helper()
	k, err := ecdsa.GenerateKey(c, rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	return pubLine(t, &k.PublicKey, "")
}

func TestStrictKeysOfEveryTypeOnTheListAreAccepted(t *testing.T) {
	ed := ed25519Line(t, "ion@laptop")
	for _, line := range []string{
		ed,
		ed25519Line(t, ""),
		ed25519Line(t, "a comment with spaces and ünïcode"),
		ecdsaLine(t, elliptic.P256()),
		ecdsaLine(t, elliptic.P384()),
		ecdsaLine(t, elliptic.P521()),
		rsaLine(t, 3072),
	} {
		k, err := ParseStrictKey(line)
		if err != nil {
			t.Errorf("%.40s…: %v", line, err)
			continue
		}
		if k.Line != line || !ValidFingerprint(k.Fingerprint) {
			t.Errorf("%.40s…: line %q, fingerprint %q", line, k.Line, k.Fingerprint)
		}
	}
	k, _ := ParseStrictKey(ed)
	if k.Type != ssh.KeyAlgoED25519 || k.Comment != "ion@laptop" {
		t.Errorf("parsed as %+v", k)
	}
}

func TestStrictKeysRefuseWhatCouldWidenOrHideAKey(t *testing.T) {
	ed := ed25519Line(t, "ion@laptop")
	other := ed25519Line(t, "attacker")
	typ, rest, _ := strings.Cut(ed, " ")
	encoded, _, _ := strings.Cut(rest, " ")
	blob, _ := base64.StdEncoding.DecodeString(encoded)
	p384 := ecdsaLine(t, elliptic.P384())
	_, p384Blob, _ := strings.Cut(p384, " ")
	// An ECDSA P-256 key is 104 bytes, which base64 pads.
	p256 := ecdsaLine(t, elliptic.P256())
	if !strings.HasSuffix(p256, "=") {
		t.Fatalf("%s is not padded", p256)
	}

	// A certificate: a real one, signed by a CA, of a type off the list.
	caPub, caPriv, _ := ed25519.GenerateKey(rand.Reader)
	_ = caPub
	signer, _ := ssh.NewSignerFromKey(caPriv)
	userPub, _, _ := ed25519.GenerateKey(rand.Reader)
	sshUserPub, _ := ssh.NewPublicKey(userPub)
	cert := &ssh.Certificate{Key: sshUserPub, CertType: ssh.UserCert, ValidPrincipals: []string{"root"}, ValidBefore: ssh.CertTimeInfinity}
	if err := cert.SignCert(rand.Reader, signer); err != nil {
		t.Fatal(err)
	}
	certLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(cert)))
	// The same certificate's blob under a type on the list.
	_, certBlob, _ := strings.Cut(certLine, " ")

	cases := map[string]string{
		"options, a forced command":         `command="/bin/sh" ` + ed,
		"options, restrict":                 "restrict " + ed,
		"options, from":                     `from="10.0.0.1" ` + ed,
		"a weak RSA key":                    rsaLine(t, 2048),
		"a 1024-bit RSA key":                rsaLine(t, 1024),
		"a type that does not match":        "ecdsa-sha2-nistp256 " + p384Blob,
		"ed25519 written over an ECDSA key": "ssh-ed25519 " + p384Blob,
		"a certificate":                     certLine,
		"a certificate under a listed type": "ssh-ed25519 " + certBlob,
		"a security key type":               "sk-ssh-ed25519@openssh.com " + encoded,
		"DSA":                               "ssh-dss " + encoded,
		"a second line":                     ed + "\n" + other,
		"a trailing newline":                ed + "\n",
		"a carriage return":                 ed + "\r",
		"a NUL in the comment":              typ + " " + encoded + " ion\x00" + other,
		"a NUL after the key":               typ + " " + encoded + "\x00",
		"a tab between parts":               typ + "\t" + encoded,
		"a bidi control in the comment":     typ + " " + encoded + " ion‮",
		"a line separator":                  typ + " " + encoded + " ion x",
		"a leading space":                   " " + ed,
		"a trailing space":                  ed + " ",
		"two spaces":                        typ + "  " + encoded,
		"no key":                            typ,
		"not base64":                        typ + " not*base64",
		"unpadded base64":                   strings.TrimRight(p256, "="),
		"trailing bytes in the key":         typ + " " + base64.StdEncoding.EncodeToString(append(append([]byte{}, blob...), 0)),
		"a comment of 129 characters":       typ + " " + encoded + " " + strings.Repeat("c", 129),
		"a line over 1024 characters":       typ + " " + encoded + " " + strings.Repeat("c", 1024),
		"invalid UTF-8":                     typ + " " + encoded + " \xff",
		"empty":                             "",
		"a private key":                     "-----BEGIN OPENSSH PRIVATE KEY-----",
		"a comment line before the key":     "# mine\n" + ed,
	}
	for name, line := range cases {
		if k, err := ParseStrictKey(line); err == nil || !errors.Is(err, ErrUnusableKey) {
			t.Errorf("%s: accepted (%+v, %v)", name, k, err)
		}
	}
	if _, err := ParseStrictKey(typ + " " + encoded + " " + strings.Repeat("c", 128)); err != nil {
		t.Errorf("a comment of 128 characters: %v", err)
	}
}

func TestOnlyRootAndPeoplesAccountsHoldKeys(t *testing.T) {
	defer func(was int) { selfUID = was }(selfUID)
	selfUID = 1005
	for _, c := range []struct {
		u    User
		want bool
	}{
		{User{Username: "root", UID: 0, Shell: "/bin/bash"}, true},
		{User{Username: "ion", UID: 1000, Shell: "/bin/bash"}, true},
		{User{Username: "deploy", UID: 1001, Shell: "/usr/bin/zsh"}, true},
		{User{Username: "toor", UID: 0, Shell: "/bin/bash"}, false},
		{User{Username: "postgres", UID: 115, Shell: "/bin/bash"}, false},
		{User{Username: "svc", UID: 1002, Shell: "/usr/sbin/nologin"}, false},
		{User{Username: "svc2", UID: 1003, Shell: "/bin/false"}, false},
		{User{Username: "nobody", UID: 65534, Shell: "/bin/sh"}, false},
		{User{Username: "jdpeer-7a0d3c1e", UID: 1004, Shell: "/bin/bash"}, false},
		{User{Username: "dashboard", UID: 1005, Shell: "/bin/bash"}, false},
	} {
		if got := keyHolder(c.u); got != c.want {
			t.Errorf("%s (uid %d, %s): %v, want %v", c.u.Username, c.u.UID, c.u.Shell, got, c.want)
		}
	}
	// The shipped stack runs as root, which stays one the hub may name.
	selfUID = 0
	if !keyHolder(User{Username: "root", UID: 0, Shell: "/bin/bash"}) {
		t.Error("root was refused when the dashboard runs as root")
	}
}

// holderHost is a host with root (whose home is out of reach), one person's
// account whose home is this test's own, a system account and one with no
// login shell. sshd answers dump; nil sshd is a host with no SSH server.
func holderHost(t *testing.T, sshd *string, shadow string) (*Service, string) {
	t.Helper()
	if os.Getuid() < 1000 {
		t.Skip("the fixture's person account takes this test's own uid, which must be a person's (1000 or more)")
	}
	was := selfUID
	selfUID = 0
	t.Cleanup(func() { selfUID = was })
	home := t.TempDir()
	uid, gid := strconv.Itoa(os.Getuid()), strconv.Itoa(os.Getgid())
	s, fake, _ := fixtureHost(t, map[string]string{
		// root's home is a directory root owns with no .ssh in it: a peer
		// manages keys only in a home its account owns.
		"passwd": "root:x:0:0:root:/usr/share:/bin/bash\n" +
			"ion:x:" + uid + ":" + gid + "::" + home + ":/bin/bash\n" +
			"postgres:x:115:120::" + home + ":/bin/bash\n" +
			"svc:x:" + uid + ":" + gid + "::" + home + ":/usr/sbin/nologin\n",
		"shadow": shadow,
	})
	fake.answer = func(_, name string, args ...string) (string, error) {
		if strings.HasSuffix(name, "sshd") {
			if sshd == nil {
				return "", fmt.Errorf("%w: %s", ErrToolMissing, name)
			}
			return *sshd, nil
		}
		return "", nil
	}
	return s, home
}

func stockSSHD() *string {
	s := "passwordauthentication yes\npubkeyauthentication yes\nusepam yes\npermitrootlogin prohibit-password\n" +
		"authorizedkeysfile .ssh/authorized_keys .ssh/authorized_keys2\n"
	return &s
}

func TestKeyHoldersListOnlyPeoplesAccountsAndTheirFingerprints(t *testing.T) {
	s, home := holderHost(t, stockSSHD(), "")
	a, b := ed25519Line(t, "a"), ed25519Line(t, "b")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	// The same key twice is listed once; a comment line is not a key.
	if err := os.WriteFile(filepath.Join(home, ".ssh", "authorized_keys"),
		[]byte("# a note\n"+a+"\n"+`no-pty `+b+"\n"+a+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := s.KeyHolders(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ka, _ := ParseStrictKey(a)
	kb, _ := ParseStrictKey(b)
	if len(got) != 2 || got[0].Name != "root" || len(got[0].Fingerprints) != 0 || got[1].Name != "ion" ||
		strings.Join(got[1].Fingerprints, ",") != ka.Fingerprint+","+kb.Fingerprint {
		t.Fatalf("holders = %+v", got)
	}
	none, _ := holderHost(t, nil, "")
	if _, err := none.KeyHolders(context.Background()); !errors.Is(err, ErrNoSSHServer) {
		t.Fatalf("no SSH server: %v", err)
	}
}

func TestAKeyHolderWhoseKeysCannotBeReadIsMarkedNotListedAsHavingNone(t *testing.T) {
	s, home := holderHost(t, stockSSHD(), "")
	// A directory where the keys file belongs cannot be read as one.
	if err := os.MkdirAll(filepath.Join(home, ".ssh", "authorized_keys"), 0o700); err != nil {
		t.Fatal(err)
	}
	got, err := s.KeyHolders(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Name != "root" || got[0].Unread || got[1].Name != "ion" || !got[1].Unread || got[1].Fingerprints != nil {
		t.Fatalf("holders = %+v", got)
	}
}

func TestAddingAHolderKeyIsIdempotentAndRefusesTheRest(t *testing.T) {
	s, home := holderHost(t, stockSSHD(), "")
	ctx := context.Background()
	line := ed25519Line(t, "hub")
	k, added, err := s.AddHolderKey(ctx, "ion", line)
	if err != nil || !added {
		t.Fatalf("first add: %v %v", added, err)
	}
	k2, added, err := s.AddHolderKey(ctx, "ion", line)
	if err != nil || added || k2.Fingerprint != k.Fingerprint {
		t.Fatalf("second add: %v %v", added, err)
	}
	raw, _ := os.ReadFile(filepath.Join(home, ".ssh", "authorized_keys"))
	if string(raw) != line+"\n" {
		t.Fatalf("authorized_keys = %q", raw)
	}
	for user, want := range map[string]error{
		"postgres": ErrNotKeyHolder, "svc": ErrNotKeyHolder, "nobody-here": ErrNotFound, "Bad": ErrNotFound,
	} {
		if _, _, err := s.AddHolderKey(ctx, user, ed25519Line(t, "x")); !errors.Is(err, want) {
			t.Errorf("%s: %v, want %v", user, err, want)
		}
	}
	// The rules hold right before the write too, whoever calls.
	if _, _, err := s.AddHolderKey(ctx, "ion", `command="id" `+ed25519Line(t, "x")); !errors.Is(err, ErrUnusableKey) {
		t.Errorf("a line with options: %v", err)
	}
	if _, _, err := s.AddHolderKey(ctx, "ion", rsaLine(t, 2048)); !errors.Is(err, ErrUnusableKey) {
		t.Errorf("a weak key: %v", err)
	}
	raw, _ = os.ReadFile(filepath.Join(home, ".ssh", "authorized_keys"))
	if string(raw) != line+"\n" {
		t.Fatalf("a refused key was written: %q", raw)
	}
	none, _ := holderHost(t, nil, "")
	if _, _, err := none.AddHolderKey(ctx, "ion", line); !errors.Is(err, ErrNoSSHServer) {
		t.Errorf("no SSH server: %v", err)
	}
}

func TestRemovingAHolderKeyKeepsAnotherWayIn(t *testing.T) {
	ctx := context.Background()
	write := func(t *testing.T, home string, lines ...string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(home, ".ssh", "authorized_keys"), []byte(strings.Join(lines, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	fp := func(line string) string {
		k, _ := ParseStrictKey(strings.TrimPrefix(line, "no-pty "))
		return k.Fingerprint
	}
	a, b := ed25519Line(t, "a"), ed25519Line(t, "b")

	t.Run("another key", func(t *testing.T) {
		s, home := holderHost(t, stockSSHD(), "")
		write(t, home, a, b)
		removed, err := s.RevokeHolderKey(ctx, "ion", fp(a))
		if err != nil || !removed {
			t.Fatalf("%v %v", removed, err)
		}
		// Now b is the last key and there is no password.
		if _, err := s.RevokeHolderKey(ctx, "ion", fp(b)); !errors.Is(err, ErrOnlyWayIn) {
			t.Fatalf("the last key: %v", err)
		}
		raw, _ := os.ReadFile(filepath.Join(home, ".ssh", "authorized_keys"))
		if !strings.Contains(string(raw), b) {
			t.Fatal("the refused key was removed")
		}
		// A key that is not there is no error and changes nothing.
		if removed, err := s.RevokeHolderKey(ctx, "ion", fp(a)); err != nil || removed {
			t.Fatalf("a key not there: %v %v", removed, err)
		}
	})
	t.Run("a key with options is not another way in", func(t *testing.T) {
		s, home := holderHost(t, stockSSHD(), "")
		write(t, home, a, "no-pty "+b)
		if _, err := s.RevokeHolderKey(ctx, "ion", fp(a)); !errors.Is(err, ErrOnlyWayIn) {
			t.Fatalf("%v", err)
		}
	})
	t.Run("a password sshd accepts", func(t *testing.T) {
		s, home := holderHost(t, stockSSHD(), "ion:$y$j9T$salt$hash:20000:0:99999:7:::\n")
		write(t, home, a)
		if removed, err := s.RevokeHolderKey(ctx, "ion", fp(a)); err != nil || !removed {
			t.Fatalf("%v %v", removed, err)
		}
	})
	t.Run("a password sshd refuses", func(t *testing.T) {
		dump := strings.Replace(*stockSSHD(), "passwordauthentication yes", "passwordauthentication no", 1)
		s, home := holderHost(t, &dump, "ion:$y$j9T$salt$hash:20000:0:99999:7:::\n")
		write(t, home, a)
		if _, err := s.RevokeHolderKey(ctx, "ion", fp(a)); !errors.Is(err, ErrOnlyWayIn) {
			t.Fatalf("%v", err)
		}
	})
	t.Run("a locked or empty password", func(t *testing.T) {
		for _, shadow := range []string{"ion:!$y$j9T$salt$hash:20000::::::\n", "ion::20000::::::\n", "ion:*:20000::::::\n"} {
			dump := *stockSSHD() + "permitemptypasswords yes\n"
			s, home := holderHost(t, &dump, shadow)
			write(t, home, a)
			if _, err := s.RevokeHolderKey(ctx, "ion", fp(a)); !errors.Is(err, ErrOnlyWayIn) {
				t.Fatalf("%q: %v", shadow, err)
			}
		}
	})
	t.Run("an sshd that will not say", func(t *testing.T) {
		s, home := holderHost(t, stockSSHD(), "ion:$y$j9T$salt$hash:20000:0:99999:7:::\n")
		write(t, home, a, b)
		s.run = func(_ context.Context, _, name string, _ ...string) (string, error) {
			if strings.HasSuffix(name, "sshd") {
				return "", errors.New("sshd: bad configuration")
			}
			return "", nil
		}
		if _, err := s.RevokeHolderKey(ctx, "ion", fp(a)); !errors.Is(err, ErrOnlyWayIn) {
			t.Fatalf("%v", err)
		}
	})
	t.Run("accounts it may not touch", func(t *testing.T) {
		s, _ := holderHost(t, stockSSHD(), "")
		for _, user := range []string{"postgres", "svc", "nobody-here"} {
			if _, err := s.RevokeHolderKey(ctx, user, fp(a)); !errors.Is(err, ErrNotFound) {
				t.Errorf("%s: %v", user, err)
			}
		}
		if _, err := s.RevokeHolderKey(ctx, "ion", "MD5:aa"); !errors.Is(err, ErrUnusableKey) {
			t.Errorf("a fingerprint that is not one: %v", err)
		}
	})
}

func TestAnotherWayInErrsTowardNo(t *testing.T) {
	a, b := SSHKey{Fingerprint: "SHA256:a"}, SSHKey{Fingerprint: "SHA256:b"}
	person := User{Username: "ion", UID: 1000, Home: "/home/ion", Shell: "/bin/bash", Password: PasswordLocked, Locked: true}
	stock := defaultPolicy()
	if !anotherWayIn(person, stock, []SSHKey{a, b}, nil, "SHA256:a") {
		t.Error("another key in the file sshd reads was not counted")
	}
	for name, c := range map[string]struct {
		u       User
		p       SSHPolicy
		primary []SSHKey
		other   []SSHKey
	}{
		"only the key itself":                         {person, stock, []SSHKey{a, a}, nil},
		"the configuration is unknown":                {person, SSHPolicy{Installed: true}, []SSHKey{a, b}, nil},
		"key sign-in off":                             {person, func() SSHPolicy { p := stock; p.KeyAuth = false; return p }(), []SSHKey{a, b}, nil},
		"a locked account without PAM":                {person, func() SSHPolicy { p := stock; p.UsePAM = false; return p }(), []SSHKey{a, b}, nil},
		"sshd reads another file":                     {person, func() SSHPolicy { p := stock; p.AuthorizedKeysFiles = []string{"/etc/ssh/keys/%u"}; return p }(), []SSHKey{a, b}, nil},
		"a weak other key":                            {person, stock, []SSHKey{a, {Fingerprint: "SHA256:b", Weak: "short"}}, nil},
		"outside AllowUsers":                          {person, func() SSHPolicy { p := stock; p.AllowUsers = []string{"mira"}; return p }(), []SSHKey{a, b}, nil},
		"an expired account":                          {func() User { u := person; u.Disabled = true; return u }(), stock, []SSHKey{a, b}, nil},
		"root with root login off":                    {User{Username: "root", UID: 0, Home: "/root", Shell: "/bin/bash"}, func() SSHPolicy { p := stock; p.PermitRoot = "no"; return p }(), []SSHKey{a, b}, nil},
		"root with forced commands only":              {User{Username: "root", UID: 0, Home: "/root", Shell: "/bin/bash"}, func() SSHPolicy { p := stock; p.PermitRoot = "forced-commands-only"; return p }(), []SSHKey{a, b}, nil},
		"root's password without PermitRootLogin yes": {User{Username: "root", UID: 0, Home: "/root", Shell: "/bin/bash", Password: PasswordSet}, stock, []SSHKey{a}, nil},
	} {
		if anotherWayIn(c.u, c.p, c.primary, c.other, "SHA256:a") {
			t.Errorf("%s: counted as another way in", name)
		}
	}
	// A key in another file sshd reads counts, as does root's password where
	// root may sign in with one.
	if !anotherWayIn(person, stock, []SSHKey{a}, []SSHKey{b}, "SHA256:a") {
		t.Error("a key in authorized_keys2 was not counted")
	}
	root := User{Username: "root", UID: 0, Home: "/root", Shell: "/bin/bash", Password: PasswordSet}
	if p := stock; !anotherWayIn(root, func() SSHPolicy { p.PermitRoot = "yes"; return p }(), []SSHKey{a}, nil, "SHA256:a") {
		t.Error("root's password with PermitRootLogin yes was not counted")
	}
}

// The hub's removal judges "another way in" and removes under s.mu. The page's
// key edit can take that other way in away (a forced command or a from= limit
// on the other key), so it waits for the same lock: the judgement and the
// write are one step against it.
func TestAKeyEditWaitsForAHubRemovalsJudgement(t *testing.T) {
	s, home := holderHost(t, stockSSHD(), "")
	other := ed25519Line(t, "other")
	if err := os.MkdirAll(filepath.Join(home, ".ssh"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".ssh", "authorized_keys"), []byte(other+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	k, _ := ParseStrictKey(other)
	s.mu.Lock() // as RevokeHolderKey holds it between judging and removing
	done := make(chan error, 1)
	go func() {
		_, err := s.UpdateKey("ion", k.Fingerprint, KeyEdit{Options: []string{`command="true"`}})
		done <- err
	}()
	select {
	case err := <-done:
		s.mu.Unlock()
		t.Fatalf("the edit ran while a removal held the lock (%v)", err)
	case <-time.After(200 * time.Millisecond):
	}
	s.mu.Unlock()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(home, ".ssh", "authorized_keys"))
	if !strings.HasPrefix(string(raw), `command="true" `) {
		t.Fatalf("authorized_keys = %q", raw)
	}
}

// A home that is missing, or that is not the account's own, is no place for a
// peer to manage keys: the hub is refused as for an account it may not name,
// the ssh key counts the account rather than listing it as having none, and
// the key writer, the Users page's included, makes no .ssh in it.
func TestAHomeThatIsMissingOrNotTheAccountsHoldsNoKeyFromOutside(t *testing.T) {
	if os.Getuid() < 1000 {
		t.Skip("the fixture's person account takes this test's own uid, which must be a person's (1000 or more)")
	}
	was := selfUID
	selfUID = 0
	t.Cleanup(func() { selfUID = was })
	home := t.TempDir() // the test's own uid owns it, and not guest
	jail := rootOnlyDir(t)
	s, fake, _ := fixtureHost(t, map[string]string{
		"passwd": "root:x:0:0:root:" + jail + ":/bin/bash\n" +
			"guest:x:4242:4242::" + home + ":/bin/bash\n" +
			"lost:x:4243:4243::" + filepath.Join(home, "gone") + ":/bin/bash\n" +
			// A home root owns and nobody else can write, as a ChrootDirectory
			// home must be: sshd reads keys under it, so it is one. Only read.
			"jail:x:4244:4244::" + jail + ":/bin/bash\n" +
			// Root's, but anyone may write in it: sshd refuses keys under it.
			"open:x:4245:4245::/tmp:/bin/bash\n",
	})
	fake.answer = func(_, name string, args ...string) (string, error) {
		if strings.HasSuffix(name, "sshd") {
			return *stockSSHD(), nil
		}
		return "", nil
	}
	ctx := context.Background()
	if err := s.holder(ctx, "jail"); err != nil {
		t.Errorf("a home root alone owns was refused: %v", err)
	}
	for _, user := range []string{"guest", "lost", "open"} {
		_, _, err := s.AddHolderKey(ctx, user, ed25519Line(t, "hub"))
		if !errors.Is(err, ErrNotFound) || !errors.Is(err, ErrHomeNotOwned) {
			t.Errorf("hub add to %s: %v", user, err)
		}
		if _, err := s.RevokeHolderKey(ctx, user, "SHA256:"+strings.Repeat("A", 43)); !errors.Is(err, ErrHomeNotOwned) {
			t.Errorf("hub remove from %s: %v", user, err)
		}
	}
	// The Users page's own writer makes no .ssh in a home that is not the
	// account's, and says why.
	if _, err := s.AddKey("guest", ed25519Line(t, "page")); !errors.Is(err, ErrHomeNotOwned) || !strings.Contains(err.Error(), "home of its own") {
		t.Errorf("page add to guest: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(home, ".ssh")); !os.IsNotExist(err) {
		t.Fatalf("a .ssh was made in a home that is not the account's: %v", err)
	}
	got, err := s.KeyHolders(ctx)
	if err != nil {
		t.Fatal(err)
	}
	unread := map[string]bool{}
	for _, h := range got {
		unread[h.Name] = h.Unread
	}
	want := map[string]bool{"root": false, "guest": true, "jail": false, "lost": true, "open": true}
	if len(got) != len(want) || got[0].Name != "root" || !maps.Equal(unread, want) {
		t.Fatalf("holders = %+v", got)
	}
}

// rootOnlyDir is a directory of this host that root owns and nobody else may
// write in, as a ChrootDirectory home is. Which one varies: a CI runner's
// /usr/share is group-writable, for one. Only read.
func rootOnlyDir(t *testing.T) string {
	t.Helper()
	for _, dir := range []string{"/usr/share", "/usr", "/etc", "/"} {
		var st unix.Stat_t
		if err := unix.Stat(dir, &st); err == nil && st.Uid == 0 && st.Mode&0o022 == 0 {
			return dir
		}
	}
	t.Skip("no directory here is root's alone")
	return ""
}

// What sshd's StrictModes takes as a home a key may sit under: the account's,
// or root's when nobody else can write in it.
func TestAHomeHoldsKeysAsStrictModesReadsIt(t *testing.T) {
	for _, c := range []struct {
		owner uint32
		mode  uint32
		want  bool
	}{
		{1000, unix.S_IFDIR | 0o700, true},
		{1000, unix.S_IFDIR | 0o777, true}, // sshd's to refuse, not the writer's
		{0, unix.S_IFDIR | 0o755, true},
		{0, unix.S_IFDIR | 0o775, false},
		{0, unix.S_IFDIR | 0o1777, false},
		{1001, unix.S_IFDIR | 0o755, false},
	} {
		if got := homeHoldsKeysOf(&unix.Stat_t{Uid: c.owner, Mode: c.mode}, 1000); got != c.want {
			t.Errorf("owner %d mode %o: %v", c.owner, c.mode, got)
		}
	}
}
