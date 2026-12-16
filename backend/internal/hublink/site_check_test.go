package hublink

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

// DNS is controlled and all connections terminate at a local fixture, while
// the production rule still checks the exact addresses sent to the dialer.
type siteTestHost struct {
	lookup func(context.Context, string) ([]netip.Addr, error)
	dial   func(context.Context, string) (net.Conn, error)
}

func (h *siteTestHost) LookupNetIP(ctx context.Context, network, host string) ([]netip.Addr, error) {
	if network != "ip" {
		return nil, errors.New("must ask for both families")
	}
	if h.lookup == nil {
		return []netip.Addr{netip.MustParseAddr("1.1.1.1")}, nil
	}
	return h.lookup(ctx, host)
}

func (h *siteTestHost) DialContext(ctx context.Context, network, addr string) (net.Conn, error) {
	if network != "tcp" {
		return nil, errors.New("expected TCP")
	}
	return h.dial(ctx, addr)
}

func siteFixture(s *httptest.Server) *siteTestHost {
	return &siteTestHost{dial: func(ctx context.Context, addr string) (net.Conn, error) {
		if _, err := netip.ParseAddrPort(addr); err != nil {
			return nil, err
		}
		return (&net.Dialer{}).DialContext(ctx, "tcp", s.Listener.Addr().String())
	}}
}

func runSiteCheck(t *testing.T, h *siteTestHost, raw, word string, valid bool) map[string]any {
	t.Helper()
	k := siteCheckKinds(h, "0.9.23")[0]
	v, err := k.Parse(map[string]any{"url": raw, "word": word, "certValid": valid, "expect": "2xx", "timeout": json.Number("2")})
	if err != nil {
		t.Fatal(err)
	}
	res, err := k.Run(t.Context(), accountlink.CommandContext{}, v)
	if err != nil {
		t.Fatal(err)
	}
	data := res.Data
	if data["ok"] != (data["failure"] == nil) || data["redirects"] == nil || res.Output != "" {
		t.Fatalf("site result = %+v", res)
	}
	return data
}

func TestSiteCheckVetsEveryAddressBeforeAnyConnection(t *testing.T) {
	for _, ip := range []string{"192.0.0.9", "192.88.99.1", "198.51.100.1", "240.0.0.1", "64:ff9b:1::1", "100::1",
		"2001:1ff::1", "2606:4700::1111%eth0", "::ffff:1.1.1.1%eth0", "::ffff:100.64.0.1"} {
		h := &siteTestHost{
			lookup: func(context.Context, string) ([]netip.Addr, error) {
				return []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr(ip)}, nil
			},
			dial: func(context.Context, string) (net.Conn, error) {
				t.Errorf("dial before rejecting %s", ip)
				return nil, errors.New("unexpected connection")
			},
		}
		got := runSiteCheck(t, h, "https://shop.example/", "", true)
		if got["failure"] != "blocked" || got["redirects"] != 0 || len(got) != 3 {
			t.Errorf("%s: %+v", ip, got)
		}
	}
	if publicSiteAddress(netip.Addr{}) {
		t.Error("invalid address is public")
	}
}

func TestSiteCheckPinsOneAnswerAndResolvesAgainEvenOnARelativeRedirect(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != "shop.example:8080" {
			t.Errorf("Host = %s", r.Host)
		}
		http.Redirect(w, r, "/again", 302)
	}))
	defer s.Close()
	h := siteFixture(s)
	var lookups, dials atomic.Int32
	h.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		if host != "shop.example" {
			t.Errorf("lookup %q", host)
		}
		if lookups.Add(1) == 1 {
			return []netip.Addr{netip.MustParseAddr("2606:4700::1111"), netip.MustParseAddr("::ffff:1.1.1.1")}, nil
		}
		return []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("169.254.169.254")}, nil
	}
	dial := h.dial
	h.dial = func(ctx context.Context, addr string) (net.Conn, error) {
		if dials.Add(1) == 1 {
			if addr != "[2606:4700::1111]:8080" {
				t.Errorf("first dial = %s", addr)
			}
			return nil, errors.New("try next address")
		}
		if addr != "1.1.1.1:8080" {
			t.Errorf("second dial = %s", addr)
		}
		return dial(ctx, addr)
	}
	got := runSiteCheck(t, h, "http://shop.example:8080/start", "", true)
	if got["failure"] != "blocked" || got["redirects"] != 1 || lookups.Load() != 2 || dials.Load() != 2 || len(got) != 3 {
		t.Errorf("lookups %d, dials %d, got %+v", lookups.Load(), dials.Load(), got)
	}
}

