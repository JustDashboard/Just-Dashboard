package vms

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	gceTokenURL = "https://oauth2.googleapis.com/token"
	gceBaseURL  = "https://compute.googleapis.com/compute/v1/projects/"
)

type gceDriver struct{}

func (gceDriver) info() Provider {
	return Provider{
		ID: "gce", Name: "Google Compute Engine", Cloud: true, Tool: "API", Create: "cloud",
		Scope:    "One Google Cloud project, across all zones",
		SetupURL: "https://cloud.google.com/iam/docs/keys-create-delete",
		Fields: []CloudField{
			{Key: "project", Label: "Project ID", Help: "Enable the Compute Engine API in this project. Grant access only for the operations you need."},
			{Key: "serviceAccount", Label: "Service account key (JSON)", Multiline: true, Secret: true, Optional: true, Help: "Use a dedicated service account or enter a temporary OAuth access token below."},
			{Key: "token", Label: "OAuth access token", Secret: true, Optional: true, Help: "Leave empty when using a service account. Replace temporary tokens when they expire."},
		},
	}
}

var (
	gceProjectID = regexp.MustCompile(`^[a-z][a-z0-9-]{4,28}[a-z0-9]$`)
	gceEmail     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,126}@[a-z0-9.-]{1,128}\.gserviceaccount\.com$`)
	gceKeyID     = regexp.MustCompile(`^[a-f0-9]{40}$`)
)

type gceAccount struct {
	Type     string `json:"type"`
	Email    string `json:"client_email"`
	KeyID    string `json:"private_key_id"`
	Key      string `json:"private_key"`
	TokenURI string `json:"token_uri"`
	Universe string `json:"universe_domain"`
}

// Only the signing key and issuer are used. Credentials cannot select an
// endpoint, delegated user, audience, project, or OAuth scope.
func gceCredentials(creds CloudCredentials) (gceAccount, *rsa.PrivateKey, error) {
	var account gceAccount
	if !gceProjectID.MatchString(creds["project"]) {
		return account, nil, errInvalid
	}
	raw := creds["serviceAccount"]
	if raw == "" && vmValidBearer(creds["token"]) {
		return account, nil, nil
	}
	if raw == "" || creds["token"] != "" {
		return account, nil, fail("Supply either a service account key or an OAuth access token.")
	}
	if len(raw) > 16384 || json.Unmarshal([]byte(raw), &account) != nil || account.Type != "service_account" ||
		!gceEmail.MatchString(account.Email) || (account.KeyID != "" && !gceKeyID.MatchString(account.KeyID)) ||
		(account.TokenURI != "" && account.TokenURI != gceTokenURL) || (account.Universe != "" && account.Universe != "googleapis.com") {
		return gceAccount{}, nil, errInvalid
	}
	block, rest := pem.Decode([]byte(account.Key))
	if block == nil || block.Type != "PRIVATE KEY" || len(rest) != 0 {
		return gceAccount{}, nil, errInvalid
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	private, ok := key.(*rsa.PrivateKey)
	if err != nil || !ok || private.N.BitLen() < 2048 || private.N.BitLen() > 4096 {
		return gceAccount{}, nil, errInvalid
	}
	return account, private, nil
}

func (gceDriver) validate(creds CloudCredentials) error {
	_, _, err := gceCredentials(creds)
	return err
}

type gceAPI struct {
	cloudClient
	project string
}

func gceOpen(ctx context.Context, c cloudClient) (gceAPI, error) {
	project := c.credentials["project"]
	account, key, err := gceCredentials(c.credentials)
	if err != nil {
		return gceAPI{}, err
	}
	if key != nil {
		header := map[string]string{"alg": "RS256", "typ": "JWT"}
		if account.KeyID != "" {
			header["kid"] = account.KeyID
		}
		now := time.Now().Unix()
		claims := map[string]any{
			"iss": account.Email, "aud": gceTokenURL, "scope": "https://www.googleapis.com/auth/compute",
			"iat": now, "exp": now + 300,
		}
		head, _ := json.Marshal(header)
		payload, _ := json.Marshal(claims)
		encode := base64.RawURLEncoding.EncodeToString
		unsigned := encode(head) + "." + encode(payload)
		hash := sha256.Sum256([]byte(unsigned))
		signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, hash[:])
		if err != nil {
			return gceAPI{}, errInvalid
		}
		c, err = vmOAuthClient(ctx, c, gceTokenURL, url.Values{
			"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"},
			"assertion":  {unsigned + "." + encode(signature)},
		})
		if err != nil {
			return gceAPI{}, err
		}
	}
	return gceAPI{cloudClient: c, project: project}, nil
}

func (api gceAPI) base() string { return gceBaseURL + api.project }

func gceNumericID(id string) bool {
	n, err := strconv.ParseUint(id, 10, 64)
	return err == nil && n != 0 && id[0] != '0'
}

// Google also returns www.googleapis.com self links. These references are
// evidence of scope only. Never use one as a request destination.
func (api gceAPI) matches(ref, path string) bool {
	return ref == "projects/"+api.project+path || ref == api.base()+path ||
		ref == "https://www.googleapis.com/compute/v1/projects/"+api.project+path
}

type gceWarning struct{ Code string }

func (w gceWarning) incomplete() bool {
	return w.Code != "" && w.Code != "NO_RESULTS_ON_PAGE"
}

func gcePages[T any](ctx context.Context, api gceAPI, path string, params url.Values, visit func(T) error) error {
	params.Set("maxResults", "100")
	seen := map[string]bool{}
	for range 50 {
		var page struct {
			Kind          string
			Items         *T
			Warning       gceWarning
			Unreachables  []string
			NextPageToken string
		}
		if err := api.json(ctx, http.MethodGet, api.base()+path+"?"+params.Encode(), nil, &page); err != nil {
			return err
		}
		if page.Warning.incomplete() || len(page.Unreachables) != 0 {
			return fail("Google returned a partial list. Check access to all scopes in the project and retry.")
		}
		if page.Items == nil {
			// Empty Compute Engine lists can omit items altogether.
			if page.Warning.Code != "NO_RESULTS_ON_PAGE" && !strings.HasPrefix(page.Kind, "compute#") {
				return errCommand
			}
		} else if err := visit(*page.Items); err != nil {
			return err
		}
		next := page.NextPageToken
		if next == "" {
			return nil
		}
		if seen[next] || len(next) > 4096 || strings.TrimSpace(next) != next {
			return errCommand
		}
		seen[next] = true
		params.Set("pageToken", next)
	}
	return fail("The Google resource list is too large to read safely. Use a smaller project.")
}
