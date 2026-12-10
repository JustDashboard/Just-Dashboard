package dockerx

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/docker/docker/client"
)

// volumeEngine answers a volume inspect, a volume list and a disk usage, and
// the container listing as `containers` says: a status to fail with, or the
// listing itself.
func volumeEngine(t *testing.T, containers any) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		switch {
		case path == "/volumes/shop_pgdata":
			json.NewEncoder(w).Encode(map[string]any{
				"Name": "shop_pgdata", "Driver": "local", "Scope": "local",
				"Mountpoint": "/var/lib/docker/volumes/shop_pgdata/_data",
			})
		case path == "/volumes":
			json.NewEncoder(w).Encode(map[string]any{"Volumes": []map[string]any{{
				"Name": "shop_pgdata", "Driver": "local", "Scope": "local",
				"Mountpoint": "/var/lib/docker/volumes/shop_pgdata/_data",
			}}})
		case path == "/system/df":
			w.WriteHeader(http.StatusInternalServerError)
		case path == "/containers/json":
			if status, ok := containers.(int); ok {
				w.WriteHeader(status)
				return
			}
			json.NewEncoder(w).Encode(containers)
		default:
			t.Errorf("unexpected request %s", path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { api.Close() })
	return &Client{cli: api}
}

// A volume whose containers could not be listed is not a volume nothing
// mounts: the page reads an empty usedBy as "a prune deletes it" and offered
// to delete it.
func TestAVolumeWhoseContainersCannotBeListedSaysSo(t *testing.T) {
	c := volumeEngine(t, http.StatusInternalServerError)
	detail, err := c.VolumeDetail(t.Context(), "shop_pgdata")
	if err != nil {
		t.Fatal(err)
	}
	if !detail.UsersUnread || detail.UsedBy == nil || len(detail.UsedBy) != 0 {
		t.Fatalf("detail: unread %v, usedBy %#v", detail.UsersUnread, detail.UsedBy)
	}
	list, err := c.ListVolumesWithUsers(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 1 || !list[0].UsersUnread || list[0].UsedBy == nil {
		t.Fatalf("list: %#v", list)
	}
	raw, _ := json.Marshal(detail)
	if !strings.Contains(string(raw), `"usersUnread":true`) {
		t.Fatalf("wire: %s", raw)
	}
}

func TestAVolumeWhoseContainersWereListedNamesThem(t *testing.T) {
	c := volumeEngine(t, []map[string]any{{
		"Id": "abc123", "Names": []string{"/shop-db-1"}, "State": "running",
		"Labels": map[string]string{"com.docker.compose.project": "shop"},
		"Mounts": []map[string]any{{
			"Type": "volume", "Name": "shop_pgdata", "Destination": "/var/lib/postgresql/data", "RW": true,
		}},
	}})
	detail, err := c.VolumeDetail(t.Context(), "shop_pgdata")
	if err != nil {
		t.Fatal(err)
	}
	if detail.UsersUnread || len(detail.UsedBy) != 1 || !detail.InUse {
		t.Fatalf("detail: %#v", detail)
	}
	if user := detail.UsedBy[0]; user.Name != "shop-db-1" || user.Stack != "shop" || user.ReadOnly {
		t.Fatalf("user: %#v", user)
	}
	raw, _ := json.Marshal(detail)
	if strings.Contains(string(raw), "usersUnread") {
		t.Fatalf("a read listing sends no usersUnread: %s", raw)
	}
}
