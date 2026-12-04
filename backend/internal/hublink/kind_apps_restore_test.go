package hublink

import (
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backup.key.seal and project.restore on the wire (hub-link-protocol.md
// 7.10.6, 7.10.7): their arguments, their data, and what reaches the host.

const (
	sealRecipient = "age1l4ruswkt3t5vxz4f88e9a7pxv9zyxernf7xsr2k5vfrgkp9th4esxcqjfc"
	sealPeer      = "7a0d3c1e-0000-4000-8000-000000000003"
	sealedFile    = "-----BEGIN AGE ENCRYPTED FILE-----\nYWdl\n-----END AGE ENCRYPTED FILE-----\n"
)

func TestTheSealAndRestoreArgumentsAreChecked(t *testing.T) {
	template := quote(`{"id":"user-shop","name":"shop","version":"1.0.0"}`)
	good := `{"project":"shop","sealed":` + quote(sealedFile) + `,"sender":"` + sealPeer + `","template":` + template + `}`
	cases := []struct {
		kind, args string
		ok         bool
	}{
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `","recipient":"` + sealRecipient + `"}`, true},
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `"}`, false},
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `","recipient":"` + sealRecipient + `","x":1}`, false},
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `","recipient":"age1short"}`, false},
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `","recipient":"AGE-SECRET-KEY-1QQQ"}`, false},
		{KindBackupKeySeal, `{"peer":"../etc","recipient":"` + sealRecipient + `"}`, false},
		{KindProjectRestore, good, true},
		{KindProjectRestore, `{"project":"shop","sealed":"not armored","sender":"` + sealPeer + `","template":` + template + `}`, false},
		{KindProjectRestore, `{"project":"shop","sealed":` + quote(sealedFile+strings.Repeat("A", maxSealedArg)) + `,"sender":"` + sealPeer + `","template":` + template + `}`, false},
		{KindProjectRestore, `{"project":"shop","sealed":` + quote(sealedFile) + `,"sender":"` + sealPeer + `","template":"[1]"}`, false},
		{KindProjectRestore, `{"project":"-shop","sealed":` + quote(sealedFile) + `,"sender":"` + sealPeer + `","template":` + template + `}`, false},
		{KindProjectRestore, `{"project":"shop","sealed":` + quote(sealedFile) + `,"sender":"x","template":` + template + `}`, false},
		{KindProjectRestore, `{"project":"shop","sealed":` + quote(sealedFile) + `,"template":` + template + `}`, false},
	}
	f := &fakeApps{sealed: sealedFile}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	for i, tc := range cases {
		res := send(t, e, ulid(i+1), tc.kind, tc.args)
		if tc.ok && res.Status != "succeeded" {
			t.Errorf("%s %s: %+v (%s)", tc.kind, tc.args, res, res.Data)
		}
		if !tc.ok && (res.Status != "refused" || string(res.Data) != `{"reason":"invalid"}`) {
			t.Errorf("%s %s: %+v (%s), want refused with invalid", tc.kind, tc.args, res, res.Data)
		}
	}
	calls := f.called()
	if len(calls) != 2 || calls[0].Method != "SealArchiveKey" || calls[1].Method != "StartRestore" {
		t.Fatalf("calls = %+v", calls)
	}
	if a := calls[1].Args[0].(RestoreArgs); a.Sender != sealPeer || a.Project != "shop" || a.Sealed != sealedFile {
		t.Fatalf("restore args = %+v", a)
	}
}

func TestTheSealAnswersTheSealedFileAndTheRestoreAJob(t *testing.T) {
	f := &fakeApps{sealed: sealedFile}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	res := send(t, e, ulid(1), KindBackupKeySeal, `{"peer":"`+sealPeer+`","recipient":"`+sealRecipient+`"}`)
	if res.Status != "succeeded" || string(res.Data) != `{"sealed":`+quote(sealedFile)+`}` {
		t.Fatalf("seal = %+v (%s)", res, res.Data)
	}
	template := quote(`{"id":"user-shop","name":"shop","version":"1.0.0"}`)
	res = send(t, e, ulid(2), KindProjectRestore,
		`{"project":"shop","sealed":`+quote(sealedFile)+`,"sender":"`+sealPeer+`","template":`+template+`}`)
	if res.Status != "succeeded" || string(res.Data) != `{"job":true}` ||
		res.Output != "restoring shop from the backups this server keeps for "+sealPeer {
		t.Fatalf("restore = %+v (%s)", res, res.Data)
	}
	// A refusal of the host's reaches the hub with its word.
	f.err = accountlink.RefuseWith(accountlink.ReasonNotFound, "this server keeps no backups for %s", sealPeer)
	res = send(t, e, ulid(3), KindProjectRestore,
		`{"project":"shop","sealed":`+quote(sealedFile)+`,"sender":"`+sealPeer+`","template":`+template+`}`)
	if res.Status != "refused" || string(res.Data) != `{"reason":"not_found"}` {
		t.Fatalf("refused restore = %+v (%s)", res, res.Data)
	}
	// Both need the maintain scope.
	low := newAppsEnv(t, &fakeApps{}, accountlink.ScopeOperate)
	for i, kind := range []string{KindBackupKeySeal, KindProjectRestore} {
		res := send(t, low, ulid(10+i), kind, `{}`)
		if res.Status != "refused" || len(res.Data) != 0 {
			t.Errorf("%s at operate: %+v (%s)", kind, res, res.Data)
		}
	}
}
