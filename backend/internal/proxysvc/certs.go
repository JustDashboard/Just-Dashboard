package proxysvc

import (
	"context"
	"crypto/sha256"
	"crypto/x509"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type Certificate struct {
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	Domains    []string  `json:"domains"`
	Issuer     string    `json:"issuer"`
	NotBefore  time.Time `json:"notBefore,omitzero"`
	NotAfter   time.Time `json:"notAfter,omitzero"`
	DaysLeft   int       `json:"daysLeft"`
	Expired    bool      `json:"expired"`
	Expiring   bool      `json:"expiring"`
	SelfSigned bool      `json:"selfSigned"`
	Source     string    `json:"source"`
	Error      string    `json:"error,omitempty"`
	// UsedBy names the nginx sites whose ssl_certificate points at this file,
	// which is the answer to the question the list used to leave open: what
	// breaks when this one expires.
	UsedBy []string `json:"usedBy"`
	// UsedByStreams names the streams that serve TLS with this file. They are
	// apart from UsedBy because a stream is not a site: the page links each
	// to its own list.
	UsedByStreams []string `json:"usedByStreams"`
	// UsedByLabels says each of UsedBy in words, with where it opens. The
	// API fills it from the deployment store: a route's file name
	// (just-dashboard-env-12.conf) names nothing the operator knows.
	UsedByLabels []CertificateUser `json:"usedByLabels,omitempty"`
	// Fingerprint is the SHA-256 of the DER and Serial the serial number,
	// both in the uppercase colon form `openssl x509 -fingerprint` prints,
	// so one can be compared by eye with what a browser or a CA shows.
	Fingerprint string `json:"fingerprint,omitempty"`
	Serial      string `json:"serial,omitempty"`
	// Staging is a test certificate: a staging authority signed it, so every
	// browser refuses it however many days it has left. certbot's old test
	// run left these where sites could name them, and one read as a healthy
	// Let's Encrypt certificate.
	Staging bool `json:"staging,omitempty"`
	// LocalCA is a certificate this host's local CA signed (localca.go).
	LocalCA bool `json:"localCA,omitempty"`
	// Evidence is the release copies kept for a Caddy certificate's domain:
	// what deployments were activated with, folded under the certificate
	// Caddy renews rather than listed as imports of their own.
	Evidence []CertificateEvidence `json:"evidence,omitempty"`
}

// CertificateUser is one site or route that serves a certificate, as the
// page says it.
type CertificateUser struct {
	// Site is the entry of UsedBy this describes.
	Site string `json:"site"`
	// Label is the project and environment for a deployment's route,
	// "leftover route" for one whose deployment is gone, and otherwise the
	// site's own name.
	Label string `json:"label"`
	Href  string `json:"href"`
	// Leftover is a deployment route nothing deploys any more.
	Leftover bool `json:"leftover,omitempty"`
}

// expiryWarningDays matches Let's Encrypt's own renewal window: certbot
// renews at 30 days, so anything inside that window and still un-renewed is
// worth flagging.
const expiryWarningDays = 30

// ListCertificates reads certbot's live directory plus any certificate paths
// referenced by the proxy config, so a manually installed certificate is not
// invisible just because certbot does not know about it.
//
// It is every certificate on the host, Caddy's release copies included:
// deployment activation, preflight and the route summary find a release's
// certificate among them, and on a Docker Caddy host those copies are the
// only pair that covers its domains. What the operator reads as an inventory
// is CertificateInventory.
func (s *Service) ListCertificates(ctx context.Context) ([]Certificate, error) {
	return listCertificates(filepath.Join(letsencryptDir, "live"), importedDir, s.nginxVHosts(), s.tlsStreams()), nil
}

// tlsStreams are the streams nginx reads that serve TLS. A paused stream is
// left out: nothing breaks for it when the certificate expires.
func (s *Service) tlsStreams() []StreamSpec {
	entries, _ := os.ReadDir(s.streamDir())
	var out []StreamSpec
	for _, e := range entries {
		if !streamFileName(e) {
			continue
		}
		if entry := listStream(s.streamDir(), e); entry.CertPath != "" {
			out = append(out, entry.StreamSpec)
		}
	}
	return out
}

// CertificateInventory is ListCertificates as the Certificates page and the
// security posture read it: without the Caddy release copies no site serves,
// and with the certificates the Docker ingress serves and renews itself.
func (s *Service) CertificateInventory(ctx context.Context) ([]Certificate, error) {
	certs, err := s.ListCertificates(ctx)
	if err != nil {
		return nil, err
	}
	out, evidence := splitCaddyEvidence(certs)
	out = markLocalCALeaves(out)
	caddy, err := s.caddyInventory(ctx, evidence)
	if err != nil {
		return append(out, caddyInventoryFailure(err)), nil
	}
	return append(out, caddy...), nil
}

func certificateFile(path string) string {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved
	}
	return path
}

