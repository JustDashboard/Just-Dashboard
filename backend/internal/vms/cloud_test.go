package vms

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
)

type cloudFixture struct {
	reads, changes, launches int
	guest                    Machine
	detailID                 string
	started                  chan struct{}
	release                  chan struct{}
	afterDetail              func()
	afterList                func()
}

func (*cloudFixture) info() Provider {
	return Provider{ID: "example", Name: "Example", Cloud: true, Tool: "API", Create: "cloud",
		Fields: []CloudField{{Key: "token", Label: "Key", Secret: true}, {Key: "region", Label: "Region", Options: []CloudOption{{Value: "local", Label: "Local"}}}}}
}

func (*cloudFixture) validate(creds CloudCredentials) error {
	if !strings.HasPrefix(creds["token"], "secret-") {
		return errInvalid
	}
	return nil
}

func (f *cloudFixture) list(_ context.Context, c cloudClient) ([]Machine, error) {
	f.reads++
	if c.credentials["token"] == "secret-disabled" {
		return nil, errors.New("provider error secret-disabled")
	}
	m := f.guest
	if c.credentials["token"] == "secret-alice" {
		m.Name = "alice"
	} else {
		m.Name = "bob"
	}
	if f.afterList != nil {
		f.afterList()
	}
	return []Machine{m}, nil
}

func (f *cloudFixture) detail(_ context.Context, _ cloudClient, m Machine) (Machine, error) {
	if f.afterDetail != nil {
		f.afterDetail()
	}
	if f.detailID != "" {
		m.ID = f.detailID
	}
	return m, nil
}