func TestSiteCheckRedirectsDoNotCarryCredentialsOrReuseConnections(t *testing.T) {
	t.Setenv("HTTP_PROXY", "http://127.0.0.1:1")
	var requests atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != "GET" || r.ContentLength != 0 || !r.Close || r.UserAgent() != "just-dashboard/0.9.23 site-check" || r.Header.Get("Accept") != "*/*" {
			t.Errorf("request = %+v", r)
		}
		for _, key := range []string{"Cookie", "Referer", "Authorization", "Proxy-Authorization"} {
			if v := r.Header.Get(key); v != "" {
				t.Errorf("%s = %q", key, v)
			}
		}
		if to := r.URL.Query().Get("to"); to != "" {
			w.Header().Set("Location", to)
			w.WriteHeader(302)
			return
		}
		n, _ := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/"))
		if n == 5 {
			fmt.Fprint(w, "Site ready")
			return
		}
		w.Header().Set("Set-Cookie", "id=private; Path=/")
		w.Header().Set("Location", fmt.Sprintf("/%d#section", n+1))
		w.WriteHeader([]int{301, 302, 303, 307, 308}[max(n, 0)])
	}))
	defer s.Close()
	h := siteFixture(s)
	h.lookup = func(_ context.Context, host string) ([]netip.Addr, error) {
		t.Errorf("an IP literal was resolved as a name: %s", host)
		return nil, errors.New("unexpected lookup")
	}
	const target = "http://203.0.114.7/"
	got := runSiteCheck(t, h, target+"0", "ready", true)
	if got["ok"] != true || got["redirects"] != 5 || got["status"] != 200 || got["ms"] == nil || got["word"] != true || len(got) != 5 || requests.Load() != 6 {
		t.Fatalf("five hops: %+v, requests %d", got, requests.Load())
	}
	got = runSiteCheck(t, h, target+"-1", "", true)
	if got["failure"] != "redirects" || got["redirects"] != 5 || len(got) != 3 || requests.Load() != 12 {
		t.Fatalf("sixth redirect: %+v, requests %d", got, requests.Load())
	}
	for to, why := range map[string]string{
		"//10.0.0.1/": "blocked", "http://[::ffff:169.254.169.254]/": "blocked",
		"https://LOCALHOST./": "blocked", "https://app.localhost/": "blocked",
		"https://localho\u017ft/":  "redirects",
		"https://guest@localhost/": "blocked", "ftp://app.LOCALHOST./": "blocked",
		"http://127.0.0.1:0/": "blocked", "ftp://[::1]/": "blocked",
		"http://[fd7a:115c:a1e0::1]/": "blocked", "http://[2606:4700::1%25eth0]/": "blocked",
		"http://0x7f000001/": "redirects", "ftp://example.com": "redirects", "http://%": "redirects",
		"http://a:b@shop.example": "redirects", "//ex_ample.com": "redirects", "https://example.com:0": "redirects",
	} {
		before := requests.Load()
		got := runSiteCheck(t, h, target+"?to="+url.QueryEscape(to), "", true)
		if got["failure"] != why || got["redirects"] != 1 || len(got) != 3 || requests.Load() != before+1 {
			t.Errorf("redirect to %s: %+v", to, got)
		}
	}
}

func TestSiteCheckTLS(t *testing.T) {
	s := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.TLS.ServerName != "shop.example" || r.TLS.Version < tls.VersionTLS12 {
			t.Error("lost the hostname or TLS floor")
		}
		w.WriteHeader(204)
	}))
	defer s.Close()
	h := siteFixture(s)
	const raw = "https://shop.example/"
	if got := runSiteCheck(t, h, raw, "", true); got["failure"] != "certificate" || len(got) != 3 {
		t.Errorf("untrusted: %+v", got)
	}
	if got := runSiteCheck(t, h, raw, "", false); got["ok"] != true || got["certExpiresAt"] != s.Certificate().NotAfter.Unix() || got["status"] != 204 || len(got) != 5 {
		t.Errorf("expiry only: %+v", got)
	}
	old := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("accepted TLS 1.1") }))
	old.TLS = &tls.Config{MinVersion: tls.VersionTLS10, MaxVersion: tls.VersionTLS11}
	old.StartTLS()
	defer old.Close()
	if got := runSiteCheck(t, siteFixture(old), raw, "", false); got["failure"] != "tls" || len(got) != 3 {
		t.Errorf("TLS 1.1: %+v", got)
	}
}

