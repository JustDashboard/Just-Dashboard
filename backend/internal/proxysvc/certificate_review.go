package proxysvc

import (
	"errors"
	"path/filepath"
	"slices"
)

// CertificateReview is the part of an inventory row the operator confirmed.
// An older caller can omit it. A supplied review without a readable leaf
// never authorizes acting on whatever now occupies the name.
type CertificateReview struct {
	Path          string   `json:"path"`
	Fingerprint   string   `json:"fingerprint"`
	UsedBy        []string `json:"usedBy"`
	UsedByStreams []string `json:"usedByStreams"`
}

var ErrCertificateChanged = errors.New("the certificate or what uses it changed. Review the certificate again")

func (review *CertificateReview) check(cert Certificate) error {
	if review == nil {
		return nil
	}
	same := func(a, b []string) bool {
		return slices.Equal(slices.Sorted(slices.Values(a)), slices.Sorted(slices.Values(b)))
	}
	if cert.Error != "" || cert.Fingerprint == "" || review.Path != cert.Path ||
		review.Fingerprint != cert.Fingerprint || !same(review.UsedBy, cert.UsedBy) ||
		!same(review.UsedByStreams, cert.UsedByStreams) {
		return ErrCertificateChanged
	}
	return nil
}

// Read only this pair and its users, including disabled sites and streams,
// with the same link resolution as the inventory. The caller derives path
// from a validated name, never from a review supplied by the client.
func (s *Service) checkCertificateFile(path string, review *CertificateReview) error {
	if review == nil {
		return nil
	}
	cert, err := readCertificate(path)
	if err != nil {
		return ErrCertificateChanged
	}
	cert.UsedBy = sitesNaming(s.nginxVHosts(), []string{path}, false)
	resolved := certificateFile(path)
	for _, stream := range s.tlsStreams() {
		if certificateFile(stream.CertPath) == resolved {
			cert.UsedByStreams = append(cert.UsedByStreams, stream.Name)
		}
	}
	return review.check(*cert)
}

// CheckLineage checks both the inventory's full chain and the leaf certbot
// actually reads through the lineage's renewal configuration. A certbot job
// can wait behind a deployment that renews this very certificate.
func (s *Service) CheckLineage(name string, review *CertificateReview) error {
	if review == nil {
		return nil
	}
	if !certNameRe.MatchString(name) {
		return ErrCertificateChanged
	}
	path := filepath.Join(letsencryptDir, "live", name, "fullchain.pem")
	conf, err := readRenewalConf(filepath.Join(letsencryptDir, "renewal", name+".conf"))
	if err != nil || conf.FullChain != path {
		return ErrCertificateChanged
	}
	leaf, err := conf.leaf()
	if err != nil || summarise(leaf, name, path).Fingerprint != review.Fingerprint {
		return ErrCertificateChanged
	}
	return s.checkCertificateFile(path, review)
}