func (f *cloudFixture) change(ctx context.Context, _ cloudClient, _ Machine, _ Change) error {
	f.changes++
	if f.started != nil {
		close(f.started)
		select {
		case <-f.release:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return nil
}

func (*cloudFixture) choices(_ context.Context, _ cloudClient) ([]CloudField, error) {
	return []CloudField{{Key: "plan", Label: "Plan"}}, nil
}
func (f *cloudFixture) create(_ context.Context, _ cloudClient, _ CreateRequest) error {
	f.launches++
	return nil
}

func cloudScope(t *testing.T) (*Cloud, *cloudFixture) {
	t.Helper()
	st := vmAccountsFixture(t)
	d := &cloudFixture{guest: Machine{ID: "same-id", State: "running", Addresses: []string{"10.0.0.2", "1.1.1.1"}, Actions: []string{"shutdown"}}}
	local := newService(testRunner{})
	t.Cleanup(local.Close)
	c := newCloud(NewAccounts(st.Store, st.Sealer), local, d)
	t.Cleanup(c.Close)
	return c, d
}

func fixtureCredential(who string) CloudCredentials {
	return CloudCredentials{"token": "secret-" + who, "region": "local"}
}

func TestCloudViewIsolatesInventoryAndOldBookmarks(t *testing.T) {
	ctx := t.Context()
	cloud, d := cloudScope(t)
	alice, bob := cloud.For(1), cloud.For(2)
	if inv := alice.Inventory(ctx, "libvirt"); len(inv.Providers) != 0 || len(inv.Machines) != 0 || d.reads != 0 {
		t.Fatalf("cloud account was queried for an unrelated manager: %+v", inv)
	}
	if inv := alice.Inventory(ctx, "example"); len(inv.Machines) != 0 || inv.Providers[0].Status != "disconnected" || d.reads != 0 {
		t.Fatalf("empty connection: %#v", inv)
	}
	if err := alice.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
		t.Fatal(err)
	}
	if err := bob.Save(ctx, "example", "", fixtureCredential("bob")); err != nil {
		t.Fatal(err)
	}
	inv := alice.Inventory(ctx, "")
	m := inv.Machines[0]
	rev := inv.Providers[0].Revision
	if m.Name != "alice" || m.ExternalID != "same-id" || m.ID == m.ExternalID || !m.Cloud || !inv.Providers[0].Connected || rev == "" {
		t.Fatalf("wrong view %#v", inv)
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(m.ID, "vm-"))
	if err != nil || strings.Contains(string(raw), rev) || strings.Contains(string(raw), m.ExternalID) {
		t.Fatal("cloud route exposed account or server identity")
	}
	raw[0] ^= 1
	if alice.Current(ctx, "example", "vm-"+base64.RawURLEncoding.EncodeToString(raw)) {
		t.Fatal("a different machine reused the console's connection tag")
	}
	if data, err := json.Marshal(inv); err != nil || strings.Contains(string(data), "secret-alice") {
		t.Fatal("credential present in inventory")
	}
	reads := d.reads
	if alice.Inventory(ctx, "").Machines[0].ID != m.ID || reads != d.reads {
		t.Fatal("inventory poll missed cache")
	}
	if other := bob.Inventory(ctx, ""); other.Machines[0].ID == m.ID || other.Machines[0].Name != "bob" {
		t.Fatal("same native ID shared across administrators")
	}
	if _, err := bob.Detail(ctx, "example", m.ID); err != errMissing {
		t.Fatalf("another account's deep link: %v", err)
	}
	got, err := alice.Detail(ctx, "example", m.ID)
	if err != nil || got.ID != m.ID || !slices.Equal(got.KeySSH, []string{"1.1.1.1"}) || !slices.Equal(got.SSH, got.KeySSH) {
		t.Fatalf("wrong detail: %+v %v", got, err)
	}
	choices, err := alice.Choices(ctx, "example")
	if err != nil || choices.Revision != rev || len(choices.Fields) != 1 {
		t.Fatal(choices, err)
	}
	if err := alice.Create(ctx, "example", CreateRequest{Name: "web", Revision: rev}); err != nil || d.launches != 1 {
		t.Fatal(err, d.launches)
	}
	if err := alice.Save(ctx, "example", rev, fixtureCredential("bob")); err != nil {
		t.Fatal(err)
	}
	if _, err := alice.Detail(ctx, "example", m.ID); err != errMissing {
		t.Fatalf("old account URL resolved on replacement: %v", err)
	}
	if err := alice.Change(ctx, "example", m.ID, Change{Action: "shutdown"}); err == nil || d.changes != 0 {
		t.Fatal("stale page changed new account")
	}
	if err := alice.Create(ctx, "example", CreateRequest{Name: "web", Revision: rev}); err != errConflict || d.launches != 1 {
		t.Fatal("stale job reached account", err)
	}
	if err := alice.Disconnect(ctx, "example", rev); err != errConflict {
		t.Fatal("stale revision removed connection", err)
	}
	rev = alice.Inventory(ctx, "").Providers[0].Revision
	if err := alice.Disconnect(ctx, "example", rev); err != nil {
		t.Fatal(err)
	}
	if inv := alice.Inventory(ctx, "example"); len(inv.Machines) != 0 || inv.Providers[0].Connected {
		t.Fatal("connection retained")
	}
}

func TestCloudViewRejectsInvalidFieldsAndFailedReplacements(t *testing.T) {
	ctx := t.Context()
	c, d := cloudScope(t)
	view := c.For(1)
	for _, creds := range []CloudCredentials{
		nil, {"token": "secret-1"}, {"token": "secret-2", "region": "outside"},
		{"token": "secret-1", "region": "local", "url": "https://example.com"},
		{"token": "secret-1\r\nX-Other: 1", "region": "local"}, {"token": "invalid", "region": "local"},
	} {
		if err := view.Save(ctx, "example", "", creds); err == nil {
			t.Fatal("unexpected credential fields accepted")
		}
	}
	if d.reads != 0 {
		t.Fatal("contacted provider before validation")
	}
	if err := view.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
		t.Fatal(err)
	}
	rev := view.Inventory(ctx, "").Providers[0].Revision
	if err := view.Save(ctx, "example", rev, fixtureCredential("disabled")); err == nil || strings.Contains(err.Error(), "secret-") {
		t.Fatal("provider error leaked")
	}
	if inv := view.Inventory(ctx, ""); inv.Providers[0].Revision != rev || inv.Machines[0].Name != "alice" {
		t.Fatal("failed probe replaced connection")
	}
	for _, req := range []CreateRequest{
		{Name: "-option", Revision: rev}, {Name: "web", Revision: rev, Source: "/etc/passwd"},
		{Name: "web", Revision: rev, Options: map[string]string{"image": "bad\nline"}},
		{Name: "web", Revision: rev, VMID: 12}, {Name: "web", Revision: rev, MemoryMiB: 1024},
	} {
		if err := view.Create(ctx, "example", req); err != errInvalid {
			t.Errorf("accepted malformed request: %v", err)
		}
	}
	if d.launches != 0 {
		t.Fatal("invalid request dispatched")
	}
}

