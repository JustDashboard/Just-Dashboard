package netpath

import (
	"context"
	"fmt"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
)

// Investigate assembles bounded owner reads. The tuple is pinned after native
// DNS and shared by route and probe, so DNS changes cannot substitute a
// different destination halfway through the evidence chain.
func Investigate(ctx context.Context, request Request, p Providers) (*Result, error) {
	req, err := Validate(request)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	result := &Result{Request: req, StartedAt: time.Now().UTC(), Addresses: []string{}, Evidence: []Evidence{}, Comparison: "No connection measurement was requested."}
	defer func() { result.EndedAt = time.Now().UTC() }()
	sourceName := p.SourceName
	if sourceName == "" {
		sourceName = req.SourceKind
	}
	in := &investigation{ctx: ctx, req: req, p: p, result: result, sourceName: sourceName}
	in.scope()
	dns := in.dnsEvidence()
	if in.address != "" {
		dns.Facts = append(dns.Facts, Fact{"Pinned destination", in.address})
	}
	result.Evidence = append(result.Evidence, dns)
	if in.address == "" {
		in.skipWithoutAddress()
		return result, nil
	}
	in.req.Address = in.address
	result.Scope.Address = in.address
	result.Evidence = append(result.Evidence, in.rulesEvidence(), in.routeEvidence())
	firewall, policy := in.firewallEvidence()
	result.Evidence = append(result.Evidence, firewall, in.natEvidence(), in.tunnelEvidence())
	proxy, owner, streamName := in.ownerEvidence()
	result.Evidence = append(result.Evidence, proxy, owner)
	if streamName != "" && p.Stream != nil {
		result.Evidence = append(result.Evidence, streamEvidence(ctx, streamName, p))
	}
	in.probe(policy, streamName)
	return result, nil
}

// investigation is one Investigate's request and what it has learnt so far,
// which each step of the evidence chain reads.
type investigation struct {
	ctx        context.Context
	req        Request
	p          Providers
	result     *Result
	sourceName string
	// address is the pinned destination every step after DNS uses.
	address    string
	selected   netx.RouteLookup
	routeKnown bool
}

func (in *investigation) scope() {
	req := in.req
	in.result.Scope = Scope{Vantage: "dashboard_host", Source: in.sourceName, SourceAddress: req.SourceAddress, Target: req.Target, Family: req.Family, Protocol: req.Protocol, Port: req.Port, Mark: req.Mark, Limitations: []string{"Snapshots are collected in sequence, not one atomic packet trace.", "Kernel route lookup uses the diagnostic UID and unspecified source port; another application's UID, marks or source port may select another route.", "Provider policy and remote service ownership remain unknown. An outbound TCP connection does not prove inbound access or TLS/application health."}}
	if req.SourceKind == "container" {
		in.result.Scope.Vantage = "container_network_namespace"
		in.result.Scope.Limitations = append(in.result.Scope.Limitations, "Container routing is the first leg. Host bridge/FORWARD/NAT and provider legs are not completely traced.")
	}
}

// dnsEvidence resolves the target and pins the destination address.
func (in *investigation) dnsEvidence() Evidence {
	req, result := in.req, in.result
	dns := evidence("dns", "DNS", in.sourceName, "Native resolver", "/network/dns")
	if literal, err := netip.ParseAddr(req.Target); err == nil {
		in.address = literal.Unmap().String()
		result.Addresses = append(result.Addresses, in.address)
		dns.Basis, dns.State, dns.Summary = Observed, "not_applicable", "The destination is a literal address; no DNS traffic was sent."
		return dns
	}
	if in.p.DNS == nil {
		dns.Summary = "Native resolver evidence is unavailable; no alternate resolver was queried."
		return dns
	}
	answer, err := in.p.DNS(in.ctx, req)
	if err != nil {
		dns.failure(err)
		return dns
	}
	dns.Basis, dns.State, dns.Summary, dns.Owner = Measured, "observed", answer.Summary, answer.Owner
	dns.Limitations = answer.Limits
	seen := map[string]bool{}
	for _, value := range answer.Addresses {
		ip, err := netip.ParseAddr(value)
		if err != nil || (req.Family == "inet") != ip.Unmap().Is4() || ip.IsUnspecified() || ip.IsMulticast() || ip.Zone() != "" {
			continue
		}
		value = ip.Unmap().String()
		if !seen[value] && len(result.Addresses) < 8 {
			seen[value] = true
			result.Addresses = append(result.Addresses, value)
		}
	}
	if req.Address != "" {
		if seen[req.Address] {
			in.address = req.Address
		} else {
			dns.State, dns.Summary = "unavailable", "The chosen address is absent from the current native DNS answer; no route or connection probe was attempted."
		}
	} else if len(result.Addresses) > 0 {
		in.address = result.Addresses[0]
	}
	return dns
}

