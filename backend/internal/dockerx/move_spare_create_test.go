package dockerx

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestMoveSpareRecordsCreateBeforeDispatch(t *testing.T) {
	for _, tc := range []struct {
		name         string
		response     int
		needsCleanup bool
	}{
		{"failed persistence", 0, false},
		{"refused", http.StatusBadRequest, false},
		{"no response ID", http.StatusGatewayTimeout, true},
		{"admitted before caller cancellation", http.StatusCreated, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(t.Context())
			defer cancel()
			var attempted, pending, sent atomic.Bool
			image := "sha256:" + strings.Repeat("a", 64)
			engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/_ping" {
					w.Header().Set("API-Version", "1.47")
					return
				}
				w.Header().Set("Content-Type", "application/json")
				switch strings.TrimPrefix(r.URL.Path, "/v1.47") {
				case "/images/" + image + "/json":
					fmt.Fprintf(w, `{"Id":%q,"Os":"linux","Config":{"Healthcheck":{"Test":["CMD","healthy"]}}}`, image)
				case "/containers/create":
					if !pending.Load() || sent.Swap(true) || tc.response == 0 {
						t.Error("unexpected create or missing intent")
						w.WriteHeader(http.StatusBadRequest)
						return
					}
					if tc.response == http.StatusCreated {
						cancel()
						w.WriteHeader(tc.response)
						fmt.Fprint(w, `{"Id":"created"}`)
						return
					}
					w.WriteHeader(tc.response)
					fmt.Fprint(w, `{"message":"cannot create"}`)
				default:
					t.Errorf("unexpected inspect or start after cancellation: %s", r.URL)
					w.WriteHeader(http.StatusBadRequest)
				}
			}))
			t.Cleanup(engine.Close)
			client := New(engine.URL)
			t.Cleanup(func() { _ = client.Close() })
			spec := ContainerSpec{
				Name: "jd-spare-test", Image: image, NetworkMode: "none", RestartPolicy: "no", CapDrop: []string{"ALL"}, NoNewPrivileges: true,
				Labels: []LabelSpec{{Name: "io.just-dashboard.restore-check", Value: "1"}, {Name: "io.just-dashboard.restore-owner", Value: "test-owner"}},
				Mounts: []MountSpec{{Type: "bind", Source: "/staged/data", Target: "/data"}},
				Limits: ResourceLimits{MemoryMB: 512, MemorySwapMB: 512, CPUs: 1, PidsLimit: 128},
			}
			_, err := client.StartTrackedMoveSpare(ctx, spec, false, func(create bool) error {
				attempted.Store(true)
				if tc.response == 0 {
					return errors.New("could not persist intent")
				}
				pending.Store(create)
				return nil
			})
			if err == nil || !attempted.Load() || sent.Load() != (tc.response != 0) || pending.Load() != tc.needsCleanup {
				t.Fatalf("create attempted=%t sent=%t pending=%t err=%v", attempted.Load(), sent.Load(), pending.Load(), err)
			}
			if tc.response == http.StatusCreated && !errors.Is(err, context.Canceled) {
				t.Fatalf("lost caller cancellation: %v", err)
			}
		})
	}
}