func TestCloudMutationsRecheckStateAndHoldConnection(t *testing.T) {
	ctx := t.Context()
	c, d := cloudScope(t)
	view := c.For(1)
	if err := view.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
		t.Fatal(err)
	}
	inv := view.Inventory(ctx, "")
	m, rev := inv.Machines[0], inv.Providers[0].Revision
	m, err := view.Detail(ctx, "example", m.ID)
	if err != nil {
		t.Fatal(err)
	}
	d.guest.Actions = nil
	if err := view.Change(ctx, "example", m.ID, Change{Action: "shutdown", TargetToken: m.TargetToken}); err != errConflict || d.changes != 0 {
		t.Fatal("action used cache")
	}
	d.guest.Actions = []string{"shutdown"}
	d.detailID = "replaced"
	if err := view.Change(ctx, "example", m.ID, Change{Action: "shutdown", TargetToken: m.TargetToken}); err != errConflict || d.changes != 0 {
		t.Fatal("accepted changed ID")
	}
	d.detailID = ""
	d.started, d.release = make(chan struct{}), make(chan struct{})
	out := make(chan error, 1)
	go func() {
		out <- view.Change(ctx, "example", m.ID, Change{Action: "shutdown", TargetToken: m.TargetToken})
	}()
	select {
	case <-d.started:
	case err := <-out:
		t.Fatalf("change did not start: %v", err)
	}
	// A provider job must block changes to its own credentials only.
	other := c.For(2)
	if err := other.Save(ctx, "example", "", fixtureCredential("bob")); err != nil {
		close(d.release)
		t.Fatal("unrelated administrator blocked", err)
	}
	_, otherRev, _ := c.accounts.Get(ctx, 2, "example")
	if err := other.Disconnect(ctx, "example", otherRev); err != nil {
		close(d.release)
		t.Fatal("unrelated disconnect blocked", err)
	}
	errDel := view.Disconnect(ctx, "example", rev)
	errSave := view.Save(ctx, "example", rev, fixtureCredential("bob"))
	close(d.release)
	if err := <-out; err != nil || errDel != errBusy || errSave != errBusy || d.changes != 1 {
		t.Fatal("concurrent mutation not serialized", err, errDel, errSave)
	}
}

// The admin accepted the job before a slow catalogue read. Account changes
// do not take the provider lock, so the last check belongs at dispatch.
func TestCloudCreateRechecksOwnerBeforeVendorWrite(t *testing.T) {
	for _, tc := range []struct {
		name, revoke string
	}{
		{"enabled", ""},
		{"disabled", "UPDATE users SET disabled = 1 WHERE id = 1"},
		{"demoted", "UPDATE users SET role = 'limited' WHERE id = 1"},
		{"removed", "DELETE FROM users WHERE id = 1"},
		{"disconnected", "DELETE FROM vm_connections WHERE owner_user_id = 1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			st := vmAccountsFixture(t)
			cloud := newCloud(NewAccounts(st.Store, st.Sealer), nil, digitaloceanDriver{})
			t.Cleanup(cloud.Close)
			var readKey, wrote bool
			c := digitaloceanTestClient(t, func(method, uri, body string) (int, string) {
				path, _, _ := strings.Cut(uri, "?")
				switch method + " " + path {
				case "GET /v2/regions":
					return 200, `{"regions":[{"slug":"sfo3","available":true}],"meta":{"total":1}}`
				case "GET /v2/sizes":
					return 200, `{"sizes":[{"slug":"small","disk":40,"memory":2048,"vcpus":1,"available":true,"regions":["sfo3"]}],"meta":{"total":1}}`
				case "GET /v2/images":
					return 200, `{"images":[{"id":77,"public":true,"name":"Ubuntu","regions":["sfo3"]}],"meta":{"total":1}}`
				case "GET /v2/account/keys":
					readKey = true
					if tc.revoke != "" {
						if _, err := st.Store.DB.ExecContext(ctx, tc.revoke); err != nil {
							t.Fatal(err)
						}
					}
					return 200, `{"ssh_keys":[{"id":99,"name":"laptop"}],"meta":{"total":1}}`
				case "POST /v2/droplets":
					wrote = true
					return 202, `{"droplet":{"id":2}}`
				}
				t.Fatalf("unexpected request %s %s", method, uri)
				return 500, ""
			})
			cloud.client = c.client
			revision, err := cloud.accounts.Save(ctx, 1, c.provider, c.credentials, "")
			if err != nil {
				t.Fatal(err)
			}
			err = cloud.For(1).Create(ctx, c.provider, CreateRequest{Name: "web", Revision: revision,
				Options: map[string]string{"region": "sfo3", "size": "small", "image": "77", "sshKey": "99", "network": "ipv4"}})
			var wantErr error
			if tc.revoke != "" {
				wantErr = errConflict
			}
			if !readKey || wrote != (tc.revoke == "") || err != wantErr {
				t.Fatalf("final lookup=%t create=%t err=%v", readKey, wrote, err)
			}
		})
	}
}