// skipWithoutAddress says every later step was not queried.
func (in *investigation) skipWithoutAddress() {
	for _, item := range []struct{ id, title, owner, path string }{{"rules", "Policy rules", "Linux kernel", "/network/routing"}, {"route", "Kernel route", "Linux kernel", "/network/routing"}, {"firewall", "Firewall", "Host firewall", "/network/firewall"}, {"nat", "NAT", "Gateway / Docker", "/network/gateway"}, {"tunnel", "Tunnel / interface", "Interface manager", "/network/interfaces"}, {"proxy", "Proxy", "Proxy owner", "/proxy"}, {"owner", "Destination owner", "Listener owner", "/proxy/ports"}, {"probe", "Connection measurement", "Diagnostics", "/network/tools"}} {
		e := evidence(item.id, item.title, in.sourceName, item.owner, item.path)
		e.State, e.Summary = "skipped", "No selected destination address is available; this step was not queried."
		in.result.Evidence = append(in.result.Evidence, e)
	}
	in.result.Comparison = "No selected address exists; connectivity was not measured."
}

func (in *investigation) rulesEvidence() Evidence {
	rules := evidence("rules", "Policy rules", in.sourceName, "Linux kernel", "/network/routing")
	if in.p.Rules == nil {
		return rules
	}
	values, err := in.p.Rules(in.ctx, in.req.Family)
	if err != nil {
		rules.failure(err)
		return rules
	}
	rules.Basis, rules.State, rules.Summary = Observed, "observed", "Ordered native rules are listed as candidates. The kernel route query decides this tuple; this is not a per-rule packet trace."
	for _, r := range values[:min(32, len(values))] {
		rules.Facts = append(rules.Facts, Fact{fmt.Sprintf("Priority %d", r.Priority), fmt.Sprintf("from %s to %s · %s table %s · mark %s", r.From, r.To, r.Action, r.Table, r.Mark)})
		if len(r.UnknownSelectors) > 0 {
			rules.Limitations = append(rules.Limitations, fmt.Sprintf("Rule %d has additional selectors: %s.", r.Priority, strings.Join(r.UnknownSelectors, ", ")))
		}
	}
	if len(values) > 32 {
		rules.Limitations = append(rules.Limitations, "Only the first 32 ordered rules are displayed; the kernel query still evaluates its full rule set.")
	}
	return rules
}

func (in *investigation) routeEvidence() Evidence {
	route := evidence("route", "Kernel route", in.sourceName, "Linux kernel", "/network/routing")
	if in.p.Route == nil {
		return route
	}
	selected, err := in.p.Route(in.ctx, in.req)
	in.selected = selected
	if err != nil {
		route.failure(err)
		return route
	}
	in.routeKnown = true
	route.Basis, route.State = Observed, "observed"
	route.Summary = "The kernel selected a route for the pinned destination and requested tuple; no connectivity is implied."
	route.Facts = []Fact{{"Destination", in.address}, {"Interface", selected.Device}, {"Gateway", selected.Gateway}, {"Source", selected.Source}, {"Table", strconv.Itoa(selected.Table)}, {"Protocol / port", fmt.Sprintf("%s / %d", in.req.Protocol, in.req.Port)}}
	in.result.Scope.SourceAddress = selected.Source
	return route
}

