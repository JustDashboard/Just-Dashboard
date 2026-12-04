package backuppeers

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"errors"
	"sync"

	"golang.org/x/crypto/ssh"
)

// The sender's key: one Ed25519 pair this server signs in to every keeper
// with. It is made once, the first time a hub asks for it, and kept in the
// settings table sealed with the dashboard's master key, as a backup
// destination's credentials are. Only its public half ever leaves the
// server: the hub carries it to a keeper.

// senderKeySetting holds the sealed pair.
const senderKeySetting = "backup.peers.sender-key"

// senderKeyComment names the key in a keeper's records.
const senderKeyComment = "jd-backup"

// Settings is the part of the store the package keeps its records in.
type Settings interface {
	Setting(ctx context.Context, key string) (string, bool, error)
	SetSetting(ctx context.Context, key, value string) error
}

// Sealer seals and opens with the dashboard's master key.
type Sealer interface {
	Seal(plaintext string) (string, error)
	Open(sealed string) (string, error)
}

// ErrNoSenderKey is a connect before any offer: no keeper can have this
// server's key yet.
var ErrNoSenderKey = errors.New("this server has not offered a key for sending backups yet")

type senderKey struct {
	Private string `json:"private"`
	Public  string `json:"public"`
}

// SenderKeys makes and reads the sender's key.
type SenderKeys struct {
	Settings Settings
	Sealer   Sealer
	mu       sync.Mutex
}

// Offer is the public half, made the first time it is asked for: every later
// call answers the same line.
func (k *SenderKeys) Offer(ctx context.Context) (string, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if key, ok, err := k.read(ctx); err != nil || ok {
		return key.Public, err
	}
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return "", err
	}
	block, err := ssh.MarshalPrivateKey(private, senderKeyComment)
	if err != nil {
		return "", err
	}
	signer, err := ssh.NewSignerFromKey(private)
	if err != nil {
		return "", err
	}
	key := senderKey{
		Private: string(pem.EncodeToMemory(block)),
		Public:  KeyText(signer.PublicKey()) + " " + senderKeyComment,
	}
	raw, err := json.Marshal(key)
	if err != nil {
		return "", err
	}
	sealed, err := k.Sealer.Seal(string(raw))
	if err != nil {
		return "", err
	}
	if err := k.Settings.SetSetting(ctx, senderKeySetting, sealed); err != nil {
		return "", err
	}
	return key.Public, nil
}

// Private is the private half, in OpenSSH's PEM form, for a partner job's
// sealed credentials. ErrNoSenderKey before the first offer.
func (k *SenderKeys) Private(ctx context.Context) (string, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	key, ok, err := k.read(ctx)
	if err != nil {
		return "", err
	}
	if !ok {
		return "", ErrNoSenderKey
	}
	return key.Private, nil
}

func (k *SenderKeys) read(ctx context.Context) (senderKey, bool, error) {
	sealed, ok, err := k.Settings.Setting(ctx, senderKeySetting)
	if err != nil || !ok || sealed == "" {
		return senderKey{}, false, err
	}
	plain, err := k.Sealer.Open(sealed)
	if err != nil {
		return senderKey{}, false, err
	}
	var key senderKey
	if err := json.Unmarshal([]byte(plain), &key); err != nil || key.Private == "" || key.Public == "" {
		return senderKey{}, false, errors.New("the stored key for sending backups is malformed")
	}
	return key, true, nil
}
