package backups

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"net/netip"
	"strings"
	"testing"

	"golang.org/x/crypto/ssh"
)

const fixtureKeeper = "7a0d3c1e-0000-4000-8000-000000000003"

func withLookup(t *testing.T, answers map[string][]string) {
	t.Helper()
	old := lookupNetIP
	lookupNetIP = func(_ context.Context, host string) ([]netip.Addr, error) {
		raw, ok := answers[host]
		if !ok {
			return nil, errors.New("no such host")
		}
		out := []netip.Addr{}
		for _, a := range raw {
			out = append(out, netip.MustParseAddr(a))
		}
		return out, nil
	}
	t.Cleanup(func() { lookupNetIP = old })
}

func TestAPartnerIsOnlyEverReachedOnTheTailnet(t *testing.T) {
	withLookup(t, map[string][]string{
		"keeper.tail1234.ts.net": {"fd7a:115c:a1e0::12", "100.101.1.2"},
		"v6only.tail1234.ts.net": {"fd7a:115c:a1e0::13"},
		"mixed.example.test":     {"100.101.1.2", "203.0.113.9"},
		"public.example.test":    {"203.0.113.9"},
		"other-v6.example.test":  {"2001:db8::1"},
	})
	for host, want := range map[string]string{
		"100.101.1.2":            "100.101.1.2",
		"100.64.0.1":             "100.64.0.1",
		"100.127.255.254":        "100.127.255.254",
		"keeper.tail1234.ts.net": "100.101.1.2",
		"v6only.tail1234.ts.net": "fd7a:115c:a1e0::13",
	} {
		got, err := PartnerAddress(t.Context(), host)
		if err != nil || got.String() != want {
			t.Errorf("%s = %v %v, want %s", host, got, err, want)
		}
	}
	for _, host := range []string{
		"100.128.0.1", "100.63.255.255", "203.0.113.9", "127.0.0.1", "10.0.0.1", "fd7a:115c:a1e0::12",
		"mixed.example.test", "public.example.test", "other-v6.example.test", "nowhere.example.test", "",
	} {
		if _, err := PartnerAddress(t.Context(), host); !errors.Is(err, ErrNotTailnet) {
			t.Errorf("%s = %v, want refused", host, err)
		}
	}
}

// clientKey is a private key as a sender's sealed key would be, in PEM.
func clientKey(t *testing.T) (ssh.Signer, string) {
	t.Helper()
	_, private, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(private, "")
	if err != nil {
		t.Fatal(err)
	}
	signer, _ := ssh.NewSignerFromKey(private)
	return signer, string(pem.EncodeToMemory(block))
}

func partnerFixture(t *testing.T) (*Store, *Job, *Job) {
	t.Helper()
	s, source := jobUpdateFixture(t)
	_, private := clientKey(t)
	host := testHostSigner(t)
	job, err := s.Create(t.Context(), &Job{
		Name: "nightly on keeper", Sources: source.Sources, Schedule: source.Schedule, Retention: 3, Enabled: true,
		TargetKind: TargetSFTP, Encrypt: true,
		Target: TargetConfig{Host: "100.101.1.2", Port: 22, Username: "jdpeer-7a0d3c1e", Path: "/backups",
			HostKey: string(ssh.MarshalAuthorizedKey(host.PublicKey()))},
		Peer: fixtureKeeper, SourceJobID: source.ID, PeerName: "keeper",
	}, &TargetSecrets{PrivateKey: private})
	if err != nil {
		t.Fatal(err)
	}
	return s, source, job
}

func TestAPartnerJobKeepsItsPeerItsPinAndAlwaysEncrypts(t *testing.T) {
	s, source, job := partnerFixture(t)
	if job.Peer != fixtureKeeper || job.SourceJobID != source.ID || job.PeerName != "keeper" || !job.Encrypt {
		t.Fatalf("partner job = %+v", job)
	}
	if job.Target.HostKeyFingerprint == "" {
		t.Fatal("the host key was not pinned from the start")
	}
	refused := map[string]struct {
		edit func(j *Job)
		want error
	}{
		"encryption off": {func(j *Job) { j.Encrypt = false }, ErrPartnerEncryption},
		"forget the key": {func(j *Job) { j.ForgetHostKey = true }, ErrPartnerPin},
		"public address": {func(j *Job) { j.Target.Host = "203.0.113.9" }, ErrNotTailnet},
		"another kind":   {func(j *Job) { j.TargetKind, j.Target = TargetS3, TargetConfig{Bucket: "b"} }, nil},
	}
	for name, tc := range refused {
		edit := *job
		tc.edit(&edit)
		_, err := s.Update(t.Context(), job.ID, &edit, &TargetSecrets{AccessKeyID: "a", SecretAccessKey: "b"})
		if err == nil || (tc.want != nil && !errors.Is(err, tc.want)) {
			t.Errorf("%s = %v, want %v", name, err, tc.want)
		}
	}
	// Making a partner job without its keeper's key is refused too.
	_, private := clientKey(t)
	if _, err := s.Create(t.Context(), &Job{
		Name: "unpinned", Sources: source.Sources, Schedule: source.Schedule, Retention: 1,
		TargetKind: TargetSFTP, Encrypt: true, Target: TargetConfig{Host: "100.101.1.2", Port: 22, Username: "jdpeer-x", Path: "/backups"},
		Peer: fixtureKeeper, SourceJobID: source.ID,
	}, &TargetSecrets{PrivateKey: private}); !errors.Is(err, ErrPartnerPin) {
		t.Fatalf("unpinned = %v", err)
	}
	// An edit that keeps it what it is goes through, and it stays a partner:
	// the request cannot clear or move its peer fields.
	renamed := *job
	renamed.Name, renamed.Retention, renamed.Peer, renamed.SourceJobID = "renamed", 9, "", 0
	saved, err := s.Update(t.Context(), job.ID, &renamed, nil)
	if err != nil || saved.Peer != job.Peer || saved.SourceJobID != job.SourceJobID || saved.Retention != 9 || !saved.Encrypt {
		t.Fatalf("edit = %+v %v", saved, err)
	}
	found, err := s.PartnerJob(t.Context(), job.Peer, job.SourceJobID)
	if err != nil || found.ID != job.ID {
		t.Fatalf("partner job = %+v %v", found, err)
	}
	if _, err := s.PartnerJob(t.Context(), job.Peer, job.SourceJobID+100); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing = %v", err)
	}
	all, err := s.PartnerJobs(t.Context(), job.Peer)
	if err != nil || len(all) != 1 || all[0].ID != job.ID {
		t.Fatalf("partner jobs = %v %v", all, err)
	}
	peers, err := s.Peers(t.Context())
	if err != nil || len(peers) != 1 || peers[0] != job.Peer {
		t.Fatalf("peers = %v %v", peers, err)
	}
	moved := job.Target
	moved.Host = "100.101.9.9"
	retargeted, err := s.RetargetPartner(t.Context(), job.ID, moved, nil, "keeper-2")
	if err != nil || retargeted.Target.Host != "100.101.9.9" || retargeted.PeerName != "keeper-2" || retargeted.Name != "renamed" || retargeted.Target.HostKeyFingerprint != job.Target.HostKeyFingerprint {
		t.Fatalf("retarget = %+v %v", retargeted, err)
	}
	if _, err := s.RetargetPartner(t.Context(), source.ID, moved, nil, "x"); err == nil {
		t.Fatal("a job that is no partner was retargeted")
	}
}

