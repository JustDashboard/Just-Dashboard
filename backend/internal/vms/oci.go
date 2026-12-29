package vms

import (
	"bytes"
	"context"
	"crypto"
	"crypto/md5"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type ociDriver struct{}

func (ociDriver) info() Provider {
	return Provider{
		ID: "oci", Name: "Oracle Cloud Infrastructure", Tool: "API", Cloud: true, Create: "cloud",
		Scope:    "One compartment in one commercial OCI region",
		SetupURL: "https://docs.oracle.com/en-us/iaas/Content/API/Concepts/apisigningkey.htm",
		Fields: []CloudField{
			{Key: "region", Label: "OCI region", Options: slices.Clone(ociRegions)},
			{Key: "tenancy", Label: "Tenancy OCID", Placeholder: "ocid1.tenancy.oc1..…"},
			{Key: "compartment", Label: "Compartment OCID", Help: "Use the tenancy OCID for the root compartment. Subcompartments are excluded."},
			{Key: "user", Label: "User OCID", Help: "Use an IAM user with permission to list instances. Grant only the additional operations you need."},
			{Key: "fingerprint", Label: "API key fingerprint", Help: "Copy the colon-separated fingerprint from the user's API key configuration."},
			{Key: "privateKey", Label: "API signing key (PEM)", Secret: true, Multiline: true, Help: "Paste the unencrypted RSA private key matching the public key registered with OCI. Use a separate SSH key for VMs."},
		},
	}
}

var (
	ociUniqueID    = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,254}$`)
	ociFingerprint = regexp.MustCompile(`(?i)^[a-f0-9]{2}(:[a-f0-9]{2}){15}$`)
)

func (r ociRegion) validID(kind, id string) bool {
	parts := strings.SplitN(id, ".", 5)
	if len(parts) != 5 || parts[0] != "ocid1" || parts[1] != kind || parts[2] != r.realm() || !ociUniqueID.MatchString(parts[4]) {
		return false
	}
	switch kind {
	case "tenancy", "user", "compartment":
		return parts[3] == ""
	default:
		return parts[3] == r.name || parts[3] == r.key
	}
}

// A browser password input strips pasted line breaks. Decode only the content
// between matching RSA PEM markers, including OCI's optional key tag.
func ociPrivateKey(raw string) *rsa.PrivateKey {
	if len(raw) > 8192 {
		return nil
	}
	raw = strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(raw), "OCI_API_KEY"))
	for _, kind := range []string{"PRIVATE KEY", "RSA PRIVATE KEY"} {
		content, ok := strings.CutPrefix(raw, "-----BEGIN "+kind+"-----")
		if !ok {
			continue
		}
		content, ok = strings.CutSuffix(content, "-----END "+kind+"-----")
		if !ok {
			return nil
		}
		der, err := base64.StdEncoding.DecodeString(strings.TrimSpace(content))
		if err != nil || len(der) > 3072 {
			return nil
		}
		if kind == "RSA PRIVATE KEY" {
			key, _ := x509.ParsePKCS1PrivateKey(der)
			return key
		}
		key, _ := x509.ParsePKCS8PrivateKey(der)
		rsaKey, _ := key.(*rsa.PrivateKey)
		return rsaKey
	}
	return nil
}

type ociAPI struct {
	cloudClient
	region ociRegion
	key    *rsa.PrivateKey
	keyID  string
}

func ociOpen(c cloudClient) (ociAPI, error) {
	creds := c.credentials
	r := ociLookup(creds["region"])
	if len(creds) != 6 || r.name == "" || !r.validID("tenancy", creds["tenancy"]) || !r.validID("user", creds["user"]) ||
		(creds["compartment"] != creds["tenancy"] && !r.validID("compartment", creds["compartment"])) ||
		!ociFingerprint.MatchString(creds["fingerprint"]) {
		return ociAPI{}, errInvalid
	}
	key := ociPrivateKey(creds["privateKey"])
	if key == nil || key.N.BitLen() < 2048 || key.N.BitLen() > 4096 || len(key.Primes) != 2 {
		return ociAPI{}, fail("Paste an unencrypted 2048–4096 bit RSA API signing key in PEM format.")
	}
	// OCI uses the MD5 fingerprint of the DER public key as an identifier
	// only. The actual request signature is always RSA-SHA256.
	public, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	fingerprint := md5.New()
	if _, writeErr := fingerprint.Write(public); err != nil || writeErr != nil {
		return ociAPI{}, errInvalid
	}
	id := strings.ReplaceAll(fmt.Sprintf("% x", fingerprint.Sum(nil)), " ", ":")
	if !strings.EqualFold(id, creds["fingerprint"]) {
		return ociAPI{}, fail("The fingerprint does not match this OCI API signing key.")
	}
	return ociAPI{cloudClient: c, region: r, key: key, keyID: creds["tenancy"] + "/" + creds["user"] + "/" + id}, nil
}

func (ociDriver) validate(creds CloudCredentials) error {
	_, err := ociOpen(cloudClient{credentials: creds})
	return err
}

// Sign exactly the escaped target that goes on the wire. OCI requires a
// digest and length even for a power action with an empty POST body.
// https://docs.oracle.com/en-us/iaas/Content/API/Concepts/signingrequests.htm
func (api ociAPI) request(ctx context.Context, method, path string, query url.Values, body any, etag string, dest any) (http.Header, error) {
	if ctx.Err() != nil {
		return nil, errTimeout
	}
	host := ociHost(api.region.name)
	if path == "/availabilityDomains" {
		host = ociIdentityHost(api.region.name)
	}
	target := "/20160918" + path
	if len(query) != 0 {
		target += "?" + strings.ReplaceAll(query.Encode(), "+", "%20")
	}
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return nil, errInvalid
		}
	}
	h := http.Header{"Accept": {"application/json"}}
	names := "(request-target) host"
	signed := "(request-target): " + strings.ToLower(method) + " " + target + "\nhost: " + host
	add := func(name, value string) {
		h.Set(name, value)
		names += " " + name
		signed += "\n" + name + ": " + value
	}
	add("date", time.Now().UTC().Format(http.TimeFormat))
	if method == http.MethodPost || method == http.MethodPut {
		hash := sha256.Sum256(data)
		add("content-type", "application/json")
		add("content-length", strconv.Itoa(len(data)))
		add("x-content-sha256", base64.StdEncoding.EncodeToString(hash[:]))
	}
	if method == http.MethodPost {
		add("opc-retry-token", rand.Text())
	}
	if etag != "" {
		add("if-match", etag)
	}
	hash := sha256.Sum256([]byte(signed))
	signature, err := rsa.SignPKCS1v15(rand.Reader, api.key, crypto.SHA256, hash[:])
	if err != nil {
		return nil, errInvalid
	}
	h.Set("Authorization", fmt.Sprintf(`Signature version="1",keyId="%s",algorithm="rsa-sha256",headers="%s",signature="%s"`,
		api.keyID, names, base64.StdEncoding.EncodeToString(signature)))
	raw, headers, err := api.sendWithHeaders(ctx, method, "https://"+host+target, h, data)
	if err != nil {
		return nil, err
	}
	if dest != nil && (bytes.Equal(bytes.TrimSpace(raw), []byte("null")) || json.Unmarshal(raw, dest) != nil) {
		return nil, fail("OCI returned an unreadable response. Refresh before trying again.")
	}
	return headers, nil
}

// An empty page may still have a successor. Keep the original endpoint and
// scope and pass only the opaque page token back as a query parameter.
func ociPages[T any](ctx context.Context, api ociAPI, path string, query url.Values) ([]T, error) {
	query.Set("compartmentId", api.credentials["compartment"])
	query.Set("limit", "100")
	seen := map[string]bool{}
	var out []T
	for range 20 {
		var page []T
		h, err := api.request(ctx, http.MethodGet, path, query, nil, "", &page)
		if err != nil {
			return nil, err
		}
		if len(out)+len(page) > 2000 {
			break
		}
		out = append(out, page...)
		tokens := h.Values("opc-next-page")
		if len(tokens) == 0 {
			return out, nil
		}
		next := tokens[0]
		if len(tokens) != 1 || next == "" || len(next) > 8192 || strings.TrimSpace(next) != next || seen[next] {
			return nil, fail("OCI returned an incomplete list. Refresh before trying again.")
		}
		seen[next] = true
		query.Set("page", next)
	}
	return nil, fail("The OCI list exceeds the dashboard limit of 2,000 entries or 20 pages.")
}
