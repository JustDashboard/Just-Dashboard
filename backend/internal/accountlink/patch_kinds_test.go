package accountlink

import (
	"fmt"
	"testing"
	"time"
)

// packages.upgrade and host.reboot (hub-link-protocol.md 7.9.1) are the
// hub link's alone: the account link, which is given no kinds of its own,
// refuses them with their real arguments as kinds it does not run, however
// well the site signed them, and nothing reaches the machine.
func TestTheAccountLinkRefusesThePatchKinds(t *testing.T) {
	t.Parallel()
	for n, tc := range []struct {
		kind string
		args map[string]any
	}{
		{"packages.upgrade", map[string]any{"securityOnly": false}},
		{"host.reboot", map[string]any{"ifRequired": false}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			e := newEnv(t)
			st := e.link(ScopeMaintain)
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
