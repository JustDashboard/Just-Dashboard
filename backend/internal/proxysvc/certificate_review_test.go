package proxysvc

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCertificateReviewComparesTheLeafAndAllItsUsers(t *testing.T) {
	held := Certificate{Path: "/pair.pem", Fingerprint: "old", UsedBy: []string{"b", "a"}, UsedByStreams: []string{"mail", "git"}}
	review := &CertificateReview{Path: held.Path, Fingerprint: "old", UsedBy: []string{"a", "b"}, UsedByStreams: []string{"git", "mail"}}
	if err := review.check(held); err != nil {
		t.Fatal(err)
	}
	for _, change := range []func(*Certificate){
		func(c *Certificate) { c.Fingerprint = "new" },
		func(c *Certificate) { c.Path = "/other.pem" },
		func(c *Certificate) { c.Error = "unreadable" },
		func(c *Certificate) { c.UsedBy = []string{"a", "c"} },
		func(c *Certificate) { c.UsedByStreams = []string{"mail", "sql"} },
	} {
		now := held
		change(&now)
		if !errors.Is(review.check(now), ErrCertificateChanged) {
			t.Errorf("accepted changed certificate %+v", now)
		}
	}
	if !errors.Is((&CertificateReview{}).check(Certificate{}), ErrCertificateChanged) {
		t.Error("two missing fingerprints do not identify a certificate")
	}
}

func TestDeleteReviewedImportKeepsAReplacementItsKeyAndBackups(t *testing.T) {
	useImportedDir(t)
	s := New(t.TempDir(), "")
	install := func(replace bool) *ImportResult {
		t.Helper()
		cert, key, _ := selfSigned(t, "app.example.com", time.Now().Add(time.Hour))
		res, err := ImportCertificate("app", cert, key, replace)
		if err != nil {
			t.Fatal(err)
		}
		return res
	}
	old := install(false)
	review := &CertificateReview{Path: old.CertPath, Fingerprint: old.Cert.Fingerprint}
	current := install(true)
	if err := s.DeleteReviewedImport("app", false, review); !errors.Is(err, ErrCertificateChanged) {
		t.Fatalf("delete after replacement: %v", err)
	}
	for _, path := range []string{old.CertPath, old.KeyPath, old.CertPath + ".bak", old.KeyPath + ".bak"} {
		if !exists(t, path) {
			t.Fatalf("lost %s", path)
		}
	}
	review.Fingerprint = current.Cert.Fingerprint
	site := filepath.Join(s.nginxDir, "conf.d", "first.conf")
	writeFile(t, site, "server {\n listen 443 ssl;\n ssl_certificate "+current.CertPath+";\n}\n")
	if err := s.DeleteReviewedImport("app", true, review); !errors.Is(err, ErrCertificateChanged) {
		t.Fatalf("a new site was not reviewed even with force: %v", err)
	}
	review.UsedBy = []string{"first.conf"}
	if err := os.Rename(site, filepath.Join(filepath.Dir(site), "other.conf")); err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteReviewedImport("app", true, review); !errors.Is(err, ErrCertificateChanged) {
		t.Fatalf("a same-count replacement site was not reviewed: %v", err)
	}
	review.UsedBy = []string{"other.conf"}
	stream := filepath.Join(s.streamDir(), "mail.conf")
	writeFile(t, stream, "server {\n listen 6443 ssl;\n ssl_certificate "+current.CertPath+";\n proxy_pass 10.0.0.5:6443;\n}\n")
	if err := s.DeleteReviewedImport("app", true, review); !errors.Is(err, ErrCertificateChanged) {
		t.Fatalf("a new stream was not reviewed even with force: %v", err)
	}
	review.UsedByStreams = []string{"mail"}
	if err := s.DeleteReviewedImport("app", true, review); err != nil || exists(t, old.CertPath) {
		t.Fatalf("matching deletion: %v", err)
	}
}

func TestCheckLineageChecksBothLeavesAndTheRenewalConfiguration(t *testing.T) {
	dir := t.TempDir()
	useLetsencryptDir(t, dir)
	s := New(t.TempDir(), "")
	name := "app.example.com"
	ca := newAuthority(t, "Test CA", nil)
	first, _, _ := ca.issue(t, []string{name}, time.Now().Add(time.Hour))
	second, _, _ := ca.issue(t, []string{name}, time.Now().Add(time.Hour))
	writeLineage(t, dir, name, productionACME, first)
	path := filepath.Join(dir, "live", name, "fullchain.pem")
	review := &CertificateReview{Path: path, Fingerprint: summarise(first, name, path).Fingerprint}
	lineages, err := readCertbotLineages(dir)
	if err != nil || len(lineages) != 1 || lineages[0].Fingerprint != review.Fingerprint {
		t.Fatalf("renewal and inventory disagree: %+v, %v", lineages, err)
	}
	if err := s.CheckLineage(name, review); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"cert.pem", "fullchain.pem"} {
		writeLineage(t, dir, name, productionACME, first)
		writeFile(t, filepath.Join(filepath.Dir(path), file), certPEM(second))
		if err := s.CheckLineage(name, review); !errors.Is(err, ErrCertificateChanged) {
			t.Errorf("changed %s accepted: %v", file, err)
		}
	}
	writeLineage(t, dir, name, productionACME, second)
	if err := s.CheckLineage(name, review); !errors.Is(err, ErrCertificateChanged) {
		t.Fatalf("renewed lineage was accepted: %v", err)
	}
	if err := s.CheckLineage(name, nil); err != nil {
		t.Fatalf("a legacy request now needs a review: %v", err)
	}
}

func TestDeleteReviewedCaddyCertificateKeepsAReplacement(t *testing.T) {
	useImportedDir(t)
	name := "unused.example.com"
	root, _, s := ingressHolding(t, []string{name}, nil)
	certs, err := s.CertificateInventory(t.Context())
	if err != nil || len(certs) != 1 {
		t.Fatalf("inventory: %+v, %v", certs, err)
	}
	review := &CertificateReview{Path: certs[0].Path, Fingerprint: certs[0].Fingerprint}
	path := filepath.Join(root, caddyCertificatePath(name))
	pair, _, _ := selfSigned(t, name, time.Now().Add(time.Hour))
	writeFile(t, path, pair)
	if _, err := s.DeleteReviewedCaddyCertificate(t.Context(), review.Path, nil, review); !errors.Is(err, ErrCertificateChanged) || !exists(t, path) {
		t.Fatalf("deleting a replacement: %v", err)
	}
}
