package proxysvc

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

func caddyHostnames(value any) []string {
	names := []string{}
	switch node := value.(type) {
	case map[string]any:
		if hosts, ok := node["host"].([]any); ok {
			for _, host := range hosts {
				if name, ok := host.(string); ok {
					names = append(names, name)
				}
			}
		}
		for _, child := range node {
			names = append(names, caddyHostnames(child)...)
		}
	case []any:
		for _, child := range node {
			names = append(names, caddyHostnames(child)...)
		}
	}
	return names
}

func (c *dockerCaddy) vhosts(ctx context.Context) ([]VHost, error) {
	active, err := c.command(ctx, "", "wget", "-qO-", "http://127.0.0.1:2019/config/")
	if err != nil {
		return nil, err
	}
	var config any
	if json.Unmarshal(active, &config) != nil {
		return nil, errors.New("could not read Caddy route inventory")
	}
	hosts := map[string]bool{}
	for _, name := range caddyHostnames(config) {
		hosts[name] = true
	}
	// Missing managed storage means this is an existing, unintegrated
	// server, which has no routes to list. Every route is read in one exec.
	routes, err := c.readRoutes(ctx, false)
	if err != nil {
		return nil, err
	}
	sites := []VHost{}
	for _, route := range routes.Routes {
		path, content := route.Path, route.Content
		if !strings.HasPrefix(content, "# Managed by Just Dashboard\n") {
			continue
		}
		// Adapt the closed managed fragment so inventory follows Caddy's parser.
		adapted, err := c.command(ctx, content, "caddy", "adapt", "--config", "-", "--adapter", "caddyfile")
		if err != nil {
			return nil, err
		}
		var own any
		if json.Unmarshal(adapted, &own) != nil {
			return nil, ErrInvalidConf
		}
		// Once each: a service domain is named by its site block and again
		// by the matcher that sends it to its service.
		names := []string{}
		for _, name := range caddyHostnames(own) {
			names = appendNew(names, name)
		}
		enabled := len(names) > 0
		for _, name := range names {
			enabled = enabled && hosts[name]
			delete(hosts, name)
		}
		site := VHost{Name: strings.TrimSuffix(filepath.Base(path), ".caddy"), Kind: KindCaddy, Enabled: enabled, ServerNames: names, TLS: caddyRouteServesTLS(content), Listen: []string{"80", "443"}, Upstreams: []string{}}
		if targets, ok := parseDockerCaddyTargets(content); ok {
			for _, target := range targets {
				site.Upstreams = append(site.Upstreams, target.upstream())
			}
		}
		// A deployment's route is in maintenance while its switch file is
		// there, as on nginx; the matcher every route carries says nothing.
		if pages, err := dockerCaddyPagesDir(site.Name); err == nil && strings.Contains(content, " try_files /"+maintenanceSwitchFile+"\n") {
			if _, on, err := c.read(ctx, pages+"/"+maintenanceSwitchFile); err == nil {
				site.Maintenance = on
			}
		}
		sites = append(sites, site)
	}
	for name := range hosts {
		sites = append(sites, VHost{Name: "docker-caddy:" + c.Name + ":" + name, Kind: KindCaddy, Enabled: true, ServerNames: []string{name}, Listen: []string{"80", "443"}, Upstreams: []string{}})
	}
	return sites, nil
}

// caddyRouteServesTLS says whether any site address of a managed route is
// served over HTTPS: an address without the http:// a plain name carries.
// A route's names may be split across a TLS block and a plain one.
func caddyRouteServesTLS(content string) bool {
	for _, line := range strings.Split(content, "\n") {
		if !strings.HasSuffix(line, " {") || strings.HasPrefix(line, " ") || strings.HasPrefix(line, "#") {
			continue
		}
		for _, address := range strings.Split(strings.TrimSuffix(line, " {"), ",") {
			if address = strings.TrimSpace(address); address != "" && !strings.HasPrefix(address, "http://") {
				return true
			}
		}
	}
	return false
}

// IngressRouteNames lists the routes the Docker Caddy ingress holds for
// deployments, by the name their request record is kept under, or none on a
// host without the ingress. One listing of the routes directory rather than
// the inventory's adapt per route, because the overview asks every poll —
// and that listing is an exec in the ingress container, which the overview's
// request record asks for every ten seconds a tab, so a listing stands for
// ingressRoutesFor. A route the dashboard adds, puts back or takes away
// forgets it (forgetIngressRoutes), so the next ask lists it again; only a
// route written into the container by hand waits out the rest of it.
func (s *Service) IngressRouteNames(ctx context.Context) ([]string, error) {
	if names, ok := s.ingressRoutes.get(time.Now()); ok {
		return names, nil
	}
	asked := s.ingressRoutes.generation()
	names, err := s.listIngressRoutes(ctx)
	if err == nil {
		s.ingressRoutes.put(names, time.Now(), asked)
	}
	return names, err
}

// forgetIngressRoutes drops the listing once a route has changed. Deferred
// by every verb that writes or removes a route, so it runs after the change,
// whether the change went through or failed half way.
func (s *Service) forgetIngressRoutes() { s.ingressRoutes.forget() }

// ingressRoutesFor is how long a listing of the ingress's routes stands.
const ingressRoutesFor = 15 * time.Second

type ingressRouteCache struct {
	mu    sync.Mutex
	names []string
	at    time.Time
	// gen counts the forgets, so a listing that began before a route
	// changed is not kept as if it were read after.
	gen uint64
}

func (c *ingressRouteCache) generation() uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.gen
}

func (c *ingressRouteCache) forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.names, c.at = nil, time.Time{}
	c.gen++
}

func (c *ingressRouteCache) get(now time.Time) ([]string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.at.IsZero() || now.Sub(c.at) >= ingressRoutesFor || now.Before(c.at) {
		return nil, false
	}
	return append([]string{}, c.names...), true
}

// put keeps a listing that began at generation asked, unless a route has
// changed since then.
func (c *ingressRouteCache) put(names []string, now time.Time, asked uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.gen != asked {
		return
	}
	c.names, c.at = append([]string{}, names...), now
}

func (s *Service) listIngressRoutes(ctx context.Context) ([]string, error) {
	edge, err := s.dockerCaddy(ctx)
	if err != nil || edge == nil {
		return nil, err
	}
	raw, err := edge.command(ctx, "", "sh", "-c", `if [ -d "$1" ]; then find "$1" -maxdepth 1 -type f -name 'just-dashboard-*.caddy'; fi`, "sh", dockerCaddyRoot+"/routes")
	if err != nil {
		return nil, err
	}
	names := []string{}
	for _, path := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		name := strings.TrimSuffix(filepath.Base(path), ".caddy")
		if path != "" && deploymentRoute(name) {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	return names, nil
}
