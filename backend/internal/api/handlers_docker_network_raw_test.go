package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	cerrdefs "github.com/containerd/errdefs"
)

const rawNetID = "d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5"

// The credentials a network's inspect can carry: in a label, in a driver
// option and in an address driver's option.
var rawNetSecrets = []string{"s3cret-netlabel", "s3cret-netopt", "s3cret-ipamopt"}

// rawNetRouter serves the Docker routes as role against an engine holding one
// network carrying a credential in each place, and says what each network
// inspect asked for.
func rawNetRouter(t *testing.T, role auth.Role) (chi.Router, *[]string) {
	t.Helper()
	s, router := gatewayRouter(t, role, false)
	asked := &[]string{}
	doc := `{"Name":"shop_backend","Id":"` + rawNetID + `","Created":"2026-11-28T10:00:00Z",
		"Scope":"local","Driver":"bridge","EnableIPv4":true,"EnableIPv6":false,
		"IPAM":{"Driver":"default","Options":{"vault.token":"s3cret-ipamopt"},
			"Config":[{"Subnet":"172.19.0.0/16","Gateway":"172.19.0.1"}]},
		"Internal":true,"Attachable":false,"Ingress":false,"ConfigFrom":{"Network":""},"ConfigOnly":false,
		"Containers":{"c1":{"Name":"shop-db-1","EndpointID":"e1","MacAddress":"02:42:ac:13:00:02",
			"IPv4Address":"172.19.0.2/16","IPv6Address":""}},
		"Options":{"com.docker.network.driver.mtu":"1450","com.example.password":"s3cret-netopt"},
		"Labels":{"com.docker.compose.project":"shop","app.token":"s3cret-netlabel"},
		"Status":{"IPAM":{"Subnets":{"172.19.0.0/16":{"IPsInUse":4,"DynamicIPsAvailable":65532}}}},
		"AFieldFromANewerEngine":{"kept":true}}`
	engine := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_ping" {
			w.Header().Set("API-Version", "1.47")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch path := strings.TrimPrefix(r.URL.Path, "/v1.47"); path {
		case "/networks/" + rawNetID, "/networks/shop_backend":
			*asked = append(*asked, r.URL.RawQuery)
			_, _ = w.Write([]byte(doc))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"network ` + strings.TrimPrefix(path, "/networks/") + ` not found"}`))
		}
	}))
	t.Cleanup(engine.Close)
	original := s.modules.docker
	s.modules.docker = dockerx.New(engine.URL)
	t.Cleanup(func() { _ = s.modules.docker.Close(); s.modules.docker = original })
	s.mountDockerRoutes(router)
	return router, asked
}

// An administrator reads a network's inspect document as the Engine wrote it,
// a field this dashboard has no type for included; below system.admin its
// labels and its two kinds of options keep every value but the credentials.
func TestANetworksRawInspectWithholdsCredentialsBelowAnAdministrator(t *testing.T) {
	admin, asked := rawNetRouter(t, auth.RoleAdmin)
	rec := gwDo(admin, http.MethodGet, "/docker/networks/shop_backend/raw", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("admin: %d %s", rec.Code, rec.Body.String())
	}
	for _, secret := range rawNetSecrets {
		if !strings.Contains(rec.Body.String(), secret) {
			t.Errorf("an administrator does not read %q:\n%s", secret, rec.Body.String())
		}
	}
	var whole map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &whole); err != nil {
		t.Fatal(err)
	}
	if _, ok := whole["AFieldFromANewerEngine"]; !ok || whole["EnableIPv4"] != true {
		t.Errorf("the document lost what the Engine sent: %v", whole)
	}
	// What `docker network inspect` prints, not the verbose swarm walk.
	if len(*asked) != 1 || strings.Contains((*asked)[0], "verbose=1") || strings.Contains((*asked)[0], "verbose=true") {
		t.Errorf("the inspect asked %q", *asked)
	}

	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		reader, _ := rawNetRouter(t, role)
		rec := gwDo(reader, http.MethodGet, "/docker/networks/"+rawNetID+"/raw", "")
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", role, rec.Code, rec.Body.String())
		}
		for _, secret := range rawNetSecrets {
			if strings.Contains(rec.Body.String(), secret) {
				t.Errorf("%s reads %q:\n%s", role, secret, rec.Body.String())
			}
		}
		var doc struct {
			Labels     map[string]string
			Options    map[string]string
			IPAM       struct{ Options map[string]string }
			Containers map[string]struct{ Name, IPv4Address string }
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &doc); err != nil {
			t.Fatal(err)
		}
		mask := dockerx.RedactedEnvValue
		if doc.Labels["app.token"] != mask || doc.Labels["com.docker.compose.project"] != "shop" {
			t.Errorf("%s labels %v", role, doc.Labels)
		}
		if doc.Options["com.example.password"] != mask || doc.Options["com.docker.network.driver.mtu"] != "1450" {
			t.Errorf("%s options %v", role, doc.Options)
		}
		if doc.IPAM.Options["vault.token"] != mask {
			t.Errorf("%s address options %v", role, doc.IPAM.Options)
		}
		if doc.Containers["c1"].Name != "shop-db-1" || doc.Containers["c1"].IPv4Address != "172.19.0.2/16" {
			t.Errorf("%s members %v", role, doc.Containers)
		}
	}
}

// A network the Engine does not know is a 404, as the inspect route answers.
func TestANetworksRawInspectOfNoNetworkIsNotFound(t *testing.T) {
	router, _ := rawNetRouter(t, auth.RoleReadOnly)
	for _, path := range []string{"/docker/networks/nope/raw", "/docker/networks/nope"} {
		if rec := gwDo(router, http.MethodGet, path, ""); rec.Code != http.StatusNotFound {
			t.Errorf("%s: %d %s", path, rec.Code, rec.Body.String())
		}
	}
}

// The raw read is a read: it sits beside the inspect, behind no capability
// the inspect does not need, and a read-only account reads it.
func TestANetworksRawInspectIsARead(t *testing.T) {
	router, _ := rawNetRouter(t, auth.RoleReadOnly)
	if rec := gwDo(router, http.MethodGet, "/docker/networks/shop_backend/raw", ""); rec.Code != http.StatusOK {
		t.Fatalf("read-only: %d %s", rec.Code, rec.Body.String())
	}
	layers := map[string]int{}
	err := chi.Walk(router, func(method, route string, _ http.Handler, middlewares ...func(http.Handler) http.Handler) error {
		if method == http.MethodGet {
			layers[route] = len(middlewares)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	raw, ok := layers["/docker/networks/{id}/raw"]
	if !ok {
		t.Fatalf("no raw route among %v", layers)
	}
	if inspect := layers["/docker/networks/{id}"]; raw != inspect {
		t.Errorf("the raw read takes %d middlewares, the inspect %d", raw, inspect)
	}
}

// A registry's refusal comes back from the SDK as a not-found kind; it is
// said as the refusal it is, while a network the Engine calls "not found" is
// a missing object.
func TestDockerErrSaysARefusalBeforeAMissingObject(t *testing.T) {
	s := &Server{}
	cases := []struct {
		err  error
		code int
	}{
		{cerrdefs.ErrNotFound.WithMessage("pull access denied for shop/private, repository does not exist or may require 'docker login'"), http.StatusForbidden},
		{cerrdefs.ErrNotFound.WithMessage("network shop_backend not found"), http.StatusNotFound},
		{errors.New("Error response from daemon: No such container: web"), http.StatusNotFound},
	}
	for _, c := range cases {
		var he *httpx.APIError
		if !errors.As(s.dockerErr(c.err), &he) || he.Status != c.code {
			t.Errorf("%q: got %v, want %d", c.err, s.dockerErr(c.err), c.code)
		}
	}
}
