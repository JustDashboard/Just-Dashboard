package netsec

import (
	"errors"
	"strings"
	"testing"
)

// sshd keeps each PerSourcePenalties sub-key's first value across lines, and
// any sub-key turns penalties on over an earlier no (servconf.c, OpenSSH 9.8
// to 10.0). The old drop-in's line is folded by that rule: one that sets a
// sub-key no earlier line set is in force and moves as it is; moving it ahead
// of a line it disagrees with is refused; one whose every value is set
// earlier moves as a comment.
func TestTheFoldReadsPerSourcePenaltiesAsSSHDDoes(t *testing.T) {
	for _, tc := range []struct {
		name, site, old string
		refused         bool
		want            string
	}{
		{"a sub-key nobody else sets stays in force", "PerSourcePenalties crash:2m\n", "PerSourcePenalties authfail:10s\n",
			false, "\nPerSourcePenalties authfail:10s\n"},
		{"a sub-key it would now win is refused", "PerSourcePenalties crash:2m\n", "PerSourcePenalties crash:5m authfail:10s\n",
			true, ""},
		{"every value set earlier moves as a comment", "PerSourcePenalties crash:2m authfail:5s\n", "PerSourcePenalties crash:5m\n",
			false, "# PerSourcePenalties crash:5m  # not in force"},
		{"a no that a sub-key overrides moves as a comment", "PerSourcePenalties crash:2m\n", "PerSourcePenalties no\n",
			false, "# PerSourcePenalties no  # not in force"},
		{"the only switch stays", "MaxAuthTries 4\n", "PerSourcePenalties no\n",
			false, "\nPerSourcePenalties no\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := writeHost(t, map[string]string{
				"/etc/ssh/sshd_config":                          ubuntuMain,
				"/etc/ssh/sshd_config.d/50-site.conf":           tc.site,
				"/etc/ssh/sshd_config.d/99-just-dashboard.conf": tc.old,
			})
			stubSSHD(t, root, "")
			plan, err := New().PlanSSHSettings(t.Context(), map[string]string{"x11forwarding": "no"})
			if tc.refused {
				if !errors.Is(err, ErrSSHSideEffect) || !strings.Contains(strings.ToLower(err.Error()), "persourcepenalties") {
					t.Fatalf("err = %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains("\n"+plan.Content, tc.want) {
				t.Fatalf("content lacks %q:\n%s", tc.want, plan.Content)
			}
		})
	}
}

func TestPenaltiesAreDecidedSubKeyBySubKey(t *testing.T) {
	lines := func(values ...string) []sshValue {
		out := []sshValue{}
		for i, v := range values {
			out = append(out, sshValue{File: "f", Line: i + 1, Value: v})
		}
		return out
	}
	for _, tc := range []struct {
		values []string
		want   string
	}{
		{[]string{"no"}, "enabled=no"},
		{[]string{"no", "crash:2m"}, "enabled=yes; crash=2m"},
		{[]string{"authfail:5s", "crash:2m", "crash:3m authfail:9s"}, "enabled=yes; authfail=5s; crash=2m"},
		{[]string{"overflow:permissive max-sources4:64", "overflow:deny-all"}, "enabled=yes; max-sources4=64; overflow=permissive"},
		{[]string{"yes", "no"}, "enabled=yes"},
	} {
		if got := penaltiesDecided(lines(tc.values...)); got != tc.want {
			t.Errorf("%q = %q, want %q", tc.values, got, tc.want)
		}
	}
	// Two orders that keep the first line but swap the later ones are two
	// different penalties: a first-line reading saw them as one.
	a := penaltiesDecided(lines("authfail:5s", "crash:2m", "crash:3m"))
	b := penaltiesDecided(lines("authfail:5s", "crash:3m", "crash:2m"))
	if a == b {
		t.Fatalf("a reorder of later lines read the same: %q", a)
	}
}
