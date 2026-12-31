package vms

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// Accounts keeps one cloud connection per provider for each administrator.
// Callers take the owner ID from the signed-in principal.
type Accounts struct {
	st     *store.Store
	sealer *auth.Sealer
}

func NewAccounts(st *store.Store, sealer *auth.Sealer) *Accounts {
	return &Accounts{st: st, sealer: sealer}
}

// The master key is shared across the store. Check the purpose and the whole
// row identity inside the seal before handing any credential to a driver.
type accountEnvelope struct {
	Kind        string           `json:"kind"`
	OwnerID     int64            `json:"ownerId"`
	Provider    string           `json:"provider"`
	Revision    string           `json:"revision"`
	Credentials CloudCredentials `json:"credentials"`
}

const accountKind = "vm-connection-v1"

// Check the shape of the token Save issues before exposing it independently of the seal.
var accountRevision = regexp.MustCompile(`^[A-Za-z0-9_-]{24}$`)

// A provider check or queued operation can outlive an administrator's access.
const (
	accountOwner = `id = ? AND role = 'admin' AND disabled = 0`
	accountKey   = `owner_user_id = (SELECT id FROM users WHERE ` + accountOwner + `) AND provider = ?`
)

func (a *Accounts) check(userID int64, provider string) error {
	if userID <= 0 || !validName(provider) {
		return errInvalid
	}
	if a == nil || a.st == nil || a.st.DB == nil || a.sealer == nil {
		return fail("The dashboard cannot access saved cloud connections.")
	}
	return nil
}

// Drivers check their own required and optional fields. Keep multiline keys
// intact and reject text JSON would silently change on the way to disk.
func validAccountCredentials(credentials CloudCredentials) bool {
	if len(credentials) == 0 || len(credentials) > 32 {
		return false
	}
	remaining := 128 << 10
	hasValue := false
	for field, value := range credentials {
		remaining -= len(field) + len(value)
		if remaining < 0 || !simpleID.MatchString(field) || !utf8.ValidString(value) || strings.IndexByte(value, 0) >= 0 {
			return false
		}
		hasValue = hasValue || strings.TrimSpace(value) != ""
	}
	return hasValue
}

// Get treats a connection outside the administrator's access as missing.
// A damaged seal leaves only the revision, so the owner can disconnect it.
func (a *Accounts) Get(ctx context.Context, userID int64, provider string) (CloudCredentials, string, error) {
	if err := a.check(userID, provider); err != nil {
		return nil, "", err
	}
	revision, sealed, err := a.read(ctx, userID, provider)
	if err != nil || revision == "" {
		return nil, "", err
	}
	credentials, err := a.open(userID, provider, revision, sealed)
	return credentials, revision, err
}

func (a *Accounts) read(ctx context.Context, userID int64, provider string) (revision, sealed string, err error) {
	err = a.st.Reader().QueryRowContext(ctx, `SELECT revision, credentials_enc FROM vm_connections WHERE `+accountKey,
		userID, provider).Scan(&revision, &sealed)
	if errors.Is(err, sql.ErrNoRows) {
		return "", "", nil
	}
	if err != nil || !accountRevision.MatchString(revision) {
		return "", "", fail("The dashboard could not read this cloud connection.")
	}
	return revision, sealed, nil
}

func (a *Accounts) open(userID int64, provider, revision, sealed string) (CloudCredentials, error) {
	plain, err := a.sealer.Open(sealed)
	var record accountEnvelope
	if err != nil || json.Unmarshal([]byte(plain), &record) != nil || record.Kind != accountKind ||
		record.OwnerID != userID || record.Provider != provider || record.Revision != revision ||
		!validAccountCredentials(record.Credentials) {
		return nil, fail("The dashboard could not open this cloud connection. Check the stored data and master key.")
	}
	return record.Credentials, nil
}