func (in *investigation) firewallEvidence() (Evidence, netsec.TrafficPolicy) {
	req, selected := in.req, in.selected
	firewall := evidence("firewall", "Firewall", "host adapter", "Host firewall", "/network/firewall")
	policy := netsec.TrafficPolicy{Verdict: "unknown"}
	if in.p.Firewall == nil {
		return firewall, policy
	}
	status, err := in.p.Firewall(in.ctx)
	if err != nil {
		firewall.failure(err)
		return firewall, policy
	}
	direction := "out"
	if req.SourceKind == "container" {
		direction = "fwd"
		firewall.Scope = "host forwarding leg; container hooks unknown"
	}
	policy = netsec.ModelTrafficPolicy(status, selected.Source, in.address, req.Protocol, req.Port, direction)
	firewall.Summary, firewall.Limitations = policy.Summary, policy.Limitations
	if policy.Verdict != "unknown" {
		firewall.Basis, firewall.State = Modeled, "modeled"
	}
	if status != nil {
		firewall.Owner = string(status.Backend)
		firewall.Facts = append(firewall.Facts, Fact{"Adapter", string(status.Backend)}, Fact{"Direction", direction}, Fact{"Adapter prediction", policy.Verdict})
	}
	if selected.Local && req.SourceKind == "host" {
		firewall.Limitations = append(firewall.Limitations, "Local delivery also visits INPUT; its source/interface/state decisions are not covered by the OUTPUT prediction.")
	}
	return firewall, policy
}

func (in *investigation) natEvidence() Evidence {
	req := in.req
	nat := evidence("nat", "NAT", "host gateway inventory", "Gateway / Docker", "/network/gateway")
	nat.Summary = "NAT in foreign rules, Docker and upstream devices is unknown."
	if in.p.Gateway == nil {
		return nat
	}
	gateway, err := in.p.Gateway(in.ctx)
	if err != nil {
		nat.failure(err)
		return nat
	}
	if gateway == nil {
		return nat
	}
	nat.Basis, nat.State = Observed, "observed"
	nat.Facts = append(nat.Facts, Fact{"Owned gateway table loaded", strconv.FormatBool(gateway.Loaded)})
	for _, n := range gateway.NAT {
		prefix, err := netip.ParsePrefix(n.Source)
		src, e := netip.ParseAddr(in.selected.Source)
		if err == nil && e == nil && prefix.Contains(src) && n.Enabled {
			nat.Facts = append(nat.Facts, Fact{"Configured source NAT candidate", fmt.Sprintf("%s · source %s · egress %s · to %s", n.Name, n.Source, n.Interface, n.ToAddress)})
		}
	}
	for _, f := range gateway.Forwards {
		if f.Enabled && (f.Protocol == req.Protocol || f.Protocol == "both") && portInRange(req.Port, f.Ports) {
			nat.Facts = append(nat.Facts, Fact{"Configured forward candidate", fmt.Sprintf("%s · ingress %s · to %s:%s", f.Name, f.Interface, f.Target, f.TargetPort)})
		}
	}
	nat.Limitations = []string{"Candidates come from the desired owned spec and table presence. They do not prove this packet's ingress, exact active expression or translation.", "Container first-leg interface names are not host egress interfaces. The host/provider NAT leg remains unknown."}
	return nat
}

