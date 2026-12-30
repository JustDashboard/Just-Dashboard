package vms

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"path"
	"strings"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/publicnet"
)

// No provider accepts a caller-defined base URL. In particular, neither
// pagination links nor credential files may send a token to another host.
func (c cloudClient) allowedEndpoint(u *url.URL) bool {
	if u.Scheme != "https" || u.Opaque != "" || u.Host == "" || u.User != nil || u.Fragment != "" ||
		!strings.HasPrefix(u.Path, "/") || strings.ContainsAny(u.Path, "\\\x00\r\n%") ||
		path.Clean(u.Path) != u.Path {
		return false
	}
	switch c.provider {
	case "oci":
		region := c.credentials["region"]
		return (u.Host == ociHost(region) && strings.HasPrefix(u.Path, "/20160918/")) || (u.Host == ociIdentityHost(region) && u.Path == "/20160918/availabilityDomains")
	case "scaleway":
		return u.Host == "api.scaleway.com"
	case "upcloud":
		return u.Host == "api.upcloud.com"
	case "digitalocean":
		return u.Host == "api.digitalocean.com"
	case "hetzner":
		return u.Host == "api.hetzner.cloud"
	case "linode":
		return u.Host == "api.linode.com"
	case "vultr":
		return u.Host == "api.vultr.com"
	case "aws":
		for _, region := range awsRegions {
			if region.Value == c.credentials["region"] {
				return u.Host == "ec2."+region.Value+".amazonaws.com" && u.Path == "/"
			}
		}
	case "gce":
		return u.Host == "compute.googleapis.com" || (u.Host == "oauth2.googleapis.com" && u.Path == "/token")
	case "azure":
		return u.Host == "management.azure.com" || (u.Host == "login.microsoftonline.com" && strings.HasSuffix(u.Path, "/oauth2/v2.0/token"))
	}
	return false
}

func publicCloudAddress(_ context.Context, _, address string, _ syscall.RawConn) error {
	target, err := netip.ParseAddrPort(address)
	if err != nil || target.Port() != 443 || !publicnet.IsPublic(target.Addr()) {
		return errInvalid
	}
	return nil
}

func cloudHTTPClient() *http.Client {
	// Resolve once inside net.Dialer and check each concrete destination
	// before connect. Do not inherit proxy settings or ambient credentials.
	dial := &net.Dialer{Timeout: 8 * time.Second}
	dial.ControlContext = publicCloudAddress
	return &http.Client{
		Transport: &http.Transport{
			DialContext: dial.DialContext, ForceAttemptHTTP2: true,
			TLSHandshakeTimeout: 8 * time.Second, ResponseHeaderTimeout: 20 * time.Second,
			MaxResponseHeaderBytes: 128 << 10, MaxConnsPerHost: 6, IdleConnTimeout: 30 * time.Second,
		},
		Timeout: 30 * time.Second,
	}
}

func (c cloudClient) send(ctx context.Context, method, endpoint string, headers http.Header, body []byte) ([]byte, error) {
	data, _, err := c.sendWithHeaders(ctx, method, endpoint, headers, body)
	return data, err
}

func (c cloudClient) sendWithHeaders(ctx context.Context, method, endpoint string, headers http.Header, body []byte) ([]byte, http.Header, error) {
	req, err := http.NewRequestWithContext(ctx, method, endpoint, bytes.NewReader(body))
	if err != nil || !c.allowedEndpoint(req.URL) || c.client == nil {
		return nil, nil, errInvalid
	}
	if headers != nil {
		req.Header = headers.Clone()
	}
	client := *c.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	// A job can spend minutes resolving resources after the initial check.
	// Losing the admin role does not take the provider's connection lock.
	if c.current != nil && !c.current(ctx) {
		if ctx.Err() != nil {
			return nil, nil, errTimeout
		}
		return nil, nil, errConflict
	}
	resp, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) {
			return nil, nil, errTimeout
		}
		return nil, nil, fail("The cloud API could not be reached. Check outbound HTTPS, then refresh before trying again.")
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden:
		return nil, nil, fail("The cloud API denied access. Check the credentials, their scope and permissions.")
	case resp.StatusCode == http.StatusTooManyRequests:
		return nil, nil, fail("The cloud API rate limit was reached. Wait before refreshing.")
	case resp.StatusCode == http.StatusConflict || resp.StatusCode == http.StatusPreconditionFailed:
		return nil, nil, errConflict
	case resp.StatusCode < 200 || resp.StatusCode >= 300:
		return nil, nil, fail("The cloud API did not accept this request. Check the provider's activity log and refresh before trying again.")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxOutput+1))
	if err != nil {
		return nil, nil, fail("The cloud API response was interrupted. Check the current state before trying again.")
	}
	if len(data) > maxOutput {
		return nil, nil, errOutput
	}
	return data, resp.Header, nil
}

func (c cloudClient) json(ctx context.Context, method, endpoint string, body, dest any) error {
	headers := http.Header{"Accept": {"application/json"}}
	token := c.credentials["token"]
	if token == "" || strings.ContainsAny(token, "\x00\r\n") {
		return errInvalid
	}
	headers.Set("Authorization", "Bearer "+token)
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return errInvalid
		}
		headers.Set("Content-Type", "application/json")
	}
	data, err := c.send(ctx, method, endpoint, headers, data)
	if err != nil {
		return err
	}
	if dest != nil && (bytes.Equal(bytes.TrimSpace(data), []byte("null")) || json.Unmarshal(data, dest) != nil) {
		return fail("The cloud API returned an unreadable response. Refresh before trying again.")
	}
	return nil
}
