package linuxusers

import (
	"bytes"
	"context"
	"crypto/rsa"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/ssh"
	"golang.org/x/sys/unix"
)

// Keys managed from outside this dashboard's own pages: Just Hub's ssh.keys
// (hub-link-protocol.md 7.9.2). A key is a shell, root included, so what such a
// peer may do is narrower than what a person on the Users page may: it names
// only an account a person signs in to, it writes nothing but a bare public key
// of a closed list of types, and it never takes away an account's last way in.

var (
	// ErrNoSSHServer is a host with no SSH server: there is nothing to manage.
	ErrNoSSHServer = errors.New("this server has no SSH server")
	// ErrNotKeyHolder is an account that exists but is not one a person signs in
	// to: a system account, one with no login shell, or the dashboard's own.
	ErrNotKeyHolder = fmt.Errorf("%w: not an account people sign in to over SSH here", ErrNotFound)
	// ErrUnusableKey is a line that breaks the strict rules below.
	ErrUnusableKey = errors.New("not a public key line this accepts")
	// ErrOnlyWayIn refuses taking away the last key of an account that has no
	// other way in.
	ErrOnlyWayIn = errors.New("this is the account's only way in")
)

// The strict rules of a key line (protocol 7.9, "Values").
const (
	maxStrictLine    = 1024
	maxStrictComment = 128
	minStrictRSABits = 3072
)

// strictKeyTypes is the closed list: no DSA, no security-key or certificate
// types, nothing a person could not read at a glance.
var strictKeyTypes = []string{
	ssh.KeyAlgoED25519, ssh.KeyAlgoECDSA256, ssh.KeyAlgoECDSA384, ssh.KeyAlgoECDSA521, ssh.KeyAlgoRSA,
}

// fingerprintRe is a SHA256 fingerprint as `ssh-keygen -lf` prints it.
var fingerprintRe = regexp.MustCompile(`^SHA256:[A-Za-z0-9+/]{43}$`)

// ValidFingerprint reports whether fp is a SHA256 fingerprint as ssh-keygen
// prints it.
func ValidFingerprint(fp string) bool { return fingerprintRe.MatchString(fp) }

// StrictKey is a key line that passed ParseStrictKey.
type StrictKey struct {
	Type        string
	Comment     string
	Fingerprint string
	// Line is what is written: the type, the key, and the comment when there is
	// one, with one space between each. Never an option.
	Line string
}

// ParseStrictKey holds one line to the rules a key from outside must meet: one
// line of at most 1024 characters, `<type> <base64> [comment]`, the type one of
// the closed list and the key decoding to exactly that type (RSA of at least
// 3072 bits), a comment of at most 128 characters with no control, format or
// line-separator character, and no options: a line that starts with anything
// but its type is refused. The key is read with the SSH library sshd's own
// format is read with everywhere else here, never by hand.
func ParseStrictKey(line string) (*StrictKey, error) {
	fail := func(format string, a ...any) error {
		return fmt.Errorf("%w: "+format, append([]any{ErrUnusableKey}, a...)...)
	}
	if !utf8.ValidString(line) {
		return nil, fail("it is not valid UTF-8")
	}
	if n := utf8.RuneCountInString(line); n == 0 || n > maxStrictLine {
		return nil, fail("it must be one line of 1 to %d characters", maxStrictLine)
	}
	for _, r := range line {
		if unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) {
			return nil, fail("it holds a control character or a line break")
		}
	}
	typ, rest, _ := strings.Cut(line, " ")
	if !slices.Contains(strictKeyTypes, typ) {
		return nil, fail("it must start with its type, one of %s; options and other types are refused",
			strings.Join(strictKeyTypes, ", "))
	}
	encoded, comment, hasComment := strings.Cut(rest, " ")
	blob, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(blob) == 0 {
		return nil, fail("its key is not base64")
	}
	pub, err := ssh.ParsePublicKey(blob)
	if err != nil {
		return nil, fail("its key does not decode: %v", err)
	}
	if pub.Type() != typ {
		return nil, fail("it says %s but its key is %s", typ, pub.Type())
	}
	// The key as the library writes it back must be the bytes that were sent:
	// what is written is exactly what was checked.
	if !bytes.Equal(pub.Marshal(), blob) {
		return nil, fail("its key is not in the form ssh-keygen writes")
	}
	if typ == ssh.KeyAlgoRSA {
		bits := 0
		if c, ok := pub.(ssh.CryptoPublicKey); ok {
			if k, ok := c.CryptoPublicKey().(*rsa.PublicKey); ok {
				bits = k.N.BitLen()
			}
		}
		if bits < minStrictRSABits {
			return nil, fail("a %d-bit RSA key is too short; it needs %d bits at least", bits, minStrictRSABits)
		}
	}
	if hasComment {
		if comment == "" || strings.TrimSpace(comment) != comment {
			return nil, fail("one space separates its parts, and its comment has no space at either end")
		}
		if utf8.RuneCountInString(comment) > maxStrictComment {
			return nil, fail("its comment is longer than %d characters", maxStrictComment)
		}
	}
	normal := typ + " " + encoded
	if hasComment {
		normal += " " + comment
	}
	// The same line as sshd's format reads it: one key, no option, nothing
	// after it, the same comment and the same key.
	again, gotComment, options, after, err := ssh.ParseAuthorizedKey([]byte(normal))
	if err != nil || len(options) != 0 || len(after) != 0 || gotComment != comment ||
		!bytes.Equal(again.Marshal(), blob) {
		return nil, fail("it does not read back as one key with no options")
	}
	return &StrictKey{Type: typ, Comment: comment, Fingerprint: ssh.FingerprintSHA256(pub), Line: normal}, nil
}

