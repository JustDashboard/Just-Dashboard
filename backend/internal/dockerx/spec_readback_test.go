package dockerx

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/docker/docker/client"
)

// A replacement keeps the health check and the swap limit somebody set on the
// container, and leaves what came with the image, or the Engine's default, to
// come again from the image and the Engine.
func TestSpecOfCarriesTheChosenHealthCheckAndSwap(t *testing.T) {
	const imageCheck = `{"Test":["CMD-SHELL","curl -f http://localhost/ || exit 1"],"Interval":30000000000,"Retries":3}`
	containers := map[string]string{
		// --health-cmd and --memory-swap on the container.
		"chosen": `{"Id":"chosen","Name":"/chosen","Image":"sha256:img","Config":{"Image":"web:1",
			"Healthcheck":{"Test":["CMD","wget","-q","--spider","http://localhost:8080/"],"Interval":10000000000,"Timeout":1500000000,"Retries":5}},
			"HostConfig":{"Memory":536870912,"MemorySwap":805306368}}`,
		// The image's own check, copied in by the Engine; swap at the daemon's default.
		"inherited": `{"Id":"inherited","Name":"/inherited","Image":"sha256:img","Config":{"Image":"web:1","Healthcheck":` + imageCheck + `},
			"HostConfig":{"Memory":536870912,"MemorySwap":1073741824}}`,
		// --no-healthcheck over an image that has one.
		"disabled": `{"Id":"disabled","Name":"/disabled","Image":"sha256:img","Config":{"Image":"web:1","Healthcheck":{"Test":["NONE"]}},"HostConfig":{}}`,
		// A shell check on a container whose image is gone.
		"orphan": `{"Id":"orphan","Name":"/orphan","Image":"sha256:gone","Config":{"Image":"web:0","Healthcheck":{"Test":["CMD-SHELL","pg_isready"],"StartPeriod":500000000}},"HostConfig":{"MemorySwap":-1}}`,
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if strings.HasSuffix(r.URL.Path, "/images/sha256:img/json") {
			fmt.Fprint(w, `{"Id":"sha256:img","Config":{"Healthcheck":`+imageCheck+`}}`)
			return
		}
		for id, body := range containers {
			if strings.HasSuffix(r.URL.Path, "/containers/"+id+"/json") {
				fmt.Fprint(w, body)
				return
			}
		}
		w.WriteHeader(404)
		fmt.Fprint(w, `{"message":"not found"}`)
	}))
	defer server.Close()
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	c := &Client{cli: api}
	read := func(id string) *ContainerSpec {
		t.Helper()
		spec, err := c.SpecOf(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		return spec
	}

	chosen := read("chosen")
	if chosen.Health == nil || !slices.Equal(chosen.Health.Test, []string{"CMD", "wget", "-q", "--spider", "http://localhost:8080/"}) ||
		chosen.Health.IntervalSec != 10 || chosen.Health.TimeoutSec != 2 || chosen.Health.Retries != 5 {
		t.Fatalf("chosen health = %+v", chosen.Health)
	}
	if chosen.Limits.MemoryMB != 512 || chosen.Limits.MemorySwapMB != 768 {
		t.Fatalf("chosen limits = %+v", chosen.Limits)
	}
	// What toEngine makes of it is what the container had.
	if engine := chosen.Health.toEngine(); !slices.Equal(engine.Test, []string{"CMD", "wget", "-q", "--spider", "http://localhost:8080/"}) {
		t.Fatalf("round trip = %+v", engine.Test)
	}

	inherited := read("inherited")
	if inherited.Health != nil || inherited.Limits.MemorySwapMB != 0 {
		t.Fatalf("inherited health %+v, swap %d", inherited.Health, inherited.Limits.MemorySwapMB)
	}

	if disabled := read("disabled"); disabled.Health == nil || !disabled.Health.Disable {
		t.Fatalf("disabled health = %+v", disabled.Health)
	}

	orphan := read("orphan")
	if orphan.Health == nil || !slices.Equal(orphan.Health.Test, []string{"pg_isready"}) || orphan.Health.StartPeriodSec != 1 {
		t.Fatalf("orphan health = %+v", orphan.Health)
	}
	if engine := orphan.Health.toEngine(); !slices.Equal(engine.Test, []string{"CMD-SHELL", "pg_isready"}) {
		t.Fatalf("orphan round trip = %+v", engine.Test)
	}
	if orphan.Limits.MemorySwapMB != 0 {
		t.Fatalf("unlimited swap read back as %d", orphan.Limits.MemorySwapMB)
	}
}
