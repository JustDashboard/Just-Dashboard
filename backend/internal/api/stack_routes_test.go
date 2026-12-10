package api

import (
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
)

// A stack's ports are traced as a container's are, once a way in: the IPv4
// and IPv6 halves of a binding on every interface are one, two replicas of a
// scaled service publishing the same port are one, and a service that was
// never created publishes nothing.
func TestStackPortRoutesTraceEachWayInOnce(t *testing.T) {
	services := []dockerx.ComposeService{
		{Name: "web", Container: "w1", State: "running", Ports: []dockerx.Port{
			{IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
			{IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
		}},
		{Name: "web", Container: "w2", State: "running", Ports: []dockerx.Port{
			{IP: "0.0.0.0", PrivatePort: 80, PublicPort: 8080, Type: "tcp"},
		}},
		{Name: "api", Container: "a1", State: "running", Ports: []dockerx.Port{
			{IP: "127.0.0.1", PrivatePort: 3000, PublicPort: 3000, Type: "tcp"},
			// Exposed and not published: not a way in.
			{PrivatePort: 9229, Type: "tcp"},
		}},
		{Name: "search", Missing: true, Ports: []dockerx.Port{}},
	}
	vhosts := []proxysvc.VHost{{Name: "shop.example.com", Enabled: true, Upstreams: []string{"127.0.0.1:3000"}}}
	fw := &netsec.FirewallStatus{Backend: netsec.BackendUFW, Available: true, Enabled: true}

	routes := stackPortRoutes(services, vhosts, fw)
	if len(routes) != 2 {
		t.Fatalf("want one route for api and one for web, got %+v", routes)
	}
	api, web := routes[0], routes[1]
	if api.Service != "api" || api.HostPort != 3000 || api.Reach != reachProxied || api.VHost != "shop.example.com" {
		t.Errorf("api's loopback port is reached through its proxy site: %+v", api)
	}
	if web.Service != "web" || web.HostPort != 8080 || web.Scope != string(dockerx.ScopeAll) {
		t.Errorf("web's port is on every interface: %+v", web)
	}
	if !web.Firewall.DockerBypass {
		t.Errorf("ufw does not govern a port Docker publishes on every interface: %+v", web.Firewall)
	}
}

// A host with no firewall to read says so rather than reporting silence as safety.
func TestStackPortRoutesWithNoFirewall(t *testing.T) {
	routes := stackPortRoutes([]dockerx.ComposeService{
		{Name: "db", State: "running", Ports: []dockerx.Port{{IP: "0.0.0.0", PrivatePort: 5432, PublicPort: 5432, Type: "tcp"}}},
	}, nil, nil)
	if len(routes) != 1 || routes[0].Firewall.Known || routes[0].Firewall.Verdict != "unknown" {
		t.Fatalf("an unread firewall is unknown: %+v", routes)
	}
}