func (in *investigation) tunnelEvidence() Evidence {
	selected := in.selected
	tunnel := evidence("tunnel", "Tunnel / interface", in.sourceName, "Interface manager", "/network/interfaces")
	tunnel.Summary = "The egress interface owner is unknown."
	if in.req.SourceKind == "container" {
		tunnel.Basis, tunnel.State, tunnel.Owner = Observed, "observed", "Docker"
		tunnel.Summary = "The selected route belongs to this container's network namespace; host tunnel traversal is unknown."
		tunnel.Facts = append(tunnel.Facts, Fact{"Container egress", selected.Device})
		return tunnel
	}
	if in.p.Links == nil || !in.routeKnown {
		return tunnel
	}
	links, err := in.p.Links(in.ctx)
	if err != nil {
		tunnel.failure(err)
		return tunnel
	}
	for _, link := range links {
		if link.Name == selected.Device {
			tunnel.Basis, tunnel.State, tunnel.Owner = Observed, "observed", link.Owner
			tunnel.Summary = "Native interface metadata identifies this route's egress owner."
			tunnel.Facts = []Fact{{"Interface", link.Name}, {"Kind", link.Kind}, {"Owner", link.Owner}, {"State", link.State}}
			if link.Kind == "wireguard" || link.Kind == "tun" || link.Role == "tunnel" {
				tunnel.Limitations = append(tunnel.Limitations, "Tunnel interface selection does not prove peer handshake, remote exit policy or the underlay transport.")
			}
			break
		}
	}
	return tunnel
}

// ownerEvidence reads the local listener and proxy that own the destination,
// and names the native stream that owns the matched listener, whose
// configuration and backend legs are joined after it.
func (in *investigation) ownerEvidence() (proxy, owner Evidence, streamName string) {
	req, selected := in.req, in.selected
	proxy = evidence("proxy", "Proxy", "destination owner inventory", "Proxy owner", "/proxy")
	owner = evidence("owner", "Destination owner", "local host sockets", "Listener owner", "/proxy/ports")
	proxy.Summary, owner.Summary = "Remote or foreign proxy configuration is unknown.", "Remote service/process ownership is unknown."
	if req.SourceKind == "container" && selected.Local {
		owner.Scope, owner.Summary = in.sourceName, "The destination is local to this container namespace. Host socket ownership was not substituted for container attribution."
	}
	if !in.routeKnown || !selected.Local || req.SourceKind != "host" || in.p.Owners == nil {
		return proxy, owner, ""
	}
	snapshot, err := in.p.Owners(in.ctx)
	if err != nil {
		proxy.failure(err)
		owner.failure(err)
		return proxy, owner, ""
	}
	owner.Limitations, proxy.Limitations = snapshot.Limits, snapshot.Limits
	for _, listener := range snapshot.Listeners {
		if stream := in.readListener(listener, &proxy, &owner); stream != "" {
			streamName = stream
		}
	}
	if owner.Basis == Unknown {
		owner.Basis, owner.State, owner.Summary = Observed, "absent", "No matching local listener/publication was found in this snapshot; unreadable owners and later changes remain possible."
	}
	return proxy, owner, streamName
}

// readListener adds one listener of the snapshot to the owner and proxy
// evidence when it answers the destination, and returns its stream.
func (in *investigation) readListener(listener proxysvc.Listener, proxy, owner *Evidence) string {
	req := in.req
	bound, err := netip.ParseAddr(listener.Address)
	if err == nil && req.Family == "inet" && bound.Is6() && bound.IsUnspecified() && listener.Protocol == req.Protocol && int(listener.Port) == req.Port {
		owner.Basis, owner.State, owner.Summary = Modeled, "unknown", "An IPv6 wildcard listener may accept IPv4 if its socket enables dual stack; that socket setting is unverified."
		owner.Facts = append(owner.Facts, Fact{"Possible dual-stack owner", listener.Process})
		return ""
	}
	if err != nil || listener.Protocol != req.Protocol || int(listener.Port) != req.Port || bound.Unmap().Is4() != (req.Family == "inet") || !bound.IsUnspecified() && bound.Unmap().String() != in.address {
		return ""
	}
	owner.Basis, owner.State, owner.Summary = Observed, "observed", "A matching local listener or Docker publication was observed; this is not proof of remote reachability."
	owner.Facts = append(owner.Facts, Fact{"Process", listener.Process}, Fact{"Manager", listener.Manager + " " + listener.ManagerName})
	if listener.Container != nil {
		owner.Facts = append(owner.Facts, Fact{"Container", listener.Container.Name})
		owner.Owner, owner.OwnerPath = "Docker", "/docker"
	}
	if listener.Source != "" {
		owner.Facts = append(owner.Facts, Fact{"Publication source", listener.Source})
	}
	for _, site := range listener.Routes {
		proxy.Basis, proxy.State, proxy.Summary = Modeled, "modeled", "Configured proxy sites reference this listener. Site loading and request handling are not measured here."
		proxy.Facts = append(proxy.Facts, Fact{"Configured site", site.Site + " · " + site.ServerName})
		if policy := sitePolicyFact(in.ctx, in.p, site.Site); policy != "" {
			proxy.Facts = append(proxy.Facts, Fact{"Service policy of " + site.Site, policy})
			proxy.Limitations = appendOnce(proxy.Limitations, "A site's service policy applies to requests that reach this port through the site; a direct connection to the port meets none of it.")
		}
	}
	if listener.Stream != "" || listener.ServedSites > 0 {
		proxy.Basis, proxy.State = Modeled, "modeled"
		proxy.Summary = "Native proxy inventory associates this listener with a stream or configured sites; application routing remains unmeasured."
		proxy.Facts = append(proxy.Facts, Fact{"Stream", listener.Stream}, Fact{"Configured sites", strconv.Itoa(listener.ServedSites)})
	}
	return listener.Stream
}

