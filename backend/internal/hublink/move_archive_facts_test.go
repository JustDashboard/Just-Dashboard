package hublink

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

func TestMoveArchiveFactsAreBoundToLinkAndPair(t *testing.T) {
	a := MoveArchive{CommandID: "01JBNP65KQMEA7NCZBKGXQXS33", ArchiveID: "01JBNP65KQMEA7NCZBKGXQXS34",
		Sender: peerSender, Keeper: vectorServerID, JobID: 3, RunID: 8, Project: "shop", SHA256: strings.Repeat("a", 64)}
	jobs := backupJobsKey(func(context.Context) ([]BackupJobFact, error) {
		return []BackupJobFact{{ID: 3, Peer: vectorServerID, SourceJobID: 1, Target: "sftp", Encrypted: true, Archive: &a}}, nil
	})
	peers := backupPeersKey(&fakePeers{known: true, kept: []BackupPeerFact{{Sender: peerSender, User: "jdpeer-5b1f9a20", Archive: &a}}})
	test := func(k HeartbeatKey, own string, want bool) {
		t.Helper()
		v, ok, err := k.Read(t.Context(), accountlink.State{ServerID: own})
		raw, _ := json.Marshal(v)
		var entries []map[string]json.RawMessage
		if err != nil || !ok || json.Unmarshal(raw, &entries) != nil || len(entries) != 1 {
			t.Fatalf("facts = %s %v", raw, err)
		}
		got, has := entries[0]["archive"]
		expected, _ := json.Marshal(a)
		if has != want || (want && string(got) != string(expected)) {
			t.Fatalf("unexpected receipt in %s", raw)
		}
	}
	test(jobs, a.Sender, true)
	test(peers, a.Keeper, true)
	test(jobs, a.Keeper, false)
	test(peers, a.Sender, false)
	a.RunID = 1 << 53
	test(jobs, a.Sender, false)
	test(peers, a.Keeper, false)
	a.RunID = 8
	a.SHA256 = strings.Repeat("A", 64)
	test(peers, a.Keeper, false)
}
