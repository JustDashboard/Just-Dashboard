package tailnetshare

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

// fakeTailnet is tailscale serve as a map of port to target: a loopback
// upstream, or 0 for something the dashboard did not put there.
type fakeTailnet struct {
	status     Status
	served     map[int]int
	publishErr error
	calls      []string
}

func (f *fakeTailnet) Status(context.Context) Status { return f.status }

func (f *fakeTailnet) Publish(_ context.Context, port, upstream, previous int) (string, error) {
	f.calls = append(f.calls, fmt.Sprintf("publish %d->%d", port, upstream))
	if f.publishErr != nil {
		return "", f.publishErr
	}
	if current, ok := f.served[port]; ok && current != upstream && current != previous {
		return "", errors.New("taken")
	}
	f.served[port] = upstream
	return fmt.Sprintf("https://node.tail.ts.net:%d", port), nil
}

func (f *fakeTailnet) Withdraw(_ context.Context, port int) error {
	f.calls = append(f.calls, fmt.Sprintf("withdraw %d", port))
	delete(f.served, port)
	return nil
}

func (f *fakeTailnet) Served(context.Context) (map[int]int, error) {
	out := make(map[int]int, len(f.served))
	for port, upstream := range f.served {
		out[port] = upstream
	}
	return out, nil
}

type fakeFront struct {
	routes   map[string]proxysvc.TailnetGateRoute
	applyErr error
}

func (f *fakeFront) ApplyTailnetGate(_ context.Context, route proxysvc.TailnetGateRoute) (proxysvc.DeploymentRouteResult, error) {
	if err := proxysvc.ValidateTailnetGate(route); err != nil {
		return proxysvc.DeploymentRouteResult{}, err
	}
	if f.applyErr != nil {
		return proxysvc.DeploymentRouteResult{}, f.applyErr
	}
	f.routes[route.Name] = route
	return proxysvc.DeploymentRouteResult{Applied: true, Verified: true}, nil
}

func (f *fakeFront) RemoveTailnetGate(_ context.Context, name string) error {
	delete(f.routes, name)
	return nil
}

type fakeContainers struct{ list []dockerx.Container }

func (f *fakeContainers) ListContainers(context.Context, bool) ([]dockerx.Container, error) {
	return f.list, nil
}

func published(hostIP string, hostPort, containerPort int) dockerx.PortExposure {
	scope := dockerx.ScopeLoopback
	if hostIP == "0.0.0.0" {
		scope = dockerx.ScopeAll
	}
	return dockerx.PortExposure{HostIP: hostIP, HostPort: hostPort, ContainerPort: containerPort, Protocol: "tcp", Scope: scope}
}

func container(id, name string, labels map[string]string, created time.Time, ports ...dockerx.PortExposure) dockerx.Container {
	if labels == nil {
		labels = map[string]string{}
	}
	return dockerx.Container{ID: id, Name: name, Labels: labels, CreatedAt: created, Exposure: ports}
}

type rig struct {
	svc        *Service
	tailnet    *fakeTailnet
	front      *fakeFront
	containers *fakeContainers
	busy       map[int]bool
}

func newRig(t *testing.T) *rig {
	t.Helper()
	st, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { st.Close() })
	r := &rig{
		tailnet:    &fakeTailnet{status: Status{Available: true, Hostname: "node.tail.ts.net", HTTPS: true}, served: map[int]int{}},
		front:      &fakeFront{routes: map[string]proxysvc.TailnetGateRoute{}},
		containers: &fakeContainers{},
		busy:       map[int]bool{},
	}
	r.svc = New(Options{
		DB: st.DB, Tailnet: r.tailnet, Front: r.front, Containers: r.containers,
		LoopbackFree: func(port int) bool { return !r.busy[port] },
		Refuse: func(c dockerx.Container) error {
			if c.ComposeStack == "just-dashboard" {
				return errors.New("the dashboard's own containers are not shared")
			}
			return nil
		},
	})
	return r
}

func TestShareServesTheContainerThroughItsFront(t *testing.T) {
	r := newRig(t)
	r.busy[PortMin] = true          // something on this host answers at 127.0.0.1:22000
	r.tailnet.served[PortMin+1] = 0 // and the operator serves a directory on 22001
	r.containers.list = []dockerx.Container{container("c1", "web", nil, time.Unix(1, 0), published("127.0.0.1", 43589, 3000))}

	share, err := r.svc.Share(context.Background(), "c1", 43589, "admin")
	if err != nil {
		t.Fatal(err)
	}
	if share.Port != PortMin+2 || share.URL != "https://node.tail.ts.net:22002" || !share.Published || share.ContainerPort != 3000 {
		t.Fatalf("share = %+v", share)
	}
	// tailscale serve forwards to the front, never to the container.
	if r.tailnet.served[PortMin+2] != PortMin+2 {
		t.Fatalf("served = %v; the tailnet port must reach the front on its own number", r.tailnet.served)
	}
	route := r.front.routes[proxysvc.TailnetShareRouteName(share.ID)]
	if route.Listen != PortMin+2 || route.Upstream != "http://127.0.0.1:43589" || route.Check != "" {
		t.Fatalf("front = %+v", route)
	}
	again, err := r.svc.Share(context.Background(), "c1", 43589, "admin")
	if err != nil || again.ID != share.ID {
		t.Fatalf("sharing the same port again = %+v, %v; want the same share", again, err)
	}
}