func TestSiteCheckNetworkFailures(t *testing.T) {
	for _, tc := range []struct {
		ip, why string
		err     error
	}{
		{"", "dns", nil},
		{"", "dns", errors.New("unknown host")},
		{"", "timeout", context.DeadlineExceeded},
		{"1.1.1.1", "connect", errors.New("offline")},
		{"1.1.1.1", "timeout", context.DeadlineExceeded},
	} {
		h := &siteTestHost{
			lookup: func(context.Context, string) ([]netip.Addr, error) {
				if tc.ip == "" {
					return nil, tc.err
				}
				return []netip.Addr{netip.MustParseAddr(tc.ip)}, nil
			},
			dial: func(context.Context, string) (net.Conn, error) { return nil, tc.err },
		}
		if got := runSiteCheck(t, h, "http://shop.example/", "", true); got["failure"] != tc.why || len(got) != 3 {
			t.Errorf("%+v: %+v", tc, got)
		}
	}
}

func TestSiteCheckBoundsHeadersAndTimesOutDuringTheBody(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/large":
			w.Header().Set("X-Padding", strings.Repeat("x", 64<<10))
			w.WriteHeader(200)
		case "/redirect":
			http.Redirect(w, r, "/slow", 302)
		default:
			w.WriteHeader(200)
			w.(http.Flusher).Flush()
			<-r.Context().Done()
		}
	}))
	defer s.Close()
	h := siteFixture(s)
	if got := runSiteCheck(t, h, "http://shop.example/large", "", true); got["failure"] != "connect" || len(got) != 3 {
		t.Errorf("large headers: %+v", got)
	}
	u, _ := url.Parse("http://shop.example/redirect")
	c := siteCheck{url: u, expect: "2xx", word: "ok", timeout: time.Second}
	res, err := c.run(t.Context(), h, "test")
	if err != nil || res.Data["failure"] != "timeout" || res.Data["status"] != 200 || res.Data["redirects"] != 1 || res.Data["ms"] == nil || len(res.Data) != 5 {
		t.Errorf("body timeout: %+v, %v", res, err)
	}
}

func TestSiteCheckReadsOnlyForAMatchingStatusAndAWord(t *testing.T) {
	for _, tc := range []struct {
		status        int
		word, failure string
		read          int
		match         any
	}{
		{503, "ready", "status", 0, nil},
		{200, "", "", 0, nil},
		{200, "ready", "", siteBodyLimit, true},
		{200, "Ready", "word", siteBodyLimit, false},
		{200, "ready!", "word", siteBodyLimit, false},
	} {
		body := strings.NewReader(strings.Repeat("x", siteBodyLimit-5) + "ready!")
		resp := &http.Response{StatusCode: tc.status, Body: io.NopCloser(body)}
		data := map[string]any{}
		c := siteCheck{expect: "2xx", word: tc.word}
		why := c.readSite(t.Context(), resp, data)
		if why != tc.failure || data["word"] != tc.match || body.Len() != siteBodyLimit+1-tc.read {
			t.Errorf("%+v: failure %q, data %+v, %d bytes left", tc, why, data, body.Len())
		}
	}
}

func TestSiteCheckNeverSearchesAnUpgradedConnection(t *testing.T) {
	conn := strings.NewReader("ready")
	resp := &http.Response{StatusCode: http.StatusSwitchingProtocols, Body: io.NopCloser(conn)}
	c := siteCheck{expect: "1xx", word: "ready"}
	data := map[string]any{}
	if why := c.readSite(t.Context(), resp, data); why != "word" || data["word"] != nil || conn.Len() != 5 {
		t.Errorf("failure %q, data %+v, %d bytes left", why, data, conn.Len())
	}
}

func TestSiteCheckUnsupportedFamilyDoesNotHideAConnectionFailure(t *testing.T) {
	h := &siteTestHost{
		lookup: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("2606:4700::1111")}, nil
		},
		dial: func(_ context.Context, addr string) (net.Conn, error) {
			if addr == "1.1.1.1:80" {
				return nil, errors.New("connection refused")
			}
			return nil, syscall.EAFNOSUPPORT
		},
	}
	if got := runSiteCheck(t, h, "http://shop.example/", "", true); got["failure"] != "connect" {
		t.Errorf("got %+v", got)
	}
	if _, err := DialPublicSite(t.Context(), h, "[2606:4700::1111]:80"); !errors.Is(err, errSiteUnsupported) {
		t.Errorf("IPv6 only: %v", err)
	}
}