// selfUID is the account this process runs as. The shipped stack runs as root,
// which the hub may name like any owner; a dashboard run as another account
// leaves that account to the person who set it up.
var selfUID = os.Getuid()

// ownPrefixes are the names of the accounts the dashboard makes for itself (a
// backup partner's account, jdpeer-<sender>): never a person's.
var ownPrefixes = []string{"jdpeer-"}

// keyHolder reports whether a person signs in to u: root, or an account that is
// not a system account and has a login shell, and is not the dashboard's own.
func keyHolder(u User) bool {
	if u.Username == "root" && u.UID == 0 {
		return true
	}
	for _, p := range ownPrefixes {
		if strings.HasPrefix(u.Username, p) {
			return false
		}
	}
	if selfUID != 0 && u.UID == selfUID {
		return false
	}
	return u.UID >= 1000 && u.UID != 65534 && isLoginShell(u.Shell)
}

// KeyHolder is one account a person signs in to, with the fingerprints of the
// keys in the authorized_keys file the dashboard writes.
type KeyHolder struct {
	Name         string
	Fingerprints []string
	// Unread says its keys could not be read, or its home is missing or not
	// its own, so a peer may not manage them (ownHome): it has no
	// Fingerprints, which must not be taken to mean it has no keys.
	Unread bool
}

// ownHome reports whether u's home is there and belongs to u (or to root
// alone, as a ChrootDirectory home does: homeHoldsKeysOf), through the same
// link-refusing walk the key writer takes. A peer outside the Users page
// manages keys only in such a home: in a missing one there is nothing to
// write to, and in another person's the writer makes no .ssh.
func ownHome(u User) error {
	fd, err := openHome(u.Home)
	if err != nil {
		return fmt.Errorf("%w: %s has no home directory here (%v)", ErrHomeNotOwned, u.Username, err)
	}
	defer unix.Close(fd)
	var st unix.Stat_t
	if err := unix.Fstat(fd, &st); err != nil {
		return err
	}
	if !homeHoldsKeysOf(&st, u.UID) {
		return fmt.Errorf("%w: %s's home directory %s belongs to uid %d", ErrHomeNotOwned, u.Username, u.Home, st.Uid)
	}
	return nil
}

// KeyHolders is root and every account a person signs in to, root first and
// then by name, each with its keys' fingerprints in file order, once each. An
// account whose keys cannot be read is marked Unread rather than reported as
// having none. ErrNoSSHServer on a host without an SSH server.
func (s *Service) KeyHolders(ctx context.Context) ([]KeyHolder, error) {
	if !s.sshPolicy(ctx, "").Installed {
		return nil, ErrNoSSHServer
	}
	users, err := parsePasswd(s.path("passwd"))
	if err != nil {
		return nil, err
	}
	out := []KeyHolder{}
	seen := map[string]bool{}
	for _, u := range users {
		if seen[u.Username] || !keyHolder(u) {
			continue
		}
		seen[u.Username] = true
		if ownHome(u) != nil {
			out = append(out, KeyHolder{Name: u.Username, Unread: true})
			continue
		}
		keys, _, err := s.ListKeys(u.Username)
		if err != nil {
			out = append(out, KeyHolder{Name: u.Username, Unread: true})
			continue
		}
		h := KeyHolder{Name: u.Username, Fingerprints: []string{}}
		for _, k := range keys {
			if !slices.Contains(h.Fingerprints, k.Fingerprint) {
				h.Fingerprints = append(h.Fingerprints, k.Fingerprint)
			}
		}
		out = append(out, h)
	}
	slices.SortStableFunc(out, func(a, b KeyHolder) int {
		if (a.Name == "root") != (b.Name == "root") {
			if a.Name == "root" {
				return -1
			}
			return 1
		}
		return strings.Compare(a.Name, b.Name)
	})
	return out, nil
}

// holder finds username as an account a person signs in to, on a host with an
// SSH server.
func (s *Service) holder(ctx context.Context, username string) error {
	if err := ValidateUsername(username); err != nil {
		return fmt.Errorf("%w: %s", ErrNotFound, err)
	}
	if !s.sshPolicy(ctx, "").Installed {
		return ErrNoSSHServer
	}
	u, err := s.lookup(username)
	if err != nil {
		return err
	}
	if !keyHolder(*u) {
		return ErrNotKeyHolder
	}
	if err := ownHome(*u); err != nil {
		return fmt.Errorf("%w: %w", ErrNotFound, err)
	}
	return nil
}

