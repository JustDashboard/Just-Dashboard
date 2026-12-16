package hublink

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
)

const (
	siteRedirectLimit = 5
	siteBodyLimit     = 1 << 20
)

var (
	errSiteUnsupported = errors.New("this server cannot make site checks")
	errSiteBlocked     = errors.New("non-public site address")
	errSiteDNS         = errors.New("site name did not resolve")
	errSiteTLS         = errors.New("site handshake failed")
)

func siteUnsupported(err error) bool {
	return errors.Is(err, errors.ErrUnsupported) || errors.Is(err, syscall.EAFNOSUPPORT) ||
		errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES)
}

// DialPublicSite checks the entire answer before trying its first address. A second
// lookup, including one by a dialer handed a hostname, could change it.
func DialPublicSite(ctx context.Context, h SiteCheckHost, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil {
		return nil, errSiteBlocked
	}
	var addrs []netip.Addr
	if ip, err := netip.ParseAddr(host); err == nil {
		addrs = []netip.Addr{ip}
	} else {
		addrs, err = h.LookupNetIP(ctx, "ip", host)
		if siteUnsupported(err) {
			return nil, errSiteUnsupported
		}
		if err != nil || len(addrs) == 0 {
			return nil, errors.Join(errSiteDNS, err)
		}
	}
	for _, a := range addrs {
		if !publicSiteAddress(a) {
			return nil, errSiteBlocked
		}
	}
	// A refused TCP connection is still a reading, even if the host
	// cannot use the address family of the last answer.
	last := errSiteUnsupported
	for _, a := range addrs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		conn, err := h.DialContext(ctx, "tcp", net.JoinHostPort(a.Unmap().String(), port))
		if err == nil {
			return conn, nil
		}
		if !siteUnsupported(err) {
			last = err
		}
	}
	return nil, last
}

// Use the run's deadline even for a dial the transport would detach from
// the request. Finish TLS here to distinguish every handshake error from a
// TCP failure without matching error text.
func (c siteCheck) transport(ctx context.Context, h SiteCheckHost) *http.Transport {
	return &http.Transport{
		DisableKeepAlives:      true,
		MaxResponseHeaderBytes: 64 << 10,
		DialContext: func(_ context.Context, _, addr string) (net.Conn, error) {
			return DialPublicSite(ctx, h, addr)
		},
		DialTLSContext: func(_ context.Context, _, addr string) (net.Conn, error) {
			conn, err := DialPublicSite(ctx, h, addr)
			if err != nil {
				return nil, err
			}
			host, _, _ := net.SplitHostPort(addr)
			secure := tls.Client(conn, &tls.Config{
				ServerName: host,
				MinVersion: tls.VersionTLS12,
				// The signed check may ask for expiry alone, even on an
				// expired or untrusted certificate. No credentials are sent.
				InsecureSkipVerify: !c.certValid,
			})
			if err := secure.HandshakeContext(ctx); err != nil {
				conn.Close()
				return nil, errors.Join(errSiteTLS, err)
			}
			return secure, nil
		},
	}
}

func siteNetworkFailure(ctx context.Context, err error) string {
	var cert *tls.CertificateVerificationError
	var ne net.Error
	switch {
	case errors.Is(err, errSiteBlocked):
		return "blocked"
	case ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()):
		return "timeout"
	case errors.Is(err, errSiteDNS):
		return "dns"
	case errors.As(err, &cert):
		return "certificate"
	case errors.Is(err, errSiteTLS):
		return "tls"
	default:
		return "connect"
	}
}

// RoundTrip sends exactly one GET, without a cookie jar, environment proxy
// or automatic redirects. Every hop gets a new request and connection, even
// if Location refers back to the same host.
func (c siteCheck) run(ctx context.Context, h SiteCheckHost, agent string) (accountlink.Answer, error) {
	start := time.Now()
	ctx, cancel := context.WithDeadline(ctx, start.Add(c.timeout))
	defer cancel()
	tr := c.transport(ctx, h)
	defer tr.CloseIdleConnections()
	data := map[string]any{"ok": false}
	answer := accountlink.Answer{Data: data}
	u := c.url
	for redirects := 0; ; redirects++ {
		data["redirects"] = redirects
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
		if err != nil {
			return accountlink.Answer{}, errors.New("could not build the site check request")
		}
		req.Header.Set("User-Agent", agent)
		req.Header.Set("Accept", "*/*")
		resp, err := tr.RoundTrip(req)
		if err != nil {
			if errors.Is(err, errSiteUnsupported) {
				return accountlink.Answer{}, accountlink.RefuseWith(accountlink.ReasonNotSupported, "%s", errSiteUnsupported)
			}
			data["failure"] = siteNetworkFailure(ctx, err)
			return answer, nil
		}
		location := siteRedirect(resp)
		if location == "" {
			data["ms"] = min(time.Since(start).Milliseconds(), 30000)
			if why := c.readSite(ctx, resp, data); why != "" {
				data["failure"] = why
			} else {
				data["ok"] = true
			}
			return answer, nil
		}
		resp.Body.Close()
		if redirects == siteRedirectLimit {
			data["failure"] = "redirects"
			return answer, nil
		}
		data["redirects"] = redirects + 1
		u, err = u.Parse(location)
		if err != nil {
			data["failure"] = "redirects"
			return answer, nil
		}
		// As on the hub, a fragment in Location is local to a browser.
		u.Fragment, u.RawFragment = "", ""
		if why := siteURLFailure(u, u.String()); why != "" {
			data["failure"] = why
			return answer, nil
		}
	}
}

func siteRedirect(resp *http.Response) string {
	switch resp.StatusCode {
	case 301, 302, 303, 307, 308:
		return resp.Header.Get("Location")
	}
	return ""
}

// Milliseconds stop at the headers, but the same deadline still bounds
// reading the body. Only the match bit ever leaves the server.
func (c siteCheck) readSite(ctx context.Context, resp *http.Response, data map[string]any) string {
	defer resp.Body.Close()
	if resp.StatusCode >= 100 && resp.StatusCode <= 599 {
		data["status"] = resp.StatusCode
	}
	if resp.TLS != nil && len(resp.TLS.PeerCertificates) > 0 {
		if expiry := resp.TLS.PeerCertificates[0].NotAfter.Unix(); expiry > 0 {
			data["certExpiresAt"] = expiry
		}
	}
	if !siteStatusMatches(c.expect, resp.StatusCode) {
		return "status"
	}
	if c.word != "" {
		// A 101 has no HTTP body. Go may hand us the upgraded connection
		// in its place, outside the request's cancellation machinery.
		if resp.StatusCode == http.StatusSwitchingProtocols {
			return "word"
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, siteBodyLimit))
		if err != nil {
			return siteNetworkFailure(ctx, err)
		}
		found := bytes.Contains(body, []byte(c.word))
		data["word"] = found
		if !found {
			return "word"
		}
	}
	return ""
}
