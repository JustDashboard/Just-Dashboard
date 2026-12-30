package vms

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

type cloudTransport func(*http.Request) (*http.Response, error)

func (fn cloudTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestCloudDestinationsAreProviderScoped(t *testing.T) {
	c := cloudClient{provider: "digitalocean"}
	for _, raw := range []string{
		"https://api.digitalocean.com/v2/droplets",
		"https://api.digitalocean.com/v2/droplets?page=2",
	} {
		u, err := url.Parse(raw)
		if err != nil || !c.allowedEndpoint(u) {
			t.Errorf("refused %q", raw)
		}
	}
	for _, raw := range []string{
		"//api.digitalocean.com/v2/droplets",
		"http://api.digitalocean.com/v2/droplets",
		"https://api.digitalocean.com.:443/v2/droplets",
		"https://api.digitalocean.com.example.org/v2/droplets",
		"https://api.digitalocean.com@example.org/v2/droplets",
		"https://example.org@api.digitalocean.com/v2/droplets",
		"https://api.hetzner.cloud/v1/servers",
		"https://127.0.0.1:443/",
		"https://api.digitalocean.com:443/v2/droplets",
		"https://api.digitalocean.com/v2/droplets#fragment",
		"https://api.digitalocean.com/v2/droplets/../tokens",
		"https://api.digitalocean.com/v2/droplets/%2E%2E/tokens",
		"https://api.digitalocean.com/v2/droplets/%252E%252E/tokens",
		"https://api.digitalocean.com/v2/droplets/%5Ctokens",
		"https://api.digitalocean.com/v2/droplets//tokens",
	} {
		u, err := url.Parse(raw)
		if err == nil && c.allowedEndpoint(u) {
			t.Errorf("accepted %q", raw)
		}
	}
	for _, tc := range []struct {
		name, region, endpoint string
		valid                  bool
	}{
		{"unknown", "", "https://api.digitalocean.com/v2/droplets", false},
		{"aws", "us-east-1", "https://ec2.us-east-1.amazonaws.com/", true},
		{"aws", "us-east-1", "https://ec2.us-east-2.amazonaws.com/", false},
		{"aws", "fake", "https://ec2.fake.amazonaws.com/", false},
		{"aws", "us-east-1", "https://ec2.us-east-1.amazonaws.com/tokens", false},
		{"azure", "", "https://login.microsoftonline.com/tenant/oauth2/v2.0/token", true},
		{"azure", "", "https://login.microsoftonline.com/tenant/oauth2", false},
		{"gce", "", "https://oauth2.googleapis.com/token", true},
		{"gce", "", "https://oauth2.googleapis.com/redirect", false},
	} {
		u, err := url.Parse(tc.endpoint)
		c.provider, c.credentials = tc.name, CloudCredentials{"region": tc.region}
		if err != nil || c.allowedEndpoint(u) != tc.valid {
			t.Errorf("%s %s", tc.name, tc.endpoint)
		}
	}
}

func TestCloudTransportNoRedirectsOrSecretErrors(t *testing.T) {
	const token = "test-sentinel-token"
	const target = "https://api.digitalocean.com/v2/droplets"
	for _, tc := range []struct {
		name   string
		status int
		body   string
		err    error
	}{
		{"redirect", http.StatusTemporaryRedirect, "", nil},
		{"unauthorized", 401, token, nil},
		{"rate", 429, token, nil},
		{"server", 503, "error " + token, nil},
		{"transport", 0, "", errors.New("private " + token)},
		{"timeout", 0, "", context.DeadlineExceeded},
		{"broken", 200, "{" + token, nil},
		{"null", 200, "  null\n", nil},
		{"large", 200, strings.Repeat(" ", maxOutput+1), nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			client := cloudHTTPClient()
			client.Transport = cloudTransport(func(r *http.Request) (*http.Response, error) {
				calls++
				if calls != 1 || r.URL.String() != target || r.Header.Get("Authorization") != "Bearer "+token {
					t.Fatal("unexpected destination or authorization")
				}
				if tc.err != nil {
					return nil, tc.err
				}
				return &http.Response{StatusCode: tc.status, Header: http.Header{"Location": {"https://example.org/" + token}}, Body: io.NopCloser(strings.NewReader(tc.body))}, nil
			})
			c := cloudClient{provider: "digitalocean", credentials: CloudCredentials{"token": token}, client: client}
			var result map[string]any
			if err := c.json(t.Context(), http.MethodPost, target, map[string]string{"name": "guest"}, &result); err == nil || strings.Contains(err.Error(), token) || calls != 1 {
				t.Fatalf("unexpected calls %d, error %v", calls, err)
			}
		})
	}
}

func TestCloudTransportRejectsPrivateDialAndEnvironmentProxy(t *testing.T) {
	t.Setenv("HTTPS_PROXY", "http://127.0.0.1:9898")
	client := cloudHTTPClient()
	tr := client.Transport.(*http.Transport)
	if tr.Proxy != nil || tr.DialContext == nil || client.Timeout <= 0 || client.Timeout > time.Minute {
		t.Fatal("transport inherited proxy or unbounded defaults")
	}
	for _, address := range []string{"127.0.0.1:443", "169.254.169.254:443", "10.0.0.1:443", "[::1]:443", "[::ffff:192.168.0.2]:443", "100.64.0.1:443", "1.1.1.1:22", "example.com:443", "[fe80::1%eth0]:443"} {
		if err := publicCloudAddress(t.Context(), "tcp", address, nil); err == nil {
			t.Errorf("allowed %q", address)
		}
	}
	for _, address := range []string{"1.1.1.1:443", "[2606:4700:4700::1111]:443"} {
		if err := publicCloudAddress(t.Context(), "tcp", address, nil); err != nil {
			t.Errorf("refused %q", address)
		}
	}
}
