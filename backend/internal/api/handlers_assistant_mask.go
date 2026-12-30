package api

import (
	"context"
	"encoding/json"
	"math"
	"regexp"
	"strings"
	"sync"
	"unicode"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
)

// What the assistant reads is masked before it is sent: the model belongs to a
// provider, and a secret's value is the one thing the provider is kept from. It
// is not the person being kept from anything — they can read every value on its
// page — and it is the one rule full access does not lift.
//
// Three layers, in order, over every string of every answer:
//
//   - the values: the master key, saved server credentials and every deployment's secret values (PlanningStore.DeploymentSecrets,
//     including ones since rotated, what references point at, shared variables,
//     saved credentials and trigger secrets), read once per press when first needed;
//   - the shapes deploy.DiagnosisMasker knows: a private key, a URL's password,
//     an Authorization header, NAME=value where the name says secret, and the
//     tokens issuers shape;
//   - here: a field whose name says it holds a secret — password, token, apiKey,
//     privateKey, credential, dsn, connectionString, cookie, session and their
//     kin — whatever its value, and a value shaped like key material: a PEM block
//     or a long random token.

// agentSecretSuffixes are what a field's name ends with, lower-cased and with
// its separators gone, when the field holds a secret.
var agentSecretSuffixes = []string{
	"password", "passwd", "passphrase", "secret", "token", "apikey", "privatekey", "accesskey", "secretkey",
	"credential", "credentials", "dsn", "connectionstring", "connstring", "authorization", "cookie", "cookies",
	"session", "plaintext", "bearer", "signingkey", "encryptionkey", "masterkey", "recoverycodes", "totp",
}

// agentSecretField reports whether a field's name says its value is a secret.
func agentSecretField(key string) bool {
	normalized := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, key)
	for _, suffix := range agentSecretSuffixes {
		if strings.HasSuffix(normalized, suffix) {
			return true
		}
	}
	return false
}

var (
	// agentKeyBlock is a PEM block of anything private or secret, whole.
	agentKeyBlock = regexp.MustCompile(`(?s)-----BEGIN [A-Z0-9 ]*(?:PRIVATE|SECRET|ENCRYPTED)[A-Z0-9 ]*-----.*?(?:-----END [A-Z0-9 ]*-----|$)`)
	// agentJWT is a signed token's three parts.
	agentJWT = regexp.MustCompile(`\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}`)
	// Match assignments, leaving ordinary image digests and commit IDs readable.
	agentHexAssignment = regexp.MustCompile(`(?i)(\b[A-Z_][A-Z0-9_]*\s*=\s*["']?)[0-9a-f]{64,}\b`)
	// agentLongToken is a run of what a random token is made of, long enough to
	// be one; agentRandom decides whether it is.
	agentLongToken = regexp.MustCompile(`[A-Za-z0-9_\-+/=]{32,}`)
)

// agentRandom reports whether a run of characters is random enough to be key
// material: both cases and digits, which a hash, an id or a word is not, and the
// spread of characters a random draw has.
func agentRandom(token string) bool {
	if strings.Count(token, "/") > 2 {
		// A path.
		return false
	}
	var upper, lower, digits int
	counts := map[rune]int{}
	for _, r := range token {
		counts[r]++
		switch {
		case unicode.IsUpper(r):
			upper++
		case unicode.IsLower(r):
			lower++
		case unicode.IsDigit(r):
			digits++
		}
	}
	if upper == 0 || lower == 0 || digits < 2 {
		return false
	}
	entropy := 0.0
	n := float64(len(token))
	for _, c := range counts {
		p := float64(c) / n
		entropy -= p * math.Log2(p)
	}
	return entropy >= 4.2
}

func agentMaskKeyBlocks(text string) string {
	return agentKeyBlock.ReplaceAllString(text, "[REDACTED PRIVATE KEY]")
}

// agentMaskShapes masks what looks like key material in a string.
func agentMaskShapes(text string) string {
	text = agentMaskKeyBlocks(text)
	text = agentJWT.ReplaceAllString(text, deploy.DiagnosisMasked)
	text = agentHexAssignment.ReplaceAllString(text, "${1}"+deploy.DiagnosisMasked)
	return agentLongToken.ReplaceAllStringFunc(text, func(token string) string {
		if agentRandom(token) {
			return deploy.DiagnosisMasked
		}
		return token
	})
}

// agentMaskText masks one string: a key block whole first, so no line of it is
// left behind by a mask of its first line alone, then the values, then the shapes.
func agentMaskText(text string, masker *deploy.DiagnosisMasker) string {
	text = agentMaskKeyBlocks(text)
	if masker != nil {
		text, _ = masker.Mask(text)
	}
	return agentMaskShapes(text)
}

// agentMaskValue masks a JSON value read whole: every string in it, and every
// string under a field whose name says secret.
func agentMaskValue(value any, masker *deploy.DiagnosisMasker) any {
	return agentMask(value, masker, false)
}