func TestAPartnerJobOffTheTailnetIsNeverDialled(t *testing.T) {
	signer, private := clientKey(t)
	host := testHostSigner(t)
	server := newTestSFTPServer(t, host, signer.PublicKey())
	job := server.job(t)
	job.Target.HostKey = strings.TrimSpace(string(ssh.MarshalAuthorizedKey(host.PublicKey())))
	job.Peer, job.SourceJobID, job.Encrypt = fixtureKeeper, 1, true
	if err := TestTarget(t.Context(), job, &TargetSecrets{PrivateKey: private}, nil); !errors.Is(err, ErrNotTailnet) {
		t.Fatalf("dial = %v", err)
	}
	server.mu.Lock()
	logins := server.logins
	server.mu.Unlock()
	if logins != 0 {
		t.Fatal("the loopback server was reached")
	}
	// The same job that is no partner reaches it, so the refusal is the rule.
	job.Peer = ""
	if err := TestTarget(t.Context(), job, &TargetSecrets{PrivateKey: private}, nil); err != nil {
		t.Fatal(err)
	}
}

// A row changed behind the store's back still never sends plain archives.
func TestAnUnencryptedPartnerJobNeverRuns(t *testing.T) {
	s, _, job := partnerFixture(t)
	if _, err := s.st.DB.ExecContext(t.Context(), `UPDATE backup_jobs SET encrypt = 0 WHERE id = ?`, job.ID); err != nil {
		t.Fatal(err)
	}
	runner := NewRunner(s, t.TempDir(), nil)
	if _, err := runner.Execute(t.Context(), job.ID, "manual"); !errors.Is(err, ErrPartnerEncryption) {
		t.Fatalf("execute = %v", err)
	}
	if runs, _ := s.Runs(t.Context(), job.ID, 5); len(runs) != 0 {
		t.Fatal("a run was started")
	}
}

// A pairing's jobs go all together or not at all: one running job keeps every
// one of them, and once they are gone no run can start for any.
func TestAPairingsJobsAreDeletedTogetherOrNotAtAll(t *testing.T) {
	s, source, first := partnerFixture(t)
	second := *first
	second.ID, second.Name = 0, "weekly on keeper"
	made, err := s.Create(t.Context(), &second, &TargetSecrets{Password: "unused"})
	if err != nil {
		t.Fatal(err)
	}
	running, err := s.StartRun(t.Context(), made.ID, "manual")
	if err != nil {
		t.Fatal(err)
	}
	var busy *PartnerBusyError
	if _, err := s.DeletePartnerJobs(t.Context(), fixtureKeeper); !errors.As(err, &busy) || busy.Job != made.Name {
		t.Fatalf("delete while one runs = %v", err)
	}
	for _, id := range []int64{first.ID, made.ID} {
		if _, err := s.Get(t.Context(), id); err != nil {
			t.Fatalf("a refused removal deleted job %d: %v", id, err)
		}
	}
	if err := s.FinishRun(t.Context(), running, StatusFailed, "", 0, "stopped by the test"); err != nil {
		t.Fatal(err)
	}
	deleted, err := s.DeletePartnerJobs(t.Context(), fixtureKeeper)
	if err != nil || len(deleted) != 2 || deleted[0].ID != first.ID || deleted[1].ID != made.ID {
		t.Fatalf("delete = %+v %v", deleted, err)
	}
	if _, err := s.StartRun(t.Context(), first.ID, "manual"); err == nil {
		t.Fatal("a run started for a deleted partner job")
	}
	if _, err := s.Get(t.Context(), source.ID); err != nil {
		t.Fatalf("the source job went with its copies: %v", err)
	}
	if deleted, err := s.DeletePartnerJobs(t.Context(), fixtureKeeper); err != nil || len(deleted) != 0 {
		t.Fatalf("again = %+v %v", deleted, err)
	}
}
