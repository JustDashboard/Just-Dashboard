package hublink

import (
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// backup.key.recipient, backup.key.seal and project.restore on the wire
// (hub-link-protocol.md 7.10.6, 7.10.7): their arguments, their data, and
// what reaches the host. No key travels: the seal answers a recipient.

const (
	sealRecipient = "age1qyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqszqgpqyqs3290gq"
	sealPeer      = "7a0d3c1e-0000-4000-8000-000000000003"
)

func restoreArgs(sender, jobID, notBefore, template, name string) string {
	return `{"jobId":` + jobID + `,"name":"` + name + `","notBefore":` + notBefore + `,"sender":"` + sender + `","template":` + template + `}`
}

func TestTheMoveArgumentsAreChecked(t *testing.T) {
	template := quote(`{"id":"user-shop","name":"shop","version":"1.0.0"}`)
	cases := []struct {
		kind, args string
		ok         bool
	}{
		{KindBackupKeyRecipient, `{"sender":"` + sealPeer + `"}`, true},
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `"}`, true},
		// The hub names no recipient: the earlier shape is refused.
		{KindBackupKeySeal, `{"peer":"` + sealPeer + `","recipient":"` + sealRecipient + `"}`, false},
		{KindBackupKeySeal, `{}`, false},
		{KindBackupKeySeal, `{"peer":"../etc"}`, false},
		{KindProjectRestore, restoreArgs(sealPeer, "4", "1764850000", template, "shop"), true},
		{KindProjectRestore, restoreArgs(sealPeer, "9007199254740991", "9007199254740991", template, "shop"), true},
		{KindProjectRestore, restoreArgs(sealPeer, "0", "1764850000", template, "shop"), false},
		{KindProjectRestore, restoreArgs(sealPeer, "4", "0", template, "shop"), false},
		{KindProjectRestore, restoreArgs(sealPeer, "4", `"1764850000"`, template, "shop"), false},
		{KindProjectRestore, restoreArgs(sealPeer, "4", "1764850000", `"[1]"`, "shop"), false},
		{KindProjectRestore, restoreArgs(sealPeer, "4", "1764850000", quote(`{"a":"`+strings.Repeat("x", 48<<10)+`"}`), "shop"), false},
		{KindProjectRestore, restoreArgs(sealPeer, "4", "1764850000", template, "-shop"), false},
		{KindProjectRestore, restoreArgs("x", "4", "1764850000", template, "shop"), false},
		// The earlier shape, with a sealed key and project, is refused.
		{KindProjectRestore, `{"project":"shop","sealed":"x","sender":"` + sealPeer + `","template":` + template + `}`, false},
		{KindProjectRestore, strings.TrimSuffix(restoreArgs(sealPeer, "4", "1764850000", template, "shop"), "}") + `,"sealed":"x"}`, false},
	}
	f := &fakeApps{sealed: sealRecipient}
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
	if len(calls) != 4 || calls[0].Method != "TransferRecipient" || calls[1].Method != "SealArchiveKey" ||
		calls[2].Method != "StartRestore" {
		t.Fatalf("calls = %+v", calls)
	}
	if calls[0].Args[0] != sealPeer || calls[1].Args[0].(SealArgs).Peer != sealPeer {
		t.Fatalf("recipient and seal args = %+v %+v", calls[0].Args, calls[1].Args)
	}
	a := calls[2].Args[0].(RestoreArgs)
	if a.Sender != sealPeer || a.JobID != 4 || a.NotBefore != 1764850000 || a.Name != "shop" ||
		a.Template != `{"id":"user-shop","name":"shop","version":"1.0.0"}` {
		t.Fatalf("restore args = %+v", a)
	}
	if b := calls[3].Args[0].(RestoreArgs); b.JobID != 1<<53-1 || b.NotBefore != 1<<53-1 {
		t.Fatalf("largest restore args = %+v", b)
	}
}

func TestTheSealAnswersTheRecipientAndTheRestoreAJob(t *testing.T) {
	f := &fakeApps{sealed: sealRecipient}
	e := newAppsEnv(t, f, accountlink.ScopeMaintain)
	res := send(t, e, ulid(1), KindBackupKeySeal, `{"peer":"`+sealPeer+`"}`)
	if res.Status != "succeeded" || string(res.Data) != `{"recipient":"`+sealRecipient+`"}` {
		t.Fatalf("seal = %+v (%s)", res, res.Data)
	}
	template := quote(`{"id":"user-shop","name":"shop","version":"1.0.0"}`)
	res = send(t, e, ulid(2), KindProjectRestore, restoreArgs(sealPeer, "4", "1764850000", template, "shop"))
	if res.Status != "succeeded" || string(res.Data) != `{"job":true}` ||
		res.Output != "restoring shop from the backups this server keeps for "+sealPeer {
		t.Fatalf("restore = %+v (%s)", res, res.Data)
	}
	// A refusal of the host's reaches the hub with its word.
	f.err = accountlink.RefuseWith(accountlink.ReasonNotFound, "The final backup has not arrived yet")
	res = send(t, e, ulid(3), KindProjectRestore, restoreArgs(sealPeer, "4", "1764850000", template, "shop"))
	if res.Status != "refused" || string(res.Data) != `{"reason":"not_found"}` || !strings.Contains(res.Error, "The final backup has not arrived yet") {
		t.Fatalf("refused restore = %+v (%s)", res, res.Data)
	}
	// The three need the maintain scope.
	low := newAppsEnv(t, &fakeApps{}, accountlink.ScopeOperate)
	for i, kind := range []string{KindBackupKeyRecipient, KindBackupKeySeal, KindProjectRestore} {
		res := send(t, low, ulid(10+i), kind, `{}`)
		if res.Status != "refused" || len(res.Data) != 0 {
			t.Errorf("%s at operate: %+v (%s)", kind, res, res.Data)
		}
	}
	// The audit names the keeper of a seal and the name of a restore.
	targets := map[string]string{}
	for _, row := range e.auditRows("hub.command.") {
		targets[row.Action] = row.Target
	}
	if targets["hub.command.backup.key.seal"] != sealPeer || targets["hub.command.project.restore"] != "shop" {
		t.Fatalf("audit targets = %v", targets)
	}
}
