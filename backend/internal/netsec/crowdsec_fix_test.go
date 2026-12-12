package netsec

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// cscliJobs stands a transcript behind runLong for the fix jobs.
func cscliJobs(t *testing.T, fail map[string]bool, after func(string)) *[]string {
	t.Helper()
	var mu sync.Mutex
	var calls []string
	prev := runLong
	runLong = func(_ context.Context, _ time.Duration, name string, args ...string) (string, error) {
		call := strings.TrimSpace(name + " " + strings.Join(args, " "))
		mu.Lock()
		calls = append(calls, call)
		mu.Unlock()
		if after != nil {
			after(call)
		}
		for prefix := range fail {
			if strings.HasPrefix(call, prefix) {
				return call + " said no", errors.New("exit status 1")
			}
		}
		return "", nil
	}
	t.Cleanup(func() { runLong = prev })
	return &calls
}

// crowdsecFixConfig writes a config.yaml naming an acquisition directory, as
// Debian's 1.4.6 does, without making the directory: Debian ships none.
func crowdsecFixConfig(t *testing.T, dir string) {
	t.Helper()
	body := "crowdsec_service:\n  acquisition_path: " + filepath.Join(crowdsecConfigDir, "acquis.yaml") + "\n"
	if dir != "" {
		body += "  acquisition_dir: " + dir + "\n"
	}
	if err := os.WriteFile(filepath.Join(crowdsecConfigDir, "config.yaml"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestReadCrowdSecLogInstallsWritesTestsAndReloads(t *testing.T) {
	h := newCscliHost(t, true)
	crowdsecFixConfig(t, filepath.Join(crowdsecConfigDir, "acquis.d"))
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	if err := os.MkdirAll(filepath.Join(crowdsecLogRoot, "var/log/nginx"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(crowdsecLogRoot, "var/log/nginx/access.log"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	calls := cscliJobs(t, nil, nil)
	if err := New().ReadCrowdSecLog(t.Context(), "nginx", &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(*calls, "\n") != "cscli collections install crowdsecurity/nginx\ncrowdsec -t\nsystemctl reload crowdsec" {
		t.Fatalf("calls = %q", *calls)
	}
	written, err := os.ReadFile(filepath.Join(crowdsecConfigDir, "acquis.d", "just-dashboard-nginx.yaml"))
	if err != nil || !strings.Contains(string(written), "  - /var/log/nginx/access.log\n") || !strings.Contains(string(written), "type: nginx") {
		t.Fatalf("written = %q, %v", written, err)
	}
	// Read and parsed now: nothing more to do, and nothing is run.
	h.replies["cscli hub list"] = strings.Replace(testdata(t, "crowdsec-v1.6.4-hub.txt"), `"collections": [`, `"collections": [{"name": "crowdsecurity/nginx", "status": "enabled"},`, 1)
	*calls = nil
	out := &recordingLines{}
	if err := New().ReadCrowdSecLog(t.Context(), "nginx", out); err != nil || len(*calls) != 0 || !strings.Contains(strings.Join(out.status, " "), "already reads") {
		t.Fatalf("again: %v %q %q", err, *calls, out.status)
	}
}

func TestReadCrowdSecLogRemovesARejectedFile(t *testing.T) {
	h := newCscliHost(t, true)
	crowdsecFixConfig(t, filepath.Join(crowdsecConfigDir, "acquis.d"))
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	// sshd with no auth.log on disk: the journal.
	calls := cscliJobs(t, map[string]bool{"crowdsec -t": true}, nil)
	err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{})
	if err == nil || !strings.Contains(err.Error(), "was removed") {
		t.Fatalf("err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(crowdsecConfigDir, "acquis.d", "just-dashboard-sshd.yaml")); !os.IsNotExist(err) {
		t.Fatalf("the rejected file stayed: %v", err)
	}
	if strings.Join(*calls, "\n") != "crowdsec -t" {
		t.Fatalf("calls = %q", *calls)
	}
	if err := New().ReadCrowdSecLog(t.Context(), "postfix", &recordingLines{}); !errors.Is(err, ErrUnknownLogService) {
		t.Fatalf("postfix = %v", err)
	}
}

// The file goes where config.yaml says the engine reads, and nowhere else: a
// configuration naming no acquisition directory, or one that cannot be read,
// is refused before anything is written, because crowdsec -t passes on a
// file it never opens and the job would report a log read that is not.
func TestReadCrowdSecLogWritesWhereTheEngineReads(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	h.replies["cscli hub list"] = testdata(t, "crowdsec-v1.6.4-hub.txt")
	// No config.yaml: where it reads is not known.
	calls := cscliJobs(t, nil, nil)
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err == nil || !strings.Contains(err.Error(), "could not be read") || len(*calls) != 0 {
		t.Fatalf("unknown configuration: %v %q", err, *calls)
	}
	// A configuration with no acquisition_dir reads only acquis.yaml.
	crowdsecFixConfig(t, "")
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err == nil || !strings.Contains(err.Error(), "no acquisition_dir") || len(*calls) != 0 {
		t.Fatalf("no directory: %v %q", err, *calls)
	}
	if entries, _ := os.ReadDir(crowdsecConfigDir); len(entries) != 1 {
		t.Fatalf("something was written: %v", entries)
	}
	// A directory of its own, elsewhere, made where it is named and read back
	// with a .yml beside it.
	elsewhere := filepath.Join(t.TempDir(), "acquisition")
	crowdsecFixConfig(t, elsewhere)
	if err := New().ReadCrowdSecLog(t.Context(), "sshd", &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(elsewhere, "just-dashboard-sshd.yaml")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(elsewhere, "caddy.yml"), []byte("filenames:\n  - /var/log/caddy/access.log\nlabels:\n  type: caddy\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	acq := readCrowdSecAcquisition(nil)
	if len(acq) != 2 || acq[0].Type != "caddy" || acq[1].Source != "journalctl" {
		t.Fatalf("acquisition = %+v", acq)
	}
}

func TestAcquisitionForJournal(t *testing.T) {
	got := acquisitionFor(crowdsecLogCandidates[0], "the journal (ssh.service or sshd.service)")
	want := "source: journalctl\njournalctl_filter:\n  - _SYSTEMD_UNIT=ssh.service\n  - _SYSTEMD_UNIT=sshd.service\nlabels:\n  type: syslog\n"
	if !strings.HasSuffix(got, want) {
		t.Fatalf("got %q", got)
	}
}

func TestUpgradeCrowdSecHub(t *testing.T) {
	h := newCscliHost(t, true)
	h.replies["systemctl is-active crowdsec"] = "active\n"
	calls := cscliJobs(t, nil, nil)
	if err := New().UpgradeCrowdSecHub(t.Context(), &recordingLines{}); err != nil {
		t.Fatal(err)
	}
	if strings.Join(*calls, "\n") != "cscli hub update\ncscli hub upgrade\nsystemctl reload crowdsec" {
		t.Fatalf("calls = %q", *calls)
	}
	failing := cscliJobs(t, map[string]bool{"cscli hub update": true}, nil)
	if err := New().UpgradeCrowdSecHub(t.Context(), &recordingLines{}); err == nil || len(*failing) != 1 {
		t.Fatalf("a failed index fetch went on: %v %q", err, *failing)
	}
}
