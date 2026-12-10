package dockerx

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
)

// Docker 25 and later say which names an endpoint answers to; an older
// Engine leaves the field out, and the member then carries only its aliases,
// which the page derives the names from as it did before.
func TestNetworkDetailCarriesTheNamesDNSAnswersTo(t *testing.T) {
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch strings.TrimPrefix(r.URL.Path, "/v1.47") {
		case "/networks/shop":
			fmt.Fprint(w, `{"Id":"n","Name":"shop","Driver":"bridge","Containers":{"web":{"Name":"shop-web-1","IPv4Address":"172.18.0.2/16"},"old":{"Name":"legacy","IPv4Address":"172.18.0.3/16"}}}`)
		case "/containers/json":
			fmt.Fprint(w, `[{"Id":"web","Names":["/shop-web-1"],"State":"running","NetworkSettings":{"Networks":{"shop":{}}}},{"Id":"old","Names":["/legacy"],"State":"running","NetworkSettings":{"Networks":{"shop":{}}}}]`)
		case "/containers/web/json":
			fmt.Fprint(w, `{"Id":"web","NetworkSettings":{"Networks":{"shop":{"Aliases":["shop-web-1","web"],"DNSNames":["shop-web-1","web","0123456789ab"]}}}}`)
		case "/containers/old/json":
			fmt.Fprint(w, `{"Id":"old","NetworkSettings":{"Networks":{"shop":{"Aliases":["legacy"]}}}}`)
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	d, err := c.NetworkDetail(cacheTestContext(t), "shop")
	if err != nil || len(d.Members) != 2 {
		t.Fatalf("detail = %+v, %v", d, err)
	}
	legacy, web := d.Members[0], d.Members[1]
	if !slices.Equal(web.DNSNames, []string{"shop-web-1", "web", "0123456789ab"}) || !slices.Equal(web.Aliases, []string{"shop-web-1", "web"}) {
		t.Fatalf("a current Engine's names: %+v", web)
	}
	if legacy.DNSNames != nil || !slices.Equal(legacy.Aliases, []string{"legacy"}) {
		t.Fatalf("an older Engine's member keeps its aliases and no names: %+v", legacy)
	}
}

// A busy default bridge is forty members, and each needs its own inspect.
// They run a few at a time rather than one after another, the members come
// back in the same order whatever order the inspects finish in, and one that
// fails marks only that member unread.
func TestNetworkDetailInspectsMembersAFewAtATime(t *testing.T) {
	const members = 24
	var inFlight, most atomic.Int32
	endpoints, listing := []string{}, []string{}
	for i := range members {
		id := fmt.Sprintf("c%02d", i)
		endpoints = append(endpoints, fmt.Sprintf(`%q:{"Name":"m%02d","IPv4Address":"172.17.0.%d/16"}`, id, i, i+2))
		listing = append(listing, fmt.Sprintf(`{"Id":%q,"Names":["/m%02d"],"State":"running","NetworkSettings":{"Networks":{"bridge":{}}}}`, id, i))
	}
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		switch {
		case path == "/networks/bridge":
			fmt.Fprintf(w, `{"Id":"b","Name":"bridge","Driver":"bridge","Containers":{%s}}`, strings.Join(endpoints, ","))
		case path == "/containers/json":
			fmt.Fprintf(w, `[%s]`, strings.Join(listing, ","))
		case strings.HasPrefix(path, "/containers/c"):
			now := inFlight.Add(1)
			for {
				seen := most.Load()
				if now <= seen || most.CompareAndSwap(seen, now) {
					break
				}
			}
			// Later members answer sooner, so finishing order is not the
			// order asked.
			id := strings.TrimSuffix(strings.TrimPrefix(path, "/containers/"), "/json")
			var n int
			fmt.Sscanf(id, "c%02d", &n)
			time.Sleep(time.Duration(members-n) * time.Millisecond)
			inFlight.Add(-1)
			if id == "c07" {
				http.Error(w, `{"message":"daemon busy"}`, http.StatusInternalServerError)
				return
			}
			fmt.Fprintf(w, `{"Id":%q,"NetworkSettings":{"Networks":{"bridge":{"Aliases":null}}}}`, id)
		default:
			t.Errorf("unexpected request: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	d, err := c.NetworkDetail(cacheTestContext(t), "bridge")
	if err != nil || len(d.Members) != members || len(d.UsedBy) != members {
		t.Fatalf("detail = %+v, %v", d, err)
	}
	for i, m := range d.Members {
		if m.Name != fmt.Sprintf("m%02d", i) {
			t.Fatalf("member %d is %s: the order must not follow the inspects", i, m.Name)
		}
		if m.Unread != (m.ID == "c07") {
			t.Fatalf("only the member whose inspect failed is unread: %+v", m)
		}
	}
	if got := most.Load(); got < 2 || got > memberInspectLimit {
		t.Fatalf("at most %d inspects at once, more than one: saw %d", memberInspectLimit, got)
	}
}

// A swarm overlay's inspect lists its load balancer and the routing mesh's
// sandbox beside the containers, and with Verbose its services' tasks on
// every node. None of those is a member: they are not inspected, not unread,
// and the tasks on other nodes are said apart.
func TestNetworkDetailKeepsSwarmPlumbingOutOfTheMembers(t *testing.T) {
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch strings.TrimPrefix(r.URL.Path, "/v1.47") {
		case "/networks/mesh":
			fmt.Fprint(w, `{"Id":"o","Name":"mesh","Driver":"overlay","Scope":"swarm","Attachable":true,
				"Containers":{
					"local1":{"Name":"api.1.abc","EndpointID":"ep-local","IPv4Address":"10.0.1.3/24"},
					"lb-mesh":{"Name":"mesh-endpoint","EndpointID":"ep-lb","IPv4Address":"10.0.1.2/24"},
					"ingress-sbox":{"Name":"ingress-endpoint","EndpointID":"ep-sbox","IPv4Address":"10.0.0.2/24"},
					"ep-0f1e2d3c":{"Name":"gone","EndpointID":"0f1e2d3c","IPv4Address":"10.0.1.9/24"}},
				"Services":{"api":{"VIP":"10.0.1.1","Tasks":[
					{"Name":"api.1.abc","EndpointID":"ep-local","EndpointIP":"10.0.1.3","Info":{"Host IP":"192.0.2.10"}},
					{"Name":"api.2.def","EndpointID":"ep-remote","EndpointIP":"10.0.1.4","Info":{"Host IP":"192.0.2.11"}}]}}}`)
		case "/containers/json":
			fmt.Fprint(w, `[{"Id":"local1","Names":["/api.1.abc"],"State":"running","NetworkSettings":{"Networks":{"mesh":{}}}}]`)
		case "/containers/local1/json":
			fmt.Fprint(w, `{"Id":"local1","NetworkSettings":{"Networks":{"mesh":{"Aliases":["api"],"DNSNames":["api.1.abc","api","local1"]}}}}`)
		default:
			t.Errorf("Docker's plumbing must not be inspected: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	d, err := c.NetworkDetail(cacheTestContext(t), "mesh")
	if err != nil || len(d.Members) != 1 || d.Members[0].ID != "local1" || d.Members[0].Unread {
		t.Fatalf("only the container is a member: %+v, %v", d, err)
	}
	if !slices.Equal(d.UsedBy, []string{"api.1.abc"}) || d.Containers != 1 {
		t.Fatalf("usedBy = %v, containers = %d", d.UsedBy, d.Containers)
	}
	if len(d.Remote) != 1 || d.Remote[0] != (RemoteTask{Name: "api.2.def", Service: "api", IPv4: "10.0.1.4", Node: "192.0.2.11"}) {
		t.Fatalf("the task on another node is said apart: %+v", d.Remote)
	}
}

// A detach preview reads the network's dependents, and on an overlay it must
// not ask the Engine for its load balancer as if it were a container.
func TestNetworkDependenciesSkipSwarmPlumbing(t *testing.T) {
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch strings.TrimPrefix(r.URL.Path, "/v1.47") {
		case "/networks/mesh":
			fmt.Fprint(w, `{"Id":"o","Name":"mesh","Driver":"overlay","Scope":"swarm","Containers":{"local1":{"Name":"api.1.abc"},"lb-mesh":{"Name":"mesh-endpoint"}}}`)
		case "/networks":
			fmt.Fprint(w, `[{"Id":"o","Name":"mesh","Driver":"overlay","Scope":"swarm"}]`)
		case "/containers/json":
			fmt.Fprint(w, `[{"Id":"local1","Names":["/api.1.abc"],"State":"running","NetworkSettings":{"Networks":{"mesh":{}}}}]`)
		case "/containers/local1/json":
			fmt.Fprint(w, `{"Id":"local1","Name":"/api.1.abc","NetworkSettings":{"Networks":{"mesh":{}}}}`)
		default:
			t.Errorf("Docker's plumbing must not be inspected: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	d, err := c.NetworkDependencies(cacheTestContext(t), "mesh")
	if err != nil || len(d.Unread) != 0 || !d.Containers[0].Inspected {
		t.Fatalf("dependencies = %+v, %v", d, err)
	}
	if _, stale := d.StaleEndpoint("lb-mesh"); stale {
		t.Fatal("a load balancer is not a stale endpoint to force off")
	}
}

type slowInspector struct {
	inFlight, most atomic.Int32
	mu             sync.Mutex
	asked          []string
}

func (s *slowInspector) ContainerInspect(ctx context.Context, id string) (container.InspectResponse, error) {
	now := s.inFlight.Add(1)
	defer s.inFlight.Add(-1)
	for {
		seen := s.most.Load()
		if now <= seen || s.most.CompareAndSwap(seen, now) {
			break
		}
	}
	s.mu.Lock()
	s.asked = append(s.asked, id)
	s.mu.Unlock()
	time.Sleep(2 * time.Millisecond)
	if strings.HasSuffix(id, "x") {
		return container.InspectResponse{}, errors.New("no such container")
	}
	return container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{ID: id}}, nil
}

func TestInspectMembersHoldsItsBoundAndItsOrder(t *testing.T) {
	refs := []string{}
	for i := range 50 {
		suffix := ""
		if i%10 == 3 {
			suffix = "x"
		}
		refs = append(refs, fmt.Sprintf("m%02d%s", i, suffix))
	}
	fake := &slowInspector{}
	got := inspectMembers(t.Context(), fake, refs)
	if len(got) != len(refs) || len(fake.asked) != len(refs) {
		t.Fatalf("answers = %d, asked = %d", len(got), len(fake.asked))
	}
	for i, ref := range refs {
		failed := strings.HasSuffix(ref, "x")
		if (got[i].err != nil) != failed || (!failed && got[i].detail.ID != ref) {
			t.Fatalf("answer %d is not %s's: %+v", i, ref, got[i])
		}
	}
	if most := fake.most.Load(); most > memberInspectLimit || most < 2 {
		t.Fatalf("in flight at once: %d (limit %d)", most, memberInspectLimit)
	}
	if got := inspectMembers(t.Context(), fake, nil); len(got) != 0 {
		t.Fatalf("no members, no answers: %+v", got)
	}
}

func TestOnlyAContainersKeyIsAMember(t *testing.T) {
	for key, want := range map[string]bool{
		"9f8e7d6c5b4a32107f6e5d4c3b2a19087f6e5d4c3b2a19087f6e5d4c3b2a1908": true,
		"web":          true,
		"lb-mesh":      false,
		"ingress-sbox": false,
		"ep-0f1e2d3c":  false,
		"":             false,
	} {
		if got := isContainerKey(key); got != want {
			t.Errorf("isContainerKey(%q) = %v, want %v", key, got, want)
		}
	}
}
