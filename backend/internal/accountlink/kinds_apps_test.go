package accountlink

import (
	"fmt"
	"testing"
	"time"
)

// The kinds of hub 0.8 (hub-link-protocol.md 7.10) are the hub link's alone:
// signed correctly by just-dashboard.com's own key, each is refused by the
// account link as a kind it does not run, and nothing reaches the machine.
func TestTheAppsKindsAreNotOnesTheAccountLinkRuns(t *testing.T) {
	t.Parallel()
	for n, tc := range []struct {
		kind string
		args map[string]any
	}{
		{"project.export", map[string]any{"project": "shop", "environment": "Production"}},
		{"project.import", map[string]any{"template": "{}", "name": "shop"}},
		{"project.stop", map[string]any{"project": "shop"}},
		{"backup.key.recipient", map[string]any{}},
		{"backup.key.seal", map[string]any{"recipient": "age1l4ruswkt3t5vxz4f88e9a7pxv9zyxernf7xsr2k5vfrgkp9th4esxcqjfc", "peer": "7a0d3c1e-0000-4000-8000-000000000003"}},
		{"project.restore", map[string]any{"sender": "7a0d3c1e-0000-4000-8000-000000000003", "project": "shop", "template": "{}", "sealed": "-----BEGIN AGE ENCRYPTED FILE-----\n"}},
		{"deploy.blueprint", map[string]any{"blueprint": "postgresql", "version": "1.0.0", "name": "db", "inputs": map[string]any{}}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			e := newEnv(t)
			st := e.link(ScopeMaintain)
			if e.svc.HasKind(tc.kind) {
				t.Fatalf("the account link runs %s", tc.kind)
			}
			cmd := e.site.signedCommand(e.site.key, vectorKid, st.ServerID, ulid(n+1), tc.kind, tc.args, e.clock().Add(10*time.Minute))
			e.svc.process(t.Context(), st, cmd)
			if calls := e.host.called(); len(calls) != 0 {
				t.Fatalf("a refused command reached the machine: %+v", calls)
			}
			res, ok := e.site.result(cmd.ID)
			want := fmt.Sprintf("the kind %q is not one this dashboard runs", tc.kind)
			if !ok || res.Status != resultRefused || res.Error != want || len(res.Data) != 0 {
				t.Fatalf("site was told %+v (reported %v), want refused %q with no data", res, ok, want)
			}
		})
	}
}