func TestShareRefusesWhatIsNotALoopbackPublication(t *testing.T) {
	r := newRig(t)
	r.containers.list = []dockerx.Container{
		container("c1", "web", nil, time.Unix(1, 0), published("0.0.0.0", 8080, 80), published("127.0.0.1", 43589, 3000)),
		container("own", "just-dashboard-frontend-1", nil, time.Unix(1, 0), published("127.0.0.1", 3000, 3000)),
	}
	r.containers.list[1].ComposeStack = "just-dashboard"
	for _, c := range []struct {
		id   string
		port int
		want any
	}{
		{"c1", 8080, ErrNotLoopback},    // on every interface already
		{"c1", 9999, ErrNotLoopback},    // not published
		{"gone", 43589, ErrNotLoopback}, // no such running container
	} {
		if _, err := r.svc.Share(context.Background(), c.id, c.port, "admin"); !errors.Is(err, ErrNotLoopback) {
			t.Fatalf("Share(%s, %d) = %v; want %v", c.id, c.port, err, c.want)
		}
	}
	var refused RefusedError
	if _, err := r.svc.Share(context.Background(), "own", 3000, "admin"); !errors.As(err, &refused) {
		t.Fatalf("sharing the dashboard's own container = %v; want a refusal", err)
	}
	r.tailnet.status = Status{Detail: "Tailscale is not installed on this host."}
	var unavailable UnavailableError
	if _, err := r.svc.Share(context.Background(), "c1", 43589, "admin"); !errors.As(err, &unavailable) || unavailable.Detail == "" {
		t.Fatalf("Share without Tailscale = %v", err)
	}
	if len(r.tailnet.calls) != 0 || len(r.front.routes) != 0 {
		t.Fatalf("a refused share changed something: %v %v", r.tailnet.calls, r.front.routes)
	}
}

func TestAShareThatCannotBePublishedLeavesNothingBehind(t *testing.T) {
	r := newRig(t)
	r.containers.list = []dockerx.Container{container("c1", "web", nil, time.Unix(1, 0), published("127.0.0.1", 43589, 3000))}
	r.tailnet.publishErr = errors.New("tailscaled is not answering")
	if _, err := r.svc.Share(context.Background(), "c1", 43589, "admin"); err == nil {
		t.Fatal("Share succeeded although tailscale refused")
	}
	shares, err := r.svc.List(context.Background())
	if err != nil || len(shares) != 0 || len(r.front.routes) != 0 {
		t.Fatalf("after a failed share: rows %v, fronts %v, err %v", shares, r.front.routes, err)
	}
}

// A deployment's release is a new container on a new loopback port: the
// share follows it, keeps the old one while both run, and comes off the
// tailnet when neither does — so a port Docker hands to some other
// container next is never served under the share's address.
func TestAShareFollowsItsContainerAcrossReleases(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	env := map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "7"}
	r.containers.list = []dockerx.Container{container("r1", "jd-e7-r1", env, time.Unix(1, 0), published("127.0.0.1", 43589, 3000))}
	share, err := r.svc.Share(ctx, "r1", 43589, "admin")
	if err != nil {
		t.Fatal(err)
	}
	name := proxysvc.TailnetShareRouteName(share.ID)

	// The candidate starts beside the live release: nothing moves yet.
	r.containers.list = append(r.containers.list, container("r2", "jd-e7-r2", env, time.Unix(2, 0), published("127.0.0.1", 38075, 3000)))
	if err := r.svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := r.front.routes[name].Upstream; got != "http://127.0.0.1:43589" {
		t.Fatalf("front = %s while the followed release still runs", got)
	}
	// The predecessor goes: the front follows the new release.
	r.containers.list = r.containers.list[1:]
	if err := r.svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	if got := r.front.routes[name].Upstream; got != "http://127.0.0.1:38075" {
		t.Fatalf("front = %s; want the new release's publication", got)
	}
	shares, _ := r.svc.List(ctx)
	if shares[0].ContainerID != "r2" || !shares[0].Published || shares[0].UpstreamPort != 38075 {
		t.Fatalf("share = %+v", shares[0])
	}
	// Some other container takes the old port; it is not followed.
	r.containers.list = []dockerx.Container{container("x", "other", nil, time.Unix(3, 0), published("127.0.0.1", 43589, 3000))}
	if err := r.svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	shares, _ = r.svc.List(ctx)
	if shares[0].Published || shares[0].Error == "" {
		t.Fatalf("share = %+v; want it off the tailnet while its container is gone", shares[0])
	}
	if _, still := r.tailnet.served[share.Port]; still {
		t.Fatal("the tailnet port is still served with no container behind it")
	}
	// The environment's next release brings it back.
	r.containers.list = append(r.containers.list, container("r3", "jd-e7-r3", env, time.Unix(4, 0), published("127.0.0.1", 41000, 3000)))
	if err := r.svc.Reconcile(ctx); err != nil {
		t.Fatal(err)
	}
	shares, _ = r.svc.List(ctx)
	if !shares[0].Published || shares[0].Error != "" || r.tailnet.served[share.Port] != share.Port ||
		r.front.routes[name].Upstream != "http://127.0.0.1:41000" {
		t.Fatalf("share = %+v, served %v, front %+v", shares[0], r.tailnet.served, r.front.routes[name])
	}
}

