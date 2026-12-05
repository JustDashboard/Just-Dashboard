package backuppeers

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
)

// AccountPrefix begins the name of every account a keeper makes for a sender.
const AccountPrefix = "jdpeer-"

// SenderIDRule is a server id as the hub link names one.
var SenderIDRule = regexp.MustCompile(`^[0-9A-Za-z][0-9A-Za-z-]{7,63}$`)

// ErrNoFreeName is a sender whose account names are both taken by someone
// else.
var ErrNoFreeName = errors.New("both account names for this sender are already taken on this server")

// AccountNames are the names a sender's account may take, in the order they
// are tried. The first is the protocol's: jdpeer- and the first eight
// characters of the sender id, lower case. Two ids can share those eight
// (servers named "server-0001" and "server-0002", or two that differ only in
// case), so when the first is another sender's, or an account this dashboard
// did not make, the second adds a hyphen and the first eight hex characters of
// the SHA-256 of the exact id: jdpeer-server-0-1b4f0e98.
func AccountNames(sender string) [2]string {
	short := strings.ToLower(sender)
	if len(short) > 8 {
		short = short[:8]
	}
	sum := sha256.Sum256([]byte(sender))
	return [2]string{AccountPrefix + short, AccountPrefix + short + "-" + hex.EncodeToString(sum[:4])}
}

// IsAccountName reports whether name has the shape of a partner account.
// Whether it is one is the keeper's record's to say (Keeper.Owner).
func IsAccountName(name string) bool {
	return strings.HasPrefix(name, AccountPrefix)
}
