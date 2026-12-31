package api

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// The Overview keeps the resolver's summary for a minute: never one worked out
// from what another page was told before the resolver changed, nor one whose
// page had gone before it was read.
func TestTheOverviewsDNSSummaryIsNotKeptFromAnEarlierRead(t *testing.T) {
	bin := t.TempDir()
	server := filepath.Join(bin, "server")
	upstream := func(address string) {
		t.Helper()
		if err := os.WriteFile(server, []byte(address), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	for name, script := range map[string]string{
		"systemctl":  "#!/bin/sh\necho active\n",
		"resolvectl": "#!/bin/sh\nprintf 'Global\\n       Protocols: +LLMNR\\n     DNS Servers: %s\\n' \"$(cat '" + server + "')\"\n",
	} {
		if err := os.WriteFile(filepath.Join(bin, name), []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	upstream("192.0.2.1")
	s := testServer(t)
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	forget := func() {
		dnsSummaryCache.Lock()
		dnsSummaryCache.sum, dnsSummaryCache.at = nil, time.Time{}
		dnsSummaryCache.Unlock()
		hostexec.ForgetReads()
	}
	forget()
	t.Cleanup(forget)

	page := hostexec.WithSharedReads(t.Context())
	if _, err := hostexec.CombinedOnHost(page, "resolvectl", "status", "--no-pager"); err != nil {
		t.Fatal(err)
	}
	upstream("192.0.2.2")
	gone, leave := context.WithCancel(page)
	leave()
	_ = s.cachedDNSSummary(gone)
	if got := s.cachedDNSSummary(page).Upstreams; !slices.Equal(got, []string{"192.0.2.2"}) {
		t.Fatalf("kept %v", got)
	}
	upstream("192.0.2.3")
	if got := s.cachedDNSSummary(page).Upstreams; !slices.Equal(got, []string{"192.0.2.2"}) {
		t.Fatalf("within the minute %v", got)
	}
}