func TestUnshareWithdrawsOnlyItsOwnMapping(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.containers.list = []dockerx.Container{container("c1", "web", nil, time.Unix(1, 0), published("127.0.0.1", 43589, 3000))}
	share, err := r.svc.Share(ctx, "c1", 43589, "admin")
	if err != nil {
		t.Fatal(err)
	}
	// The operator re-pointed the port by hand: it is theirs now.
	r.tailnet.served[share.Port] = 9999
	if _, err := r.svc.Unshare(ctx, share.ID); err != nil {
		t.Fatal(err)
	}
	if r.tailnet.served[share.Port] != 9999 {
		t.Fatal("Unshare withdrew a mapping the operator made")
	}
	if len(r.front.routes) != 0 {
		t.Fatal("the front outlived its share")
	}
	if _, err := r.svc.Unshare(ctx, share.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("a second Unshare = %v", err)
	}
}

func TestSweepWithdrawsOnlyUnvouchedLoopbackMappingsInItsRange(t *testing.T) {
	r := newRig(t)
	ctx := context.Background()
	r.containers.list = []dockerx.Container{container("c1", "web", nil, time.Unix(1, 0), published("127.0.0.1", 43589, 3000))}
	share, err := r.svc.Share(ctx, "c1", 43589, "admin")
	if err != nil {
		t.Fatal(err)
	}
	r.tailnet.served[PortMin+5] = PortMin + 5 // a publish whose record never landed
	r.tailnet.served[PortMin+6] = 0           // the operator's directory
	r.tailnet.served[21003] = 41337           // a preview's, in the other range
	r.tailnet.served[443] = 8443              // the operator's own
	withdrawn, err := r.svc.Sweep(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(withdrawn) != fmt.Sprint([]int{PortMin + 5}) {
		t.Fatalf("withdrawn = %v", withdrawn)
	}
	if r.tailnet.served[share.Port] != share.Port || r.tailnet.served[21003] != 41337 || r.tailnet.served[443] != 8443 {
		t.Fatalf("served = %v", r.tailnet.served)
	}
	if _, ok := r.tailnet.served[PortMin+6]; !ok {
		t.Fatal("the sweep withdrew the operator's mapping")
	}
}

func TestFollowKeyNamesWhatSurvivesARecreate(t *testing.T) {
	deployed := container("a", "jd-e3-r9", map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "3"}, time.Time{})
	compose := container("b", "shop-web-1", nil, time.Time{})
	compose.ComposeStack, compose.ComposeSvc = "shop", "web"
	plain := container("c", "redis", nil, time.Time{})
	for c, want := range map[*dockerx.Container]string{&deployed: "deploy:3", &compose: "compose:shop/web", &plain: "name:redis"} {
		if got := FollowKey(*c); got != want {
			t.Fatalf("FollowKey(%s) = %q; want %q", c.Name, got, want)
		}
	}
	if !movesAPublication("start") || !movesAPublication("die") || movesAPublication("exec_start: sh") {
		t.Fatal("movesAPublication reads the wrong actions")
	}
	if !strings.HasPrefix(proxysvc.TailnetShareRouteName(4), "just-dashboard-share-") {
		t.Fatal("the front's name changed")
	}
}

// A container that may no longer be shared — a deployment that gained a
// password or a list of who may open it — is taken off the tailnet at the next
// pass, and the share says why rather than that the container is gone.
func TestAShareWhoseContainerIsRefusedNowIsParkedWithTheReason(t *testing.T) {
	r := newRig(t)
	labels := map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "7"}
	r.containers.list = []dockerx.Container{container("c1", "web", labels, time.Unix(1, 0), published("127.0.0.1", 43589, 3000))}
	share, err := r.svc.Share(context.Background(), "c1", 43589, "admin")
	if err != nil {
		t.Fatal(err)
	}
	refuse := errors.New("this deployment asks for a password on shop.example.test, and a share would reach it without one")
	r.svc.opts.Refuse = func(dockerx.Container) error { return refuse }
	if err := r.svc.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, still := r.tailnet.served[share.Port]; still {
		t.Fatal("a refused container is still on the tailnet")
	}
	shares, err := r.svc.List(context.Background())
	if err != nil || len(shares) != 1 || shares[0].Published || !strings.Contains(shares[0].Error, "password on shop.example.test") {
		t.Fatalf("shares = %+v %v", shares, err)
	}
	// Once the rule is gone the share comes back.
	r.svc.opts.Refuse = func(dockerx.Container) error { return nil }
	if err := r.svc.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if r.tailnet.served[share.Port] != share.Port {
		t.Fatalf("served = %v", r.tailnet.served)
	}
}