// MaskValues is only for filtering assistant output. Shell output can include
// any owner's secrets, even after the owner loses access to the dashboard.
func (a *Accounts) MaskValues(ctx context.Context, cloud *Cloud) ([]string, error) {
	if a == nil || a.st == nil || a.st.DB == nil || a.sealer == nil || cloud == nil {
		return nil, fail("The dashboard cannot access saved cloud connections.")
	}
	rows, err := a.st.Reader().QueryContext(ctx, `SELECT owner_user_id, provider, revision, credentials_enc FROM vm_connections`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var values []string
	for rows.Next() {
		var owner int64
		var provider, revision, sealed string
		if err := rows.Scan(&owner, &provider, &revision, &sealed); err != nil {
			return nil, err
		}
		driver, err := cloud.provider(provider)
		if err != nil || owner <= 0 || !accountRevision.MatchString(revision) {
			return nil, errInvalid
		}
		credentials, err := a.open(owner, provider, revision, sealed)
		if err != nil {
			return nil, err
		}
		more, err := cloudMaskValues(driver.info(), credentials)
		if err != nil {
			return nil, err
		}
		values = append(values, more...)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return values, nil
}

func cloudMaskValues(provider Provider, credentials CloudCredentials) ([]string, error) {
	if !validConnectionFields(provider.Fields, credentials) {
		return nil, errInvalid
	}
	var values []string
	for _, field := range provider.Fields {
		value := credentials[field.Key]
		if !field.Secret || value == "" {
			continue
		}
		if provider.ID == "gce" && field.Key == "serviceAccount" {
			// Tools can print the decoded signing key alone.
			var account gceAccount
			if json.Unmarshal([]byte(value), &account) != nil || strings.TrimSpace(account.Key) == "" {
				return nil, errInvalid
			}
			values = append(values, value)
			value = account.Key
		}
		values = append(values, value)
		if !field.Multiline {
			continue
		}
		// A shell can return a single PEM line, a key with changed
		// line endings, or the base64 body without its wrapping.
		var body strings.Builder
		for line := range strings.Lines(value) {
			line = strings.TrimSpace(line)
			if line == "" || strings.HasPrefix(line, "-----BEGIN ") || strings.HasPrefix(line, "-----END ") {
				continue
			}
			values = append(values, line)
			body.WriteString(line)
		}
		if body.Len() > 0 {
			values = append(values, body.String())
		}
	}
	if len(values) == 0 {
		return nil, errInvalid
	}
	return values, nil
}

// Save uses separate create and replace statements so a stale edit cannot
// recreate a connection another tab has removed.
func (a *Accounts) Save(ctx context.Context, userID int64, provider string, credentials CloudCredentials, expectedRevision string) (string, error) {
	if err := a.check(userID, provider); err != nil {
		return "", err
	}
	if !validAccountCredentials(credentials) {
		return "", errInvalid
	}
	revision := auth.RandomToken(18)
	plain, err := json.Marshal(accountEnvelope{
		Kind: accountKind, OwnerID: userID, Provider: provider, Revision: revision, Credentials: credentials,
	})
	if err != nil {
		return "", errInvalid
	}
	sealed, err := a.sealer.Seal(string(plain))
	if err != nil {
		return "", fail("The dashboard could not secure this cloud connection.")
	}
	var result sql.Result
	if expectedRevision == "" {
		result, err = a.st.DB.ExecContext(ctx, `
			INSERT INTO vm_connections(owner_user_id, provider, revision, credentials_enc)
			SELECT id, ?, ?, ? FROM users WHERE `+accountOwner+`
			ON CONFLICT(owner_user_id, provider) DO NOTHING`, provider, revision, sealed, userID)
	} else {
		// A revision alone authorizes removal of a damaged connection.
		// Replace only the exact seal we have just authenticated.
		current, previous, readErr := a.read(ctx, userID, provider)
		if readErr != nil {
			return "", readErr
		}
		if current != expectedRevision {
			return "", errConflict
		}
		if _, err := a.open(userID, provider, current, previous); err != nil {
			return "", err
		}
		result, err = a.st.DB.ExecContext(ctx, `
			UPDATE vm_connections SET revision = ?, credentials_enc = ?
			WHERE `+accountKey+` AND revision = ? AND credentials_enc = ?`, revision, sealed, userID, provider, expectedRevision, previous)
	}
	if err := accountChange(result, err); err != nil {
		return "", err
	}
	return revision, nil
}

func (a *Accounts) Delete(ctx context.Context, userID int64, provider, expectedRevision string) error {
	if err := a.check(userID, provider); err != nil {
		return err
	}
	if expectedRevision == "" {
		return errInvalid
	}
	return accountChange(a.st.DB.ExecContext(ctx, `DELETE FROM vm_connections WHERE `+accountKey+` AND revision = ?`,
		userID, provider, expectedRevision))
}

func accountChange(result sql.Result, err error) error {
	var changed int64
	if err == nil {
		changed, err = result.RowsAffected()
	}
	if err != nil {
		return fail("The dashboard could not update this cloud connection.")
	}
	if changed != 1 {
		return errConflict
	}
	return nil
}
