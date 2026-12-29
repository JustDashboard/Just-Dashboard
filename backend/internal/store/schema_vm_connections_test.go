package store_test

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

func TestVMConnectionsUpgradeAnExistingInstall(t *testing.T) {
	t.Parallel()
	dir := install066Fixture(t)
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	assertCount(t, st.DB, "vm_connections", 0)
	const insert = `INSERT INTO vm_connections(owner_user_id, provider, revision, credentials_enc)
		VALUES(1, 'hetzner', 'first', 'sealed')`
	if _, err := st.DB.Exec(insert); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(insert); err == nil {
		t.Fatal("the same account connected twice to one provider")
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	st, err = store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	var revision, sealed string
	err = st.DB.QueryRow(`SELECT revision, credentials_enc FROM vm_connections
		JOIN users ON users.id = owner_user_id WHERE username = 'fixture-admin' AND provider = 'hetzner'`).
		Scan(&revision, &sealed)
	if err != nil || revision != "first" || sealed != "sealed" {
		t.Fatal("reopening changed the existing account's VM connection", err)
	}
}