// AddHolderKey puts line in the authorized_keys of an account a person signs
// in to, with no options, after holding it to ParseStrictKey once more right
// before the write. A key the account already has is not an error: added is
// false.
func (s *Service) AddHolderKey(ctx context.Context, username, line string) (key *StrictKey, added bool, err error) {
	key, err = ParseStrictKey(line)
	if err != nil {
		return nil, false, err
	}
	if err := s.holder(ctx, username); err != nil {
		return nil, false, err
	}
	if _, err := s.AddKey(username, key.Line); err != nil {
		if IsAlreadyAuthorised(err) {
			return key, false, nil
		}
		return nil, false, err
	}
	return key, true, nil
}

// RevokeHolderKey takes the key with fingerprint fp from an account a person
// signs in to. A key it does not have is not an error: removed is false. It is
// refused with ErrOnlyWayIn when the account would have no other way in once
// it is gone (anotherWayIn), and with ErrLastWayIn when nobody could sign in
// and become root any more, the Users page's own guard. Judged and done under
// the lock RevokeKey takes, so the page cannot take the other way in between.
func (s *Service) RevokeHolderKey(ctx context.Context, username, fp string) (removed bool, err error) {
	if !ValidFingerprint(fp) {
		return false, fmt.Errorf("%w: %q is not a SHA256 fingerprint", ErrUnusableKey, fp)
	}
	if err := s.holder(ctx, username); err != nil {
		return false, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	keys, _, err := s.ListKeys(username)
	if err != nil {
		return false, err
	}
	lines := 0
	for _, k := range keys {
		if k.Fingerprint == fp {
			lines++
		}
	}
	if lines == 0 {
		return false, nil
	}
	st, err := s.read(ctx)
	if err != nil {
		return false, err
	}
	i := slices.IndexFunc(st.users, func(u User) bool { return u.Username == username })
	if i < 0 {
		return false, ErrNotFound
	}
	u := st.users[i]
	policy := s.sshPolicy(ctx, username)
	other, _ := otherKeys(policy, u)
	if !anotherWayIn(u, policy, keys, other, fp) {
		return false, fmt.Errorf("%w: %s would have no other key and no password SSH accepts. Give it another key or a password first, on this server's Users page",
			ErrOnlyWayIn, username)
	}
	if err := judge(st, Change{Username: username, KeysRemoved: lines}); err != nil {
		return false, err
	}
	if err := s.RemoveKey(username, fp); err != nil {
		return false, err
	}
	return true, nil
}

// anotherWayIn reports whether u could still sign in over SSH once every line of
// the key fp is gone, as sshd's configuration resolved for u says (policy). It
// errs toward no, since the answer decides whether an owner can be locked out:
//   - a configuration sshd would not report is no way in known;
//   - an account sshd refuses outright (expired, no login shell, outside
//     AllowUsers, root with root login off) has none;
//   - a password counts only when one is set, sshd's PasswordAuthentication is
//     on for this account, and for root PermitRootLogin is yes; an empty
//     password never counts;
//   - another key counts only in a file sshd reads for this account, with no
//     options at all (a forced command or a from= limit is not a way in for
//     everyone), not weak, while key sign-in is on for this account and, for
//     root, PermitRootLogin lets a key in. Keys sshd would fetch with an
//     AuthorizedKeysCommand, or from a file this cannot read, are not counted.
//
// The dashboard's own terminal is not a way in: it stops the day the stack does.
func anotherWayIn(u User, policy SSHPolicy, primary, other []SSHKey, fp string) bool {
	if !policy.Known || commonBlock(u, policy) != "" {
		return false
	}
	if u.Password == PasswordSet && passwordRoute(u, policy).Allowed {
		return true
	}
	if !policy.KeyAuth || (!policy.UsePAM && u.Locked) {
		return false
	}
	if u.UID == 0 && !slices.Contains([]string{"yes", "prohibit-password", "without-password"}, policy.PermitRoot) {
		return false
	}
	candidates := other
	if readsPrimary(policy, u) {
		candidates = append(slices.Clone(primary), other...)
	}
	for _, k := range candidates {
		if k.Fingerprint != fp && k.Options == "" && k.Weak == "" {
			return true
		}
	}
	return false
}

// readsPrimary reports whether sshd reads the file this dashboard writes for u:
// its AuthorizedKeysFile can name others instead.
func readsPrimary(policy SSHPolicy, u User) bool {
	sources := policy.AuthorizedKeysFiles
	if len(sources) == 0 {
		sources = []string{".ssh/authorized_keys", ".ssh/authorized_keys2"}
	}
	primary := filepath.Clean(authorizedKeysPath(u.Home))
	expand := strings.NewReplacer("%%", "%", "%h", u.Home, "%U", strconv.Itoa(u.UID), "%u", u.Username)
	for _, source := range sources {
		if source == "none" {
			continue
		}
		path := expand.Replace(source)
		if !filepath.IsAbs(path) {
			path = filepath.Join(u.Home, path)
		}
		if filepath.Clean(path) == primary {
			return true
		}
	}
	return false
}
