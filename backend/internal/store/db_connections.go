package store

import (
	"crypto/sha256"
	"encoding/hex"
)

// DatabaseHistoryIdentity binds activity and statement history to the exact
// saved target. Offline key rotation must move that history when it replaces
// the sealed DSN without changing the target.
func DatabaseHistoryIdentity(driver, dsnEnc string) string {
	sum := sha256.Sum256([]byte(driver + "\x00" + dsnEnc))
	return hex.EncodeToString(sum[:])
}
