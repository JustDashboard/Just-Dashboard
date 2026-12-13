package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
)

// 0.9.21 is the last release that reads only 99-; whatever number the next
// release takes, it compares newer. A version that cannot be read is treated
// as one that would not read 00-.
func TestOnlyAnOlderVersionTakesTheDropInBack(t *testing.T) {
	for target, older := range map[string]bool{
		"0.9.21": true, "jd 0.9.21": true, "0.9.21+0e611c134": true, "v0.9.2": true, "0.8.7": true,
		"": true, "jd": true, "unknown": true,
		"0.9.22": false, "0.9.30": false, "0.10": false, "jd 1.0+abc": false,
	} {
		if got := readsOnlyLegacyDropIn(target); got != older {
			t.Errorf("%q: older = %v", target, got)
		}
	}
}

func fakeDowngrade(t *testing.T, plan *netsec.SSHDowngradePlan, applyErr error) (sshDowngradeSteps, *int) {
	t.Helper()
	applied := 0
	return sshDowngradeSteps{
		journal: filepath.Join(t.TempDir(), "network"),
		plan:    func() (*netsec.SSHDowngradePlan, error) { return plan, nil },
		apply: func(context.Context, *netsec.SSHDowngradePlan) error {
			applied++
			return applyErr
		},
	}, &applied
}

func TestTheRollbackStepChecksThenMoves(t *testing.T) {
	plan := &netsec.SSHDowngradePlan{From: "/etc/ssh/sshd_config.d/00-just-dashboard.conf", To: "/etc/ssh/sshd_config.d/99-just-dashboard.conf"}
	steps, applied := fakeDowngrade(t, plan, nil)
	var out, errOut bytes.Buffer

	if code := sshDowngrade(t.Context(), steps, []string{"--check", "jd 0.9.21"}, &out, &errOut); code != 0 || *applied != 0 ||
		!strings.Contains(out.String(), "back into /etc/ssh/sshd_config.d/99-just-dashboard.conf, the file 0.9.21 reads") {
		t.Fatalf("check: code=%d applied=%d out=%q err=%q", code, *applied, out.String(), errOut.String())
	}
	out.Reset()
	if code := sshDowngrade(t.Context(), steps, []string{"0.9.21"}, &out, &errOut); code != 0 || *applied != 1 || !strings.Contains(out.String(), "Moved") {
		t.Fatalf("move: code=%d applied=%d out=%q", code, *applied, out.String())
	}
	// A newer version reads 00- itself: nothing is checked or moved.
	out.Reset()
	if code := sshDowngrade(t.Context(), steps, []string{"0.9.30"}, &out, &errOut); code != 0 || *applied != 1 || out.Len() != 0 {
		t.Fatalf("newer: code=%d applied=%d out=%q", code, *applied, out.String())
	}
	if code := sshDowngrade(t.Context(), steps, nil, &out, &errOut); code != 2 {
		t.Fatalf("no version: code=%d", code)
	}
}

func TestTheRollbackStepRefusesWhenTheMoveFails(t *testing.T) {
	plan := &netsec.SSHDowngradePlan{From: "a", To: "b"}
	steps, _ := fakeDowngrade(t, plan, errors.New("sshd rejected the configuration"))
	var out, errOut bytes.Buffer
	if code := sshDowngrade(t.Context(), steps, []string{"0.9.21"}, &out, &errOut); code != 1 || !strings.Contains(errOut.String(), "sshd rejected") {
		t.Fatalf("code=%d err=%q", code, errOut.String())
	}
}

// An unsettled SSH change refuses the check and the move alike, before the
// plan is even made.
func TestTheRollbackStepRefusesWhileAnSSHChangeIsOpen(t *testing.T) {
	steps, applied := fakeDowngrade(t, &netsec.SSHDowngradePlan{From: "a", To: "b"}, nil)
	if err := os.MkdirAll(steps.journal, 0o755); err != nil {
		t.Fatal(err)
	}
	journal := `{"id":"abc","phase":"begun","generation":"` + strings.Repeat("a", 64) + `","subsystem":"sshd","paths":{"dir":"` + steps.journal + `"},"files":null,"commands":null}`
	if err := os.WriteFile(filepath.Join(steps.journal, "change.json"), []byte(journal), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{{"--check", "0.9.21"}, {"0.9.21"}} {
		var out, errOut bytes.Buffer
		if code := sshDowngrade(t.Context(), steps, args, &out, &errOut); code != 1 || *applied != 0 ||
			!strings.Contains(errOut.String(), "is being applied") {
			t.Fatalf("%v: code=%d err=%q", args, code, errOut.String())
		}
	}
}
