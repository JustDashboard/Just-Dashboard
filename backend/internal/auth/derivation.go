package auth

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"strings"
)

const derivationSetting = "auth.derivation.v1"
const derivationPrefix = "jd-derive-v1\x00"

// SealerForStore is the constructor for a running dashboard and for offline
// operations on its behalf. Before the first rotation the master key still
// determines the handle. Afterwards a missing decryption key must stop startup
// before the server can write anything with the wrong key.
func SealerForStore(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, masterKeyHex string) (*Sealer, error) {
	s, err := NewSealer(masterKeyHex)
	if err != nil {
		return nil, err
	}
	var sealed string
	err = db.QueryRowContext(ctx, "SELECT value FROM settings WHERE key=?", derivationSetting).Scan(&sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	plain, err := s.Open(sealed)
	key, ok := strings.CutPrefix(plain, derivationPrefix)
	if err != nil || !ok || len(key) != sha256.Size {
		return nil, errors.New("JD_MASTER_KEY cannot open this store's derivation key; check the matching .env or resume rotate-master-key")
	}
	s.hmacKey = []byte(key)
	s.storedDerivation = true
	return s, nil
}

// HasStoredDerivation distinguishes an authenticated store from an install
// which has never been rotated. Only the former can prove a pending commit.
func (s *Sealer) HasStoredDerivation() bool { return s.storedDerivation }

// PreserveDerivation puts the original seed in the rotation's transaction.
// The ordinary walker then rotates it like every other sealed setting.
func (s *Sealer) PreserveDerivation(ctx context.Context, tx *sql.Tx) error {
	if s.storedDerivation {
		return nil
	}
	sealed, err := s.Seal(derivationPrefix + string(s.hmacKey))
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT INTO settings(key,value) VALUES(?,?)", derivationSetting, sealed)
	return err
}