// listCertificates is ListCertificates with its directories as arguments, so
// the join between certificates and the sites that use them can be tested
// without /etc.
func listCertificates(liveDir, imported string, vhosts []VHost, streams []StreamSpec) []Certificate {
	index := map[string]int{}
	out := []Certificate{}

	// The same file reached by two paths — certbot's symlink and the target
	// a site names directly — is one certificate, and the sites that name it
	// are gathered onto that one entry rather than producing a second.
	add := func(path, source string, usedBy string) int {
		resolved := certificateFile(path)
		if i, ok := index[resolved]; ok {
			if usedBy != "" {
				out[i].UsedBy = append(out[i].UsedBy, usedBy)
			}
			return i
		}
		index[resolved] = len(out)
		cert, err := readCertificate(path)
		if err != nil {
			cert = &Certificate{
				Name: certificateName(path), Path: path,
				Error: err.Error(), Domains: []string{},
			}
		}
		cert.Source = source
		cert.UsedBy = []string{}
		cert.UsedByStreams = []string{}
		if usedBy != "" {
			cert.UsedBy = append(cert.UsedBy, usedBy)
		}
		out = append(out, *cert)
		return len(out) - 1
	}

	if entries, err := os.ReadDir(liveDir); err == nil {
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			add(filepath.Join(liveDir, e.Name(), "fullchain.pem"), "certbot", "")
		}
	}
	// Imported certificates live outside certbot's tree on purpose — a
	// renewal run must never be able to prune one it did not issue — which
	// means they have to be looked for separately or they would be invisible
	// until a vhost happened to reference one.
	if entries, err := os.ReadDir(imported); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				add(filepath.Join(imported, e.Name(), "fullchain.pem"), "imported", "")
			}
		}
	}
	for _, v := range vhosts {
		if v.CertPath != "" {
			add(v.CertPath, "nginx:"+v.Name, v.Name)
		}
	}
	for _, st := range streams {
		i := add(st.CertPath, "stream:"+st.Name, "")
		out[i].UsedByStreams = append(out[i].UsedByStreams, st.Name)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].DaysLeft != out[j].DaysLeft {
			return out[i].DaysLeft < out[j].DaysLeft
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// genericCertDirs are directory names that say where a certificate is kept
// rather than what it is for. certbot names the directory after the lineage,
// so its parent is the right name; a file dropped into /etc/nginx/ssl is
// better named after itself than after "ssl".
var genericCertDirs = map[string]bool{
	"ssl": true, "certs": true, "certificates": true, "tls": true, "pki": true,
	"private": true, "nginx": true, "conf.d": true, "etc": true, "": true,
}

// certificateName is the name a certificate shows under in the list.
func certificateName(path string) string {
	parent := filepath.Base(filepath.Dir(path))
	if genericCertDirs[strings.ToLower(parent)] || parent == "." || parent == "/" {
		base := filepath.Base(path)
		return strings.TrimSuffix(base, filepath.Ext(base))
	}
	return parent
}

func readCertificate(path string) (*Certificate, error) {
	parsed, err := readLeaf(path)
	if err != nil {
		return nil, err
	}
	return summarise(parsed, certificateName(path), path), nil
}

func summarise(c *x509.Certificate, name, path string) *Certificate {
	cert := &Certificate{
		Name: name, Path: path,
		Domains:       append([]string{}, c.DNSNames...),
		Issuer:        c.Issuer.CommonName,
		NotBefore:     c.NotBefore.UTC(),
		NotAfter:      c.NotAfter.UTC(),
		UsedBy:        []string{},
		UsedByStreams: []string{},
	}
	cert.Domains = append(cert.Domains, certificateAddresses(c)...)
	if len(cert.Domains) == 0 && c.Subject.CommonName != "" {
		cert.Domains = []string{c.Subject.CommonName}
	}
	if cert.Issuer == "" {
		cert.Issuer = c.Issuer.String()
	}
	cert.DaysLeft = int(time.Until(c.NotAfter).Hours() / 24)
	cert.Expired = time.Now().After(c.NotAfter)
	cert.Expiring = renewalDue(c.NotBefore, c.NotAfter, time.Now())
	cert.SelfSigned = c.Issuer.String() == c.Subject.String()
	cert.Staging = stagingIssuer(c)
	sum := sha256.Sum256(c.Raw)
	cert.Fingerprint = colonHex(sum[:])
	cert.Serial = colonHex(c.SerialNumber.Bytes())
	return cert
}

// stagingIssuer reports a certificate a staging authority signed, by the name
// Let's Encrypt gives every staging intermediate: "(STAGING) Riddling Rhubarb
// R12" now, "Fake LE Intermediate X1" before its 2020 hierarchy. The name is
// the tell: a staging chain fails verification exactly as a private CA's
// does, so trust alone cannot say which of the two a certificate is.
func stagingIssuer(c *x509.Certificate) bool {
	name := c.Issuer.CommonName
	return strings.HasPrefix(name, "(STAGING)") || strings.HasPrefix(name, "Fake LE ")
}

// CheckDomain opens a TLS connection and reports what the domain is actually
// serving. Reading the file on disk is not enough: a certificate can be renewed
// on disk and never reloaded, and only a live handshake catches that.
//
// It dials as a scan does (dialTLS), so it ends with ctx and holds the
// STARTTLS dialogue a port's service needs, as a scan's Auto does.
func CheckDomain(ctx context.Context, domain string, port int) (*Certificate, error) {
	if port == 0 {
		port = 443
	}
	conn, err := dialTLS(ctx, net.JoinHostPort(domain, fmt.Sprint(port)), domain, startTLSPorts[port], 0, 0)
	if err != nil {
		return &Certificate{Name: domain, Domains: []string{domain}, Source: "live", Error: err.Error()}, nil
	}
	defer conn.Close()

	state := conn.ConnectionState()
	if len(state.PeerCertificates) == 0 {
		return nil, fmt.Errorf("%s presented no certificate", domain)
	}
	cert := summarise(state.PeerCertificates[0], domain, "")
	cert.Source = "live"
	// Verify against the system roots separately so the report can say
	// "valid but untrusted" rather than conflating the two.
	roots, _ := x509.SystemCertPool()
	if _, err := state.PeerCertificates[0].Verify(x509.VerifyOptions{
		DNSName:       domain,
		Roots:         roots,
		Intermediates: intermediates(state.PeerCertificates),
	}); err != nil {
		cert.Error = err.Error()
	}
	return cert, nil
}

func intermediates(chain []*x509.Certificate) *x509.CertPool {
	pool := x509.NewCertPool()
	for _, c := range chain[1:] {
		pool.AddCert(c)
	}
	return pool
}