func agentMask(value any, masker *deploy.DiagnosisMasker, secret bool) any {
	switch v := value.(type) {
	case string:
		if secret && v != "" {
			return deploy.DiagnosisMasked
		}
		return agentMaskText(v, masker)
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = agentMask(item, masker, secret)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(v))
		for key, item := range v {
			// A field named for a secret holds one whatever it is: its strings,
			// and a list of them. An object under it names its own fields.
			out[key] = agentMask(item, masker, agentSecretField(key))
		}
		return out
	}
	return value
}

// agentSecrets holds a press's mask of server and deployment secrets, read
// once, the first time an answer needs it.
type agentSecrets struct {
	once   sync.Once
	masker *deploy.DiagnosisMasker
	err    error
}

// A failed secret read stops the turn before any answer reaches the provider.
func (a *agentSecrets) get(ctx context.Context, s *Server) (*deploy.DiagnosisMasker, error) {
	a.once.Do(func() {
		values, err := s.everySecret(ctx)
		if err != nil {
			a.err = err
			return
		}
		a.masker = deploy.NewDiagnosisMasker(values)
	})
	return a.masker, a.err
}

// everySecret builds one set of server and deployment credentials per turn.
func (s *Server) everySecret(ctx context.Context) ([]string, error) {
	rows, err := s.Store.DB.QueryContext(ctx, `SELECT id FROM deploy_projects`)
	if err != nil {
		return nil, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	values, err := s.serverMaskValues(ctx)
	if err != nil {
		return nil, err
	}
	if s.modules.deployPlanning == nil {
		return values, nil
	}
	for _, id := range ids {
		more, err := s.modules.deployPlanning.DeploymentSecrets(ctx, id)
		if err != nil {
			return nil, err
		}
		values = append(values, more...)
	}
	// With no deployment, the saved credentials and shared variables are still
	// the server's; a project id no row has reads only those.
	if len(ids) == 0 {
		more, err := s.modules.deployPlanning.DeploymentSecrets(ctx, 0)
		if err != nil {
			return nil, err
		}
		values = append(values, more...)
	}
	return values, nil
}

// Keep secrets local to the turn. A failed read must stop dispatch before a
// provider sees a response with only part of the mask applied.
func (s *Server) serverMaskValues(ctx context.Context) ([]string, error) {
	values := []string{s.Cfg.MasterKeyHex, strings.ToLower(s.Cfg.MasterKeyHex), strings.ToUpper(s.Cfg.MasterKeyHex)}
	ring, err := s.assistantRing(ctx)
	if err != nil {
		return nil, err
	}
	for _, profile := range ring.Profiles {
		values = append(values, profile.Key)
	}
	cloud, err := vms.NewAccounts(s.Store, s.Sealer).MaskValues(ctx, s.modules.vmCloud)
	if err != nil {
		return nil, err
	}
	values = append(values, cloud...)
	// agentMaskText strips PEM blocks before matching known values. Match
	// the whole service account JSON even after its embedded key is gone.
	for _, value := range cloud {
		if strings.HasPrefix(strings.TrimSpace(value), "{") {
			values = append(values, agentMaskKeyBlocks(value))
		}
	}
	addSettings := func(text string) {
		for line := range strings.SplitSeq(text, "\n") {
			key, value, ok := strings.Cut(line, "=")
			if ok && !strings.HasPrefix(strings.TrimSpace(key), "#") {
				values = append(values, strings.Trim(strings.TrimSpace(value), "\"'"))
			}
		}
	}
	for _, key := range proxysvc.SavedDNSProviderKeys() {
		text, err := proxysvc.SavedDNSCredentials(key)
		if err != nil {
			return nil, err
		}
		addSettings(text)
	}
	rows, err := s.Store.DB.QueryContext(ctx, `
		SELECT 'database', driver, dsn_enc FROM db_connections WHERE driver <> 'sqlite'
		UNION ALL SELECT 'backup', '', secrets_enc FROM backup_jobs
		UNION ALL SELECT 'tunnel', '', token_enc FROM proxy_cloudflare_tunnel
		UNION ALL SELECT 'desktop', '', password_enc FROM remote_desktop_computers`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var source, driver, sealed string
		if err := rows.Scan(&source, &driver, &sealed); err != nil {
			return nil, err
		}
		if sealed == "" {
			continue
		}
		plain, err := s.Sealer.Open(sealed)
		if err != nil {
			return nil, err
		}
		switch source {
		case "database":
			values = append(values, plain)
			if info, err := dbx.ParseDSN(dbx.Driver(driver), plain); err == nil {
				values = append(values, info.Password)
			}
		case "backup":
			var target backups.TargetSecrets
			if err := json.Unmarshal([]byte(plain), &target); err != nil {
				return nil, err
			}
			values = append(values, target.AccessKeyID, target.SecretAccessKey, target.Password, target.PrivateKey, target.Passphrase, target.RcloneConfig)
			addSettings(target.RcloneConfig)
		default:
			values = append(values, plain)
		}
	}
	return values, rows.Err()
}
