package dockerx

import (
	"errors"
	"fmt"
	"net/http"
	"sync/atomic"
	"testing"
)

func TestRemoveVolumeChecksTheReviewedIdentityAtTheEngine(t *testing.T) {
	const path = "/v1.47/volumes/archive"
	const current = `{"Name":"archive","CreatedAt":"2026-12-01T10:00:00Z","Driver":"local",
		"Scope":"local","Mountpoint":"/volumes/archive","Options":{"o":"bind","device":"/srv/archive"}}`
	identity := VolumeIdentity{
		Name: "archive", CreatedAt: "2026-12-01T10:00:00Z", Driver: "local", Scope: "local",
		Mountpoint: "/volumes/archive", MountType: "bind", DataPath: "/srv/archive",
	}
	for _, tc := range []struct {
		name   string
		change func(*VolumeIdentity)
	}{
		{"same", nil},
		{"another name", func(v *VolumeIdentity) { v.Name = "other" }},
		{"recreated", func(v *VolumeIdentity) { v.CreatedAt = "2026-12-01T09:00:00Z" }},
		{"driver", func(v *VolumeIdentity) { v.Driver = "other" }},
		{"scope", func(v *VolumeIdentity) { v.Scope = "global" }},
		{"mount", func(v *VolumeIdentity) { v.MountType = "" }},
		{"mountpoint", func(v *VolumeIdentity) { v.Mountpoint = "/other" }},
		{"bind folder", func(v *VolumeIdentity) { v.DataPath = "/srv/other" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls atomic.Int32
			c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != path {
					t.Errorf("unexpected Engine path %s", r.URL.Path)
				}
				switch calls.Add(1) {
				case 1:
					if r.Method != http.MethodGet {
						t.Errorf("first call = %s, want inspect", r.Method)
					}
					fmt.Fprint(w, current)
				case 2:
					if r.Method != http.MethodDelete || r.URL.Query().Get("force") == "1" {
						t.Errorf("second call = %s %s, want ordinary removal", r.Method, r.URL)
					}
					w.WriteHeader(http.StatusNoContent)
				default:
					t.Errorf("unexpected Engine request %s %s", r.Method, r.URL)
				}
			})
			reviewed := identity
			if tc.change != nil {
				tc.change(&reviewed)
			}
			err := c.RemoveVolumeIfUnchanged(t.Context(), "archive", false, &reviewed)
			if tc.change != nil {
				if !errors.Is(err, ErrVolumeChanged) || calls.Load() != 1 {
					t.Fatalf("changed volume: err %v, %d Engine calls", err, calls.Load())
				}
			} else if err != nil || calls.Load() != 2 {
				t.Fatalf("same volume: err %v, %d Engine calls", err, calls.Load())
			}
		})
	}
}

func TestRemoveVolumeDoesNotFallBackToItsNameWhenInspectFails(t *testing.T) {
	for _, status := range []int{http.StatusOK, http.StatusNotFound, http.StatusInternalServerError} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet {
					t.Errorf("unexpected %s after an inconclusive inspect", r.Method)
				}
				w.WriteHeader(status)
				if status == http.StatusOK {
					fmt.Fprint(w, `{"Name":"archive","Driver":"local"}`)
				} else {
					fmt.Fprint(w, `{"message":"cannot inspect"}`)
				}
			})
			// Even a force request cannot turn an absent creation time into a match.
			expected := VolumeIdentity{Name: "archive", Driver: "local"}
			if err := c.RemoveVolumeIfUnchanged(t.Context(), "archive", true, &expected); err == nil {
				t.Fatal("removed a volume the Engine could not identify")
			}
		})
	}
}
