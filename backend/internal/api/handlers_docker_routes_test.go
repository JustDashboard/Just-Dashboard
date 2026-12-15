package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
)

// Two domains in front of one port are both a way in: the route names every
// site, each at its first server name, and keeps the first as the vhost the
// reasoning names.
func TestPortSitesNamesEverySiteInFrontOfAPort(t *testing.T) {
	vhosts := []proxysvc.VHost{
		{Name: "automations.example.test", Enabled: true, TLS: true, ServerNames: []string{"automations.example.test", "www.automations.example.test"}, Upstreams: []string{"127.0.0.1:5678"}},
		{Name: "hooks", Enabled: true, ServerNames: []string{"hooks.example.test"}, Upstreams: []string{"http://localhost:5678"}},
		{Name: "catch-all", Enabled: true, Upstreams: []string{"127.0.0.1:5678"}},
		{Name: "elsewhere", Enabled: true, ServerNames: []string{"other.example.test"}, Upstreams: []string{"127.0.0.1:9000"}},
		{Name: "switched-off", Enabled: false, ServerNames: []string{"off.example.test"}, Upstreams: []string{"127.0.0.1:5678"}},
	}
	sites := portSites(proxysvc.SitesForUpstreamPort(vhosts, 5678, "127.0.0.1"))
	want := []PortSite{
		{Name: "automations.example.test", URL: "https://automations.example.test", TLS: true},
		{Name: "hooks", URL: "http://hooks.example.test"},
		{Name: "catch-all"},
	}
	if len(sites) != len(want) {
		t.Fatalf("sites: %+v", sites)
	}
	for i := range want {
		if sites[i] != want[i] {
			t.Fatalf("site %d: %+v, want %+v", i, sites[i], want[i])
		}
	}
	if got := portSites(nil); len(got) != 0 {
		t.Fatalf("no site: %+v", got)
	}
}

// A port no site forwards to says nothing about sites, so the answer the page
// polls every ten seconds does not grow by an empty list per port.
func TestPortRouteLeavesOutSitesItHasNone(t *testing.T) {
	body, err := json.Marshal(PortRoute{HostPort: 9464, Protocol: "tcp"})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(body), `"sites"`) || strings.Contains(string(body), `"vhost"`) {
		t.Fatalf("route without a site: %s", body)
	}
	body, _ = json.Marshal(PortRoute{HostPort: 5678, VHost: "a", Sites: []PortSite{{Name: "a"}, {Name: "b", URL: "https://b.example.test", TLS: true}}})
	if !strings.Contains(string(body), `"sites":[{"name":"a"},{"name":"b","url":"https://b.example.test","tls":true}]`) {
		t.Fatalf("route with two sites: %s", body)
	}
}
