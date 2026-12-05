// Package backuppeers is the host's half of backup partners
// (hub-link-protocol.md 7.9.3): on a sender, the key it signs in to keepers
// with; on a keeper, the SFTP-only account, the folder and the sshd rule it
// gives each sender, and what those folders hold. The hub link's kinds
// (hublink/kind_backup_peers.go) and the api package's host drive it; the
// partner job itself is a backups.Job.
package backuppeers

import (
	"crypto/rsa"
	"encoding/base64"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"golang.org/x/crypto/ssh"
)

// keyTypes are the public key types a line may name, the "Values" rule of
// hub-link-protocol.md 7.9: closed, and RSA only from 3072 bits.
var keyTypes = map[string]bool{
	ssh.KeyAlgoED25519: true, ssh.KeyAlgoECDSA256: true, ssh.KeyAlgoECDSA384: true,
	ssh.KeyAlgoECDSA521: true, ssh.KeyAlgoRSA: true,
}

// MinRSABits is the shortest RSA key a line may carry.
const MinRSABits = 3072

var base64Re = regexp.MustCompile(`^[A-Za-z0-9+/]+={0,2}$`)

// ParseKeyLine reads a public key line exactly as the protocol allows one:
// "<type> <base64> [comment]", at most 1024 characters on one line, a type of
// the closed list, the base64 a key of that type, RSA of at least 3072 bits,
// and a comment of at most 128 characters that follows the text rule. No
// options: a line that starts with anything but the type is refused. It
// returns the key and its comment.
func ParseKeyLine(line string) (ssh.PublicKey, string, error) {
	if len(line) == 0 || len(line) > 1024 || !utf8.ValidString(line) {
		return nil, "", errors.New("a key line is 1 to 1024 characters of UTF-8")
	}
	if strings.ContainsAny(line, "\r\n") {
		return nil, "", errors.New("a key line is one line")
	}
	typ, rest, ok := strings.Cut(line, " ")
	if !ok || !keyTypes[typ] {
		return nil, "", errors.New("a key line starts with its type: ssh-ed25519, ecdsa-sha2-nistp256, ecdsa-sha2-nistp384, ecdsa-sha2-nistp521 or ssh-rsa, and carries no options")
	}
	b64, comment, _ := strings.Cut(rest, " ")
	if !base64Re.MatchString(b64) {
		return nil, "", errors.New("the key is not base64")
	}
	blob, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, "", errors.New("the key is not base64")
	}
	key, err := ssh.ParsePublicKey(blob)
	if err != nil {
		return nil, "", fmt.Errorf("the key cannot be read: %v", err)
	}
	if key.Type() != typ {
		return nil, "", fmt.Errorf("the key is %s, not the %s its line names", key.Type(), typ)
	}
	if typ == ssh.KeyAlgoRSA {
		ck, ok := key.(ssh.CryptoPublicKey)
		if !ok {
			return nil, "", errors.New("the RSA key cannot be read")
		}
		rk, ok := ck.CryptoPublicKey().(*rsa.PublicKey)
		if !ok || rk.N.BitLen() < MinRSABits {
			return nil, "", fmt.Errorf("an RSA key needs at least %d bits", MinRSABits)
		}
	}
	if comment != "" {
		if utf8.RuneCountInString(comment) > 128 {
			return nil, "", errors.New("the key's comment is longer than 128 characters")
		}
		for _, r := range comment {
			if unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) {
				return nil, "", errors.New("the key's comment holds a control or format character")
			}
		}
	}
	return key, comment, nil
}

// KeyText is a key as "<type> <base64>", with no comment.
func KeyText(key ssh.PublicKey) string {
	return strings.TrimSpace(string(ssh.MarshalAuthorizedKey(key)))
}