func TestCloudDamagedConnectionCanOnlyBeForgottenByOwner(t *testing.T) {
	ctx := t.Context()
	c, d := cloudScope(t)
	view := c.For(1)
	if err := view.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
		t.Fatal(err)
	}
	before := view.Inventory(ctx, "")
	rev, id := before.Providers[0].Revision, before.Machines[0].ID
	if !view.Current(ctx, "example", id) || c.For(2).Current(ctx, "example", id) {
		t.Fatal("wrong owner for console")
	}
	st := c.accounts.(*Accounts).st
	if _, err := st.DB.ExecContext(ctx, "UPDATE vm_connections SET credentials_enc='damaged' WHERE owner_user_id=1"); err != nil {
		t.Fatal(err)
	}
	reads := d.reads
	result := view.Inventory(ctx, "")
	p := result.Providers[0]
	if p.Status != "unavailable" || !p.Connected || p.Revision != rev || len(p.Fields) != 0 || len(result.Machines) != 0 || view.Current(ctx, "example", id) {
		t.Fatalf("damaged connection disclosed a guest or lost its recovery revision: %+v", p)
	}
	if err := view.Save(ctx, "example", rev, fixtureCredential("bob")); err == nil {
		t.Fatal("replaced a damaged connection")
	}
	if _, err := view.Detail(ctx, "example", id); err == nil || d.reads != reads {
		t.Fatal("used unauthenticated credentials")
	}
	if err := c.For(2).Disconnect(ctx, "example", rev); err != errConflict {
		t.Fatal("cross-owner disconnect", err)
	}
	if err := view.Disconnect(ctx, "example", "stale"); err != errConflict {
		t.Fatal("accepted stale disconnect", err)
	}
	if err := view.Disconnect(ctx, "example", rev); err != nil {
		t.Fatal(err)
	}
	if err := view.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
		t.Fatal(err)
	}
	if inv := view.Inventory(ctx, ""); len(inv.Machines) != 1 || inv.Machines[0].ID == id || inv.Providers[0].Revision == rev {
		t.Fatal("recovery reused the damaged revision")
	}
}

func TestCloudDisconnectWhileReadingNeverAuthorizesAnOldMachine(t *testing.T) {
	for _, phase := range []string{"list", "detail", "ssh"} {
		t.Run(phase, func(t *testing.T) {
			ctx := t.Context()
			c, d := cloudScope(t)
			view := c.For(1)
			if err := view.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
				t.Fatal(err)
			}
			_, rev, _ := c.accounts.Get(ctx, 1, "example")
			id := cloudID(rev, d.guest.ID)
			for _, invalid := range []string{"", "~", d.guest.ID, "~!", "~" + strings.Repeat("X", 2049), cloudID(rev, ""), cloudID("not-the-current-revision", d.guest.ID)} {
				if view.Current(ctx, "example", invalid) {
					t.Errorf("stale URL accepted %q", invalid)
				}
			}
			revoke := func() {
				if err := view.Disconnect(ctx, "example", rev); err != nil {
					t.Error(err)
				}
			}
			if phase == "list" {
				d.afterList = revoke
				if inv := view.Inventory(ctx, ""); len(inv.Machines) != 0 || inv.Providers[0].Connected {
					t.Fatal("disconnected account returned stale inventory")
				}
			} else {
				d.afterDetail = revoke
				if phase == "detail" {
					if _, err := view.Detail(ctx, "example", id); err != errConflict {
						t.Fatal("detail survived account change", err)
					}
				} else {
					if _, err := view.Connect(ctx, "example", id, Connection{User: "test", Address: "1.1.1.1", Key: &LoginKey{}}, 24, 80); err != errConflict || len(c.local.consoles) != 0 {
						t.Fatal("disconnected account reached key login", err)
					}
				}
			}
			if view.Current(ctx, "example", id) {
				t.Fatal("removed key is current")
			}
		})
	}
}

func TestCloudManagedAddressDoesNotGrantSSH(t *testing.T) {
	c, d := cloudScope(t)
	ctx := t.Context()
	d.guest.noGuestAccess = true
	v := c.For(1)
	if err := v.Save(ctx, "example", "", fixtureCredential("alice")); err != nil {
		t.Fatal(err)
	}
	id := v.Inventory(ctx, "").Machines[0].ID
	m, err := v.Detail(ctx, "example", id)
	if err != nil || len(m.KeySSH) > 0 || len(m.SSH) > 0 {
		t.Fatal("managed instance offered a shell", err)
	}
	conn := Connection{User: "test", Address: "1.1.1.1", TargetToken: m.TargetToken}
	if _, err := v.Connect(ctx, "example", id, conn, 24, 80); err != errInvalid {
		t.Fatal("password SSH reached a managed instance", err)
	}
	conn.Key = &LoginKey{}
	if _, err := v.Connect(ctx, "example", id, conn, 24, 80); err != errConflict {
		t.Fatal("key SSH reached a managed instance", err)
	}
}
