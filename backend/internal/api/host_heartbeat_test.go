package api

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestHostHeartbeatDestination(t *testing.T) {
	for _, raw := range []string{
		"http://monitor.example/ping", "https://user:secret@host.example", "https://host.example/ping#secret",
		"https://localhost/", "https://127.0.0.1/", "https://10.0.0.1/", "https://100.64.0.2/", "https://169.254.169.254/",
		"https://[::ffff:127.0.0.1]/", "https://2130706433/", "https://host.example:/", "https://host.example:444/",
		"https://host.example/white space", "https://host.example/" + strings.Repeat("a", 2048),
	} {
		if validHeartbeatURL(raw) {
			t.Fatalf("accepted %q", raw)
		}
	}
	for _, raw := range []string{testHeartbeatURL, "https://hc-ping.com:443/id", "https://[2606:4700::1111]/ok"} {
		if !validHeartbeatURL(raw) {
			t.Fatalf("refused %q", raw)
		}
	}
}

type heartbeatTransport func(*http.Request) (*http.Response, error)

func (f heartbeatTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestHostHeartbeatOnlySendsThePingAndRedactsFailures(t *testing.T) {
	for _, code := range []int{200, 204, 301, 403, 500, 0} {
		calls := 0
		failure := pingHostMonitor(t.Context(), testHeartbeatURL, heartbeatTransport(func(r *http.Request) (*http.Response, error) {
			calls++
			if r.Method != "GET" || r.Body != nil || r.URL.String() != testHeartbeatURL || len(r.Header) != 1 || r.UserAgent() != "Just-Dashboard-Heartbeat" {
				t.Fatal("unexpected heartbeat contents")
			}
			if code == 0 {
				return nil, errors.New(testHeartbeatURL)
			}
			w := httptest.NewRecorder()
			w.Header().Set("Location", testHeartbeatURL+"/next")
			w.WriteHeader(code)
			w.WriteString(testHeartbeatURL)
			return w.Result(), nil
		}))
		if calls != 1 || (failure == "") != (code >= 200 && code < 300) || strings.Contains(failure, "secret-path") || strings.Contains(failure, "private-query") {
			t.Fatalf("HTTP %d: %d calls, wrong or sensitive result", code, calls)
		}
	}
}

func TestHostHeartbeatReplacesAnInFlightPingAndStops(t *testing.T) {
	h := testServer(t).modules.hostHeartbeat
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	if _, err := h.save(ctx, &hostHeartbeatConfig{URL: testHeartbeatURL, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.save(ctx, &hostHeartbeatConfig{Enabled: false}); err != nil {
		t.Fatal(err)
	}
	if _, err := h.ping(ctx, false); err == nil {
		t.Fatal("paused heartbeat sent")
	}
	started := make(chan string, 4)
	replaced := make(chan struct{})
	h.send = func(ctx context.Context, raw string) string {
		started <- raw
		if raw == testHeartbeatURL {
			<-ctx.Done()
			close(replaced)
			return ""
		}
		return "new monitor failed"
	}
	received := func(want string) {
		t.Helper()
		select {
		case got := <-started:
			if got != want {
				t.Fatal("wrong destination")
			}
		case <-time.After(5 * time.Second):
			t.Fatal("no ping")
		}
	}
	done := make(chan struct{})
	go func() { defer close(done); h.schedule(ctx, 100*time.Millisecond) }()
	if _, err := h.save(ctx, &hostHeartbeatConfig{Enabled: true}); err != nil {
		t.Fatal(err)
	}
	received(testHeartbeatURL)
	if _, err := h.ping(ctx, true); err == nil {
		t.Fatal("overlapping manual ping")
	}
	const next = "https://next.example/ping"
	if _, err := h.save(ctx, &hostHeartbeatConfig{URL: next, Enabled: true}); err != nil {
		t.Fatal(err)
	}
	received(next)
	<-replaced
	received(next)
	if view := h.view(ctx); view.LastSuccess != nil || view.LastAttempt == nil || view.Error != "new monitor failed" {
		t.Fatal(view)
	}
	if _, err := h.save(ctx, nil); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("worker survived shutdown")
	}
	if view := h.view(t.Context()); view.Configured || view.LastAttempt != nil || view.Error != "" {
		t.Fatal(view)
	}
}

// The name and the numeric address travel the same path as in production.
// Only the final socket and the test's root certificate are local substitutes.
type heartbeatTestNetwork struct {
	endpoint string
	answers  []netip.Addr
	dials    atomic.Int32
}

func (n *heartbeatTestNetwork) LookupNetIP(_ context.Context, network, name string) ([]netip.Addr, error) {
	if network != "ip" || name != "example.com" {
		return nil, errors.New("wrong name or network")
	}
	return n.answers, nil
}

func (n *heartbeatTestNetwork) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	n.dials.Add(1)
	if addr == "[2606:4700::1111]:443" {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	if network != "tcp" || addr != "1.1.1.1:443" {
		return nil, errors.New("did not pin address")
	}
	return (&net.Dialer{}).DialContext(ctx, network, n.endpoint)
}

func TestHostHeartbeatChecksEveryAddressAndVerifiesTLS(t *testing.T) {
	var receipts atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS == nil || r.TLS.ServerName != "example.com" || r.Host != "example.com" || r.URL.RequestURI() != "/ping?check=a%2Fb" || r.Method != "GET" || r.ContentLength != 0 || r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			t.Error("unexpected request")
		}
		receipts.Add(1)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()
	network := &heartbeatTestNetwork{endpoint: server.Listener.Addr().String(), answers: []netip.Addr{netip.MustParseAddr("1.1.1.1")}}
	const raw = "https://example.com/ping?check=a%2Fb"
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	tr := heartbeatTransportFor(ctx, network)
	defer tr.CloseIdleConnections()
	if tr.Proxy != nil {
		t.Fatal("a proxy could see the ping URL")
	}
	if err := pingHostMonitor(ctx, raw, tr); err == "" || receipts.Load() != 0 {
		t.Fatal("trusted an unrecognized certificate")
	}
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	trusted := heartbeatTransportFor(ctx, network)
	trusted.TLSClientConfig = &tls.Config{RootCAs: roots}
	defer trusted.CloseIdleConnections()
	if err := pingHostMonitor(ctx, raw, trusted); err != "" || receipts.Load() != 1 {
		t.Fatalf("ping did not arrive: %s", err)
	}
	network.answers = append(network.answers, netip.MustParseAddr("127.0.0.1"))
	if err := pingHostMonitor(ctx, raw, trusted); err == "" || receipts.Load() != 1 || network.dials.Load() != 2 {
		t.Fatal("dialed a mixed DNS answer")
	}

	// The first address accepts no traffic. The second must still receive
	// exactly one ping, with the original hostname and certificate checks.
	dual := &heartbeatTestNetwork{
		endpoint: server.Listener.Addr().String(),
		answers:  []netip.Addr{netip.MustParseAddr("2606:4700::1111"), netip.MustParseAddr("1.1.1.1")},
	}
	signal, stop := context.WithTimeout(t.Context(), 10*time.Second)
	defer stop()
	fallback := heartbeatTransportFor(signal, dual)
	fallback.TLSClientConfig = &tls.Config{RootCAs: roots}
	defer fallback.CloseIdleConnections()
	if err := pingHostMonitor(signal, raw, fallback); err != "" || receipts.Load() != 2 || dual.dials.Load() != 2 {
		t.Fatalf("unreachable IPv6 address kept the ping from the IPv4 address: %s", err)
	}
}
