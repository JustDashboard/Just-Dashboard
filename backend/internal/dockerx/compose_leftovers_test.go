package dockerx

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/docker/docker/api/types/filters"
)

// leftoverEngine is an Engine holding these containers and networks: it
// lists them (by label where asked), stops and removes containers, removes
// networks, and writes down every change it was asked for.
type leftoverEngine struct {
	mu         sync.Mutex
	containers []map[string]any
	networks   []map[string]any
	calls      []string
	// unfiltered lists every container whatever was asked, as a daemon
	// whose filter cannot be trusted.
	unfiltered bool
}

func (e *leftoverEngine) serve(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		e.mu.Lock()
		defer e.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		path := r.URL.Path
		if i := strings.Index(path[1:], "/"); strings.HasPrefix(path, "/v1.") && i > 0 {
			path = path[i+1:]
		}
		switch {
		case path == "/_ping":
			w.Header().Set("API-Version", "1.47")
		case r.Method == http.MethodGet && path == "/containers/json":
			args, _ := filters.FromJSON(r.URL.Query().Get("filters"))
			list := []map[string]any{}
			for _, c := range e.containers {
				labels, _ := c["Labels"].(map[string]string)
				keep := true
				for _, want := range args.Get("label") {
					key, value, _ := strings.Cut(want, "=")
					if labels[key] != value && !e.unfiltered {
						keep = false
					}
				}
				if keep {
					list = append(list, c)
				}
			}
			_ = json.NewEncoder(w).Encode(list)
		case r.Method == http.MethodPost && strings.HasSuffix(path, "/stop"):
			e.calls = append(e.calls, "stop "+strings.TrimSuffix(strings.TrimPrefix(path, "/containers/"), "/stop"))
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && strings.HasPrefix(path, "/containers/"):
			id := strings.TrimPrefix(path, "/containers/")
			e.calls = append(e.calls, "remove "+id+" force="+r.URL.Query().Get("force")+" v="+r.URL.Query().Get("v"))
			e.containers = slices.DeleteFunc(e.containers, func(c map[string]any) bool { return c["Id"] == id })
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && path == "/networks":
			_ = json.NewEncoder(w).Encode(e.networks)
		case r.Method == http.MethodDelete && strings.HasPrefix(path, "/networks/"):
			id := strings.TrimPrefix(path, "/networks/")
			e.calls = append(e.calls, "remove network "+id)
			e.networks = slices.DeleteFunc(e.networks, func(n map[string]any) bool { return n["Id"] == id })
			w.WriteHeader(http.StatusNoContent)
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"No such object"}`))
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func engineContainer(id, name, state, project string, networks ...string) map[string]any {
	attached := map[string]any{}
	for _, n := range networks {
		attached[n] = map[string]any{}
	}
	return map[string]any{
		"Id": id, "Names": []string{"/" + name}, "Image": "nginx", "State": state, "Status": state,
		"Labels":          map[string]string{labelProject: project, labelService: "web"},
		"NetworkSettings": map[string]any{"Networks": attached},
	}
}

func engineNetwork(id, name, project string) map[string]any {
	labels := map[string]string{}
	if project != "" {
		labels[labelProject] = project
		labels[composeNetworkLabel] = strings.TrimPrefix(name, project+"_")
	}
	return map[string]any{"Id": id, "Name": name, "Driver": "bridge", "Scope": "local", "Labels": labels}
}

// A project compose cannot read is taken down by its label as `down` would
// take it: its containers stopped and removed, then its networks that
// nothing names. A network another project's container joined, one a
// stopped container of another project still names, and another project's
// networks stay; volumes are never asked about.
func TestAComposeProjectIsTakenDownByItsLabel(t *testing.T) {
	engine := &leftoverEngine{
		containers: []map[string]any{
			engineContainer("c1", "jd-e7-web-1", "running", "jd-e7", "jd-e7_default"),
			engineContainer("c2", "jd-e7-migrate-1", "exited", "jd-e7", "jd-e7_default"),
			engineContainer("c3", "blog-web-1", "running", "blog", "blog_default", "jd-e7_shared"),
			engineContainer("c4", "cron-1", "exited", "cron", "jd-e7_parked"),
		},
		networks: []map[string]any{
			engineNetwork("n1", "jd-e7_default", "jd-e7"),
			engineNetwork("n2", "jd-e7_shared", "jd-e7"),
			engineNetwork("n3", "jd-e7_parked", "jd-e7"),
			engineNetwork("n4", "jd-e7_old", "jd-e7"),
			engineNetwork("n5", "blog_default", "blog"),
			engineNetwork("n6", "bridge", ""),
		},
	}
	client := New(engine.serve(t).URL)
	t.Cleanup(func() { _ = client.Close() })

	got, err := client.TakeDownComposeByLabel(context.Background(), "jd-e7", nil)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(got.Containers)
	slices.Sort(got.Networks)
	if strings.Join(got.Containers, ",") != "jd-e7-migrate-1,jd-e7-web-1" || strings.Join(got.Networks, ",") != "jd-e7_default,jd-e7_old" {
		t.Fatalf("taken down = %+v", got)
	}
	want := []string{"stop c1", "remove c1 force=1 v=", "remove c2 force=1 v=", "remove network n1", "remove network n4"}
	slices.Sort(engine.calls)
	slices.Sort(want)
	if strings.Join(engine.calls, "|") != strings.Join(want, "|") {
		t.Fatalf("calls\n got %q\nwant %q", engine.calls, want)
	}

	// Taken down already: only a network it left, and the second time
	// nothing. A network somebody made by hand under the project's label,
	// which compose did not mark as one of its own, stays.
	byHand := engineNetwork("n8", "jd-e7_byhand", "jd-e7")
	delete(byHand["Labels"].(map[string]string), composeNetworkLabel)
	engine.networks = append(engine.networks, engineNetwork("n7", "jd-e7_renamed", "jd-e7"), byHand)
	engine.calls = nil
	if got, err := client.TakeDownComposeByLabel(context.Background(), "jd-e7", nil); err != nil ||
		len(got.Containers) != 0 || strings.Join(got.Networks, ",") != "jd-e7_renamed" {
		t.Fatalf("the second time = %+v, %v", got, err)
	}
	if got, err := client.TakeDownComposeByLabel(context.Background(), "jd-e7", nil); err != nil || len(got.Containers)+len(got.Networks) != 0 {
		t.Fatalf("the third time = %+v, %v", got, err)
	}
}

// A name compose would not have written is never a label to remove by: an
// empty one would match every unlabelled network.
func TestTakingDownByLabelRefusesANameComposeWouldNotWrite(t *testing.T) {
	engine := &leftoverEngine{networks: []map[string]any{engineNetwork("n1", "bridge", "")}}
	client := New(engine.serve(t).URL)
	t.Cleanup(func() { _ = client.Close() })
	for _, name := range []string{"", "-x", "Shop", "a/b"} {
		if _, err := client.TakeDownComposeByLabel(context.Background(), name, nil); err == nil {
			t.Errorf("%q was taken down", name)
		}
	}
	if len(engine.calls) != 0 {
		t.Fatalf("calls = %q", engine.calls)
	}
}

// A network whose members could not be read is never taken for an empty one.
func TestComposeLeftoversNeedTheMembersRead(t *testing.T) {
	networks := []Network{
		{ID: "1", Name: "shop_default", Labels: map[string]string{labelProject: "shop"}, MembersKnown: true, UsedBy: []string{}},
		{ID: "2", Name: "shop_unread", Labels: map[string]string{labelProject: "shop"}, MembersKnown: false, UsedBy: []string{}},
		{ID: "3", Name: "shop_busy", Labels: map[string]string{labelProject: "shop"}, MembersKnown: true, UsedBy: []string{"x"}},
		{ID: "4", Name: "shopping_default", Labels: map[string]string{labelProject: "shopping"}, MembersKnown: true, UsedBy: []string{}},
	}
	for i := range networks {
		networks[i].Labels[composeNetworkLabel] = strings.TrimPrefix(networks[i].Name, "shop_")
	}
	// Made by hand under the project's label, not by compose.
	networks = append(networks, Network{ID: "5", Name: "shop_byhand", Labels: map[string]string{labelProject: "shop"}, MembersKnown: true, UsedBy: []string{}})
	got := composeLeftovers("shop", networks)
	if len(got) != 1 || got[0].Name != "shop_default" {
		t.Fatalf("leftovers = %+v", got)
	}
}

// Only the project named exactly, and only the containers that carry the
// owner's labels too: a project whose name starts like this one's, and a
// container somebody started by hand under the same project name, stay, even
// where the daemon's filter lets them through.
func TestTakingDownByLabelTakesOnlyTheOwnersContainersOfThatExactProject(t *testing.T) {
	owner := map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "7"}
	ours := engineContainer("c1", "jd-e7-web-1", "running", "jd-e7", "jd-e7_default")
	for key, value := range owner {
		ours["Labels"].(map[string]string)[key] = value
	}
	longer := engineContainer("c2", "jd-e70-web-1", "running", "jd-e70", "jd-e70_default")
	for key, value := range map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": "70"} {
		longer["Labels"].(map[string]string)[key] = value
	}
	byHand := engineContainer("c3", "jd-e7-tool-1", "running", "jd-e7", "jd-e7_default")
	for _, unfiltered := range []bool{false, true} {
		engine := &leftoverEngine{
			unfiltered: unfiltered,
			containers: []map[string]any{ours, longer, byHand},
			networks: []map[string]any{
				engineNetwork("n1", "jd-e7_default", "jd-e7"),
				engineNetwork("n2", "jd-e70_default", "jd-e70"),
			},
		}
		client := New(engine.serve(t).URL)
		got, err := client.TakeDownComposeByLabel(context.Background(), "jd-e7", owner)
		_ = client.Close()
		if err != nil {
			t.Fatal(err)
		}
		// The network stays: the container started by hand is attached to it.
		if strings.Join(got.Containers, ",") != "jd-e7-web-1" || len(got.Networks) != 0 {
			t.Fatalf("unfiltered %v: taken down = %+v", unfiltered, got)
		}
		if strings.Join(engine.calls, "|") != "stop c1|remove c1 force=1 v=" {
			t.Fatalf("unfiltered %v: calls = %q", unfiltered, engine.calls)
		}
	}
}
