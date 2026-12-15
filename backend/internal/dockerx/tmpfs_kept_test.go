package dockerx

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"github.com/docker/docker/client"
)

// A memory mount given as --tmpfs is in HostConfig.Tmpfs, not in Mounts, and
// docker diff lists its mount point as added (`A /scratchx`, proved on a real
// daemon): the detail carries it, and what is measured or planned reads it as
// a mount, as it does a --mount type=tmpfs.
func TestATmpfsGivenAsAFlagKeepsItsPathAsAMountDoes(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path != "/v1.47/containers/app/json" {
			t.Errorf("unexpected daemon request: %s", r.URL)
			w.WriteHeader(404)
			return
		}
		fmt.Fprint(w, `{"Id":"app","Name":"/app","Config":{},"State":{"Status":"running"},
			"HostConfig":{"Tmpfs":{"/scratchx":"","/run/app":"size=64m"}},
			"Mounts":[{"Type":"tmpfs","Destination":"/scratchm","RW":true},
				{"Type":"volume","Name":"data","Source":"/var/lib/docker/volumes/data/_data","Destination":"/vol","RW":true}]}`)
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	c := &Client{cli: api}
	t.Cleanup(func() { _ = c.Close() })

	detail, err := c.Inspect(t.Context(), "app")
	if err != nil {
		t.Fatal(err)
	}
	if want := []string{"/run/app", "/scratchx"}; !reflect.DeepEqual(detail.Tmpfs, want) {
		t.Fatalf("Tmpfs = %q, want %q", detail.Tmpfs, want)
	}
	// Mounts is what Docker lists, unchanged: every reader of it keeps its meaning.
	if len(detail.Mounts) != 2 {
		t.Fatalf("Mounts = %+v, want Docker's two", detail.Mounts)
	}
	kept := detail.keepingMounts()
	if len(kept) != 4 || kept[2].Destination != "/run/app" || kept[3].Type != "tmpfs" {
		t.Fatalf("keepingMounts = %+v", kept)
	}

	changes := []FileChange{
		{Path: "/scratchx", Kind: "added"},
		{Path: "/scratchm", Kind: "added"},
		{Path: "/vol", Kind: "added"},
		{Path: "/srv/out", Kind: "added"},
	}
	got := writtenPaths([]string{"/scratchx", "/scratchm", "/vol", "/srv/out"}, changes, kept)
	if want := []string{"/srv/out"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("writtenPaths = %q, want %q", got, want)
	}
	if dest := coveringMount(kept, "/scratchx/cache"); dest != "/scratchx" {
		t.Fatalf("coveringMount = %q, want /scratchx", dest)
	}
}

func TestADetailWithoutTmpfsKeepsItsMountsAsTheyAre(t *testing.T) {
	d := &ContainerDetail{Mounts: []MountPoint{{Destination: "/vol"}}}
	if got := d.keepingMounts(); len(got) != 1 || &got[0] != &d.Mounts[0] {
		t.Fatalf("keepingMounts = %+v, want Mounts itself", got)
	}
}
