package vms

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
)

func vmAccountsFixture(t *testing.T) *rotationtest.Fixture {
	t.Helper()
	f := rotationtest.New(t)
	if _, err := f.Store.DB.Exec(`INSERT INTO users(id, username, password_hash, role, created_at)
		VALUES(1, 'first', 'x', 'admin', 1), (2, 'second', 'x', 'admin', 1)`); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestVMAccountsIsolateOwnersAndProviders(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	first := CloudCredentials{"token": "first-private-token", "project": "private-project", "optional": ""}
	rev, err := a.Save(ctx, 1, "hetzner", first, "")
	if err != nil || rev == "" {
		t.Fatal("could not connect", err)
	}
	for _, missing := range []struct {
		owner    int64
		provider string
	}{{2, "hetzner"}, {1, "vultr"}} {
		if got, r, err := a.Get(ctx, missing.owner, missing.provider); got != nil || r != "" || err != nil {
			t.Fatal("a connection was visible outside its owner and provider")
		}
	}
	second := CloudCredentials{"token": "second-private-token"}
	other, err := a.Save(ctx, 2, "hetzner", second, "")
	if err != nil || other == rev {
		t.Fatal("could not connect a second administrator", err)
	}
	if _, err := a.Save(ctx, 1, "vultr", second, ""); err != nil {
		t.Fatal(err)
	}
	if err := a.Delete(ctx, 2, "hetzner", rev); err != errConflict {
		t.Fatal("a different owner's revision could delete a connection", err)
	}
	if _, err := a.Save(ctx, 1, "vultr", first, rev); err != errConflict {
		t.Fatal("a different provider's revision could replace a connection", err)
	}
	if got, r, err := a.Get(ctx, 1, "hetzner"); err != nil || r != rev || !maps.Equal(got, first) {
		t.Fatal("a different connection overwrote the first", err)
	}
	if _, err := f.Store.DB.Exec(`DELETE FROM users WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	var left int
	if err := f.Store.DB.QueryRow(`SELECT COUNT(*) FROM vm_connections WHERE owner_user_id = 1`).Scan(&left); err != nil || left != 0 {
		t.Fatal("deleting an administrator left credentials behind", err)
	}
	if got, r, err := a.Get(ctx, 2, "hetzner"); err != nil || r != other || !maps.Equal(got, second) {
		t.Fatal("deleting one administrator affected another", err)
	}
}

func TestVMAccountsRequireAnEnabledAdministrator(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	creds := CloudCredentials{"token": "fixture"}
	rev, err := a.Save(ctx, 1, "linode", creds, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []string{`UPDATE users SET role = 'limited'`, `UPDATE users SET role = 'admin', disabled = 1`} {
		if _, err := f.Store.DB.Exec(change); err != nil {
			t.Fatal(err)
		}
		if got, r, err := a.Get(ctx, 1, "linode"); got != nil || r != "" || err != nil {
			t.Fatal("a former administrator could still read a connection")
		}
		if _, err := a.Save(ctx, 1, "linode", creds, rev); err != errConflict {
			t.Fatal("a former administrator could still replace a connection", err)
		}
		if _, err := a.Save(ctx, 2, "linode", creds, ""); err != errConflict {
			t.Fatal("a former administrator could still save a connection", err)
		}
		if err := a.Delete(ctx, 1, "linode", rev); err != errConflict {
			t.Fatal("a former administrator could still delete a connection", err)
		}
	}
}

func TestVMAccountsRejectInvalidInputs(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	for _, creds := range []CloudCredentials{
		nil, {}, {"token": "  "}, {"invalid field": "fixture"}, {"token": "bad\x00value"},
		{"token": "\xff"}, {"token": strings.Repeat("x", 128<<10)},
	} {
		if r, err := a.Save(ctx, 1, "vultr", creds, ""); r != "" || err != errInvalid {
			t.Fatal("accepted malformed credentials", err)
		}
	}
	for _, key := range []struct {
		owner    int64
		provider string
	}{{0, "aws"}, {-1, "aws"}, {1, ""}, {1, "aws/other"}, {1, "aws\x00"}} {
		if _, _, err := a.Get(ctx, key.owner, key.provider); err != errInvalid {
			t.Error("read with an invalid key", err)
		}
		if _, err := a.Save(ctx, key.owner, key.provider, CloudCredentials{"token": "fixture"}, ""); err != errInvalid {
			t.Error("write with an invalid key", err)
		}
		if err := a.Delete(ctx, key.owner, key.provider, "revision"); err != errInvalid {
			t.Error("delete with an invalid key", err)
		}
	}
}

func TestVMAccountsRequireTheCurrentRevision(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	creds := CloudCredentials{"token": "first-secret"}
	first, err := a.Save(ctx, 1, "vultr", creds, "")
	if err != nil {
		t.Fatal(err)
	}
	current, err := a.Save(ctx, 1, "vultr", creds, first)
	if err != nil || current == "" || first == current {
		t.Fatal("replacing the same credentials did not issue a new revision", err)
	}
	for _, expected := range []string{"", first} {
		if r, err := a.Save(ctx, 1, "vultr", CloudCredentials{"token": "stale"}, expected); r != "" || err != errConflict {
			t.Fatal("a stale save succeeded", err)
		}
	}
	if err := a.Delete(ctx, 1, "vultr", ""); err != errInvalid {
		t.Fatal("delete without a revision", err)
	}
	if err := a.Delete(ctx, 1, "vultr", first); err != errConflict {
		t.Fatal("delete with a stale revision", err)
	}
	if got, r, err := a.Get(ctx, 1, "vultr"); err != nil || r != current || !maps.Equal(got, creds) {
		t.Fatal("a stale write changed the connection", err)
	}
	if err := a.Delete(ctx, 1, "vultr", current); err != nil {
		t.Fatal(err)
	}
	if err := a.Delete(ctx, 1, "vultr", current); err != errConflict {
		t.Fatal("a second delete did not conflict", err)
	}
	if r, err := a.Save(ctx, 1, "vultr", creds, current); err != errConflict || r != "" {
		t.Fatal("a stale replacement recreated the deleted connection", err)
	}
	if got, r, err := a.Get(ctx, 1, "vultr"); err != nil || got != nil || r != "" {
		t.Fatal("deleted connection still available", err)
	}
	if r, err := a.Save(ctx, 1, "vultr", creds, ""); err != nil || r == current || r == first {
		t.Fatal("reconnecting reused a previous revision", err)
	}
}

func TestVMAccountsOnlyOneConcurrentSaveWins(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	var expected string
	for range 2 { // First race to create, then race to replace that connection.
		var wg sync.WaitGroup
		tokens := [...]string{"first", "second", "third", "fourth"}
		var results [len(tokens)]struct {
			revision string
			err      error
		}
		start := make(chan struct{})
		for i := range results {
			wg.Go(func() {
				<-start
				results[i].revision, results[i].err = a.Save(ctx, 1, "linode", CloudCredentials{"token": tokens[i]}, expected)
			})
		}
		close(start)
		wg.Wait()
		var winner, token string
		for i, result := range results {
			switch {
			case result.err == errConflict && result.revision == "":
			case result.err == nil && result.revision != "" && winner == "":
				winner, token = result.revision, tokens[i]
			default:
				t.Fatal("unexpected result from competing saves", result.err)
			}
		}
		got, r, err := a.Get(ctx, 1, "linode")
		if err != nil || winner == "" || r != winner || r == expected || got["token"] != token {
			t.Fatal("no unique winner persisted", err)
		}
		expected = winner
	}
}

func TestVMAccountsRejectMisplacedOrDamagedCredentials(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	cloud := NewCloud(a, nil)
	defer cloud.Close()
	const secret = "private-fixture-credential"
	creds := CloudCredentials{"token": secret, "project": "private-fixture-project"}
	rev, err := a.Save(ctx, 1, "gce", creds, "")
	if err != nil {
		t.Fatal(err)
	}
	if values, err := a.MaskValues(ctx, cloud); err != nil || !slices.Contains(values, secret) {
		t.Fatal("a valid credential was missing from the mask", err)
	}
	var sealed string
	if err := f.Store.DB.QueryRow(`SELECT credentials_enc FROM vm_connections`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(sealed, secret) || strings.Contains(sealed, creds["project"]) {
		t.Fatal("a credential field was stored in the clear")
	}
	plain, err := f.Sealer.Open(sealed)
	var record accountEnvelope
	if err != nil || json.Unmarshal([]byte(plain), &record) != nil || !maps.Equal(creds, record.Credentials) {
		t.Fatal("the seal did not cover the whole credential map")
	}
	seal := func(value string) string {
		t.Helper()
		result, err := f.Sealer.Seal(value)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	record.Credentials = CloudCredentials{"invalid key": secret}
	invalid, err := json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name     string
		owner    int64
		provider string
		revision string
		value    string
	}{
		{"owner", 2, "gce", rev, sealed},
		{"provider", 1, "linode", rev, sealed},
		{"revision", 1, "gce", strings.Repeat("x", len(rev)), sealed},
		{"unsealed", 1, "gce", rev, plain},
		{"broken JSON", 1, "gce", rev, seal(secret)},
		{"other purpose", 1, "gce", rev, seal(strings.Replace(plain, accountKind, "other", 1))},
		{"invalid fields", 1, "gce", rev, seal(string(invalid))},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := f.Store.DB.Exec(`UPDATE vm_connections
				SET owner_user_id = ?, provider = ?, revision = ?, credentials_enc = ?`,
				tc.owner, tc.provider, tc.revision, tc.value); err != nil {
				t.Fatal(err)
			}
			got, r, err := a.Get(ctx, tc.owner, tc.provider)
			if got != nil || r != tc.revision || err == nil || publicError(err) != err || strings.Contains(err.Error(), secret) {
				t.Fatal("bad credentials were accepted or leaked details")
			}
			if partial, err := a.MaskValues(ctx, cloud); err == nil || partial != nil || strings.Contains(err.Error(), secret) {
				t.Fatal("damaged credentials did not stop masking safely")
			}
			if result, err := a.Save(ctx, tc.owner, tc.provider, creds, r); result != "" || err == nil {
				t.Fatal("a recovery revision authorized replacing an unreadable connection")
			}
		})
	}
	if err := a.Delete(ctx, 2, "gce", rev); err != errConflict {
		t.Fatal("a different owner could remove an unreadable connection", err)
	}
	if err := a.Delete(ctx, 1, "gce", "stale"); err != errConflict {
		t.Fatal("a stale revision could remove an unreadable connection", err)
	}
	if err := a.Delete(ctx, 1, "gce", rev); err != nil {
		t.Fatal("the owner could not disconnect an unreadable connection", err)
	}
	if got, r, err := a.Get(ctx, 1, "gce"); err != nil || got != nil || r != "" {
		t.Fatal("an unreadable connection survived disconnect")
	}
}

func TestVMAccountsMaskEveryCloudSecretField(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	cloud := NewCloud(a, nil)
	defer cloud.Close()
	var secret, visible []string
	for _, driver := range cloud.providers {
		provider := driver.info()
		creds := CloudCredentials{}
		for _, field := range provider.Fields {
			value := provider.ID + "-" + field.Key + "-fixture"
			if len(field.Options) > 0 {
				value = field.Options[0].Value
			}
			if !field.Secret {
				visible = append(visible, value)
			} else {
				if field.Multiline {
					first, second := value+"-one", value+"-two"
					value = "-----BEGIN PRIVATE KEY-----\r\n" + first + "\r\n" + second + "\r\n-----END PRIVATE KEY-----\r\n"
					secret = append(secret, value, first, second, first+second)
				}
				if provider.ID == "gce" && field.Key == "serviceAccount" {
					encoded, err := json.Marshal(gceAccount{Key: value})
					if err != nil {
						t.Fatal(err)
					}
					value = string(encoded)
				}
				secret = append(secret, value)
			}
			creds[field.Key] = value
		}
		if _, err := a.Save(ctx, 1, provider.ID, creds, ""); err != nil {
			t.Fatal(provider.ID, err)
		}
	}
	values, err := a.MaskValues(ctx, cloud)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range secret {
		if !slices.Contains(values, value) {
			t.Error("a cloud credential or individual key line was omitted from the mask")
		}
	}
	for _, value := range visible {
		if slices.Contains(values, value) {
			t.Error("ordinary cloud metadata was treated as a credential")
		}
	}
}

func TestVMAccountsRefuseIncompleteMasks(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	cloud := NewCloud(a, nil)
	defer cloud.Close()
	if _, err := a.Save(ctx, 1, "hetzner", CloudCredentials{"token": "first-private-token"}, ""); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		provider string
		creds    CloudCredentials
	}{
		{"unknown", CloudCredentials{"token": "unexpected-provider"}},
		{"vultr", CloudCredentials{"token": "second-private-token", "extra": "unexpected-field"}},
		{"gce", CloudCredentials{"project": "fixture"}},
		{"gce", CloudCredentials{"project": "fixture", "serviceAccount": "malformed"}},
		{"gce", CloudCredentials{"project": "fixture", "serviceAccount": "{}"}},
	} {
		rev, err := a.Save(ctx, 2, tc.provider, tc.creds, "")
		if err != nil {
			t.Fatal(err)
		}
		if partial, err := a.MaskValues(ctx, cloud); err == nil || partial != nil {
			t.Error("a malformed credential left a partial mask", tc.provider)
		}
		if err := a.Delete(ctx, 2, tc.provider, rev); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.Store.DB.Exec("UPDATE vm_connections SET revision = 'unexpected-data'"); err != nil {
		t.Fatal(err)
	}
	if got, r, err := a.Get(ctx, 1, "hetzner"); err == nil || got != nil || r != "" {
		t.Fatal("a malformed revision was returned as a recovery token")
	}
	if partial, err := a.MaskValues(ctx, cloud); err == nil || partial != nil {
		t.Fatal("an invalid revision left a partial mask")
	}
}

func TestVMAccountsHideStorageFailures(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	if _, err := f.Store.DB.Exec(`CREATE TRIGGER refuse_vm_save BEFORE INSERT ON vm_connections
		BEGIN SELECT RAISE(ABORT, 'private-fixture-details'); END`); err != nil {
		t.Fatal(err)
	}
	r, err := a.Save(ctx, 1, "linode", CloudCredentials{"token": "private-fixture-credential"}, "")
	if r != "" || err == nil || publicError(err) != err || strings.Contains(err.Error(), "private-fixture") {
		t.Fatal("a database error exposed internal details or returned a revision")
	}
	if got, r, err := a.Get(ctx, 1, "linode"); err != nil || r != "" || got != nil {
		t.Fatal("a failed write left a connection behind")
	}
	if _, err := f.Store.DB.Exec("DROP TRIGGER refuse_vm_save"); err != nil {
		t.Fatal(err)
	}
	creds := CloudCredentials{"token": "fixture-token"}
	rev, err := a.Save(ctx, 1, "linode", creds, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Store.DB.Exec(`CREATE TRIGGER refuse_vm_replace BEFORE UPDATE ON vm_connections
		BEGIN SELECT RAISE(ABORT, 'private-fixture-details'); END`); err != nil {
		t.Fatal(err)
	}
	if r, err := a.Save(ctx, 1, "linode", creds, rev); r != "" || err == nil || strings.Contains(err.Error(), "private-fixture") {
		t.Fatal("a failed replacement leaked database details or returned a revision")
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if got, r, err := a.Get(canceled, 1, "linode"); err == nil || r != "" || got != nil {
		t.Fatal("a failed read returned a recovery revision")
	}
}

func TestOfflineMasterKeyRotation(t *testing.T) {
	ctx := t.Context()
	f := vmAccountsFixture(t)
	a := NewAccounts(f.Store, f.Sealer)
	creds := CloudCredentials{"serviceAccount": "{\n  \"private_key\": \"example\\nkey\"\n}", "project": "fixture"}
	rev, err := a.Save(ctx, 1, "gce", creds, "")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		previous := f.Sealer
		f.Rotate(t)
		a = NewAccounts(f.Store, f.Sealer)
		got, r, err := a.Get(ctx, 1, "gce")
		if err != nil || r != rev || !maps.Equal(got, creds) {
			t.Fatal("rotating the master key changed a connection or its revision", err)
		}
		if got, r, err := NewAccounts(f.Store, previous).Get(ctx, 1, "gce"); err == nil || got != nil || r != rev {
			t.Fatal("the previous key did not return only the recovery revision and an error")
		}
	}
	if err := a.Delete(ctx, 1, "gce", rev); err != nil {
		t.Fatal("the original connection revision stopped working after rotation", err)
	}
}