// probe measures the connection when asked, and joins the stream's record
// of a connection that reached a stream's listener: nginx logs where it
// forwarded it when it closes.
func (in *investigation) probe(policy netsec.TrafficPolicy, streamName string) {
	req, result, selected := in.req, in.result, in.selected
	probe := evidence("probe", "Connection measurement", in.sourceName, "Diagnostics", "/network/tools")
	var sent time.Time
	traversed := false
	probe.State, probe.Summary = "not_requested", "No TCP connection was attempted."
	if req.Measure {
		switch {
		case !in.routeKnown:
			probe.State, probe.Summary = "skipped", "No usable selected route exists; a connection probe was not attempted."
		case req.Protocol != "tcp":
			probe.State, probe.Summary = "unsupported", "UDP reachability requires an application response; a UDP connect/send would not prove a listener. No TCP substitute was sent."
		case req.Mark != "":
			probe.State, probe.Summary = "unsupported", "The bounded TCP adapter cannot reproduce an explicit socket mark. No unmarked substitute was sent."
		case in.p.Probe == nil:
			probe.State, probe.Summary = "unavailable", "The selected source probe adapter is unavailable."
		default:
			req.SourceAddress = selected.Source
			sent = time.Now()
			measurement, err := in.p.Probe(in.ctx, req)
			traversed = err == nil && measurement != nil && measurement.OK && streamName != "" && in.p.StreamSession != nil
			result.Measurement = measurement
			if err != nil {
				probe.failure(err)
			} else if measurement != nil {
				probe.Basis, probe.State = Measured, "failed"
				probe.Summary = "TCP did not connect from this source at this time; the failure does not identify the blocking layer."
				if measurement.OK {
					probe.State, probe.Summary = "connected", "TCP connected from this source at this time."
				}
				probe.Facts = []Fact{{"Pinned destination", in.address}, {"Source address", selected.Source}, {"Duration", measurement.Duration}, {"Probe detail", measurement.Error}}
				result.Comparison = fmt.Sprintf("Host firewall adapter prediction: %s. Selected-source TCP measurement: %s. Unknown foreign/provider/application layers remain unknown.", policy.Verdict, probe.State)
				probe.Limitations = []string{"A successful TCP handshake does not prove TLS, authentication, HTTP, UDP or inbound/provider reachability."}
			}
		}
		if probe.Basis != Measured {
			result.Comparison = "The selected-source connection was not measured. " + probe.Summary
		}
	}
	result.Evidence = append(result.Evidence, probe)
	if traversed {
		result.Evidence = append(result.Evidence, streamTraversal(in.ctx, streamName, selected.Source, sent, in.p))
	}
}

func portInRange(port int, raw string) bool {
	first, last, ranged := strings.Cut(raw, "-")
	low, err := strconv.Atoi(first)
	if err != nil {
		return false
	}
	if !ranged {
		return port == low
	}
	high, err := strconv.Atoi(last)
	return err == nil && port >= low && port <= high
}
