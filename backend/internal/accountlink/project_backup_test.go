package accountlink

import (
	"context"
	"testing"
	"time"
)

type projectBackupGrants map[string]bool

func (g projectBackupGrants) On(_ context.Context, name string) (bool, error) { return g[name], nil }
func (g projectBackupGrants) Words(name string) string                        { return name }

type projectBackupHost struct {
	*fakeHost
	server, command, project string
	job                      int64
}

func (h *projectBackupHost) RunHubProjectBackup(_ context.Context, _ string, job int64, server, command, project string) (string, error) {
	h.job, h.server, h.command, h.project = job, server, command, project
	return "started", nil
}

func TestProjectBackupRequiresVerifiedHubAndBothGrants(t *testing.T) {
	e := newEnv(t)
	st := e.link(ScopeOperate)
	ctx := t.Context()
	host := &projectBackupHost{fakeHost: e.host}
	e.svc.host = host
	grants := projectBackupGrants{}
	e.svc.capabilities = grants
	cmd := func(n int, args map[string]any) Command {
		return e.site.signedCommand(e.site.key, vectorKid, st.ServerID, ulid(n), KindBackupRun, args, e.clock().Add(time.Minute))
	}
	ask := map[string]any{"project": "shop", "jobId": 3}
	if _, _, err := e.svc.verify(ctx, st, cmd(1, ask), e.clock()); err == nil {
		t.Fatal("accepted a project on the public account link")
	}
	e.svc.p.ActorPrefix = "hub:"
	for i, grant := range []string{"apps.transfer", "backups.partner"} {
		if _, _, err := e.svc.verify(ctx, st, cmd(i+2, ask), e.clock()); err == nil {
			t.Fatal("ran without both grants")
		}
		grants[grant] = true
	}
	for i, bad := range []map[string]any{
		{"project": "../shop", "jobId": 3}, {"project": false, "jobId": 3}, {"jobId": 0, "project": "shop"},
		{"jobId": 1, "project": "shop", "extra": true}, {"project": "shop"},
	} {
		if _, _, err := e.svc.verify(ctx, st, cmd(i+4, bad), e.clock()); err == nil {
			t.Fatalf("accepted %v", bad)
		}
	}
	c := cmd(10, ask)
	args, _, err := e.svc.verify(ctx, st, c, e.clock())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.svc.execute(ctx, c, args, st); err != nil || host.project != "shop" || host.job != 3 || host.command != c.ID || host.server != st.ServerID {
		t.Fatalf("verified call = %+v %v", host, err)
	}
	if _, claim, err := e.svc.verify(ctx, st, c, e.clock()); err == nil || claim != seenBefore {
		t.Fatal("duplicate delivery was not refused")
	}
}
