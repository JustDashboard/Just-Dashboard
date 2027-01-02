package api

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/go-chi/chi/v5"
)

// mountCertificateRoutes is the certificates on this host and certbot's
// lifecycle for them: issue, import, renew, revoke, and the DNS credentials a
// DNS-01 challenge needs.
func (s *Server) mountCertificateRoutes(r chi.Router) {
	r.Method(http.MethodGet, "/", s.handle(s.handleCertList))
	r.Method(http.MethodGet, "/certbot", s.handle(s.handleCertbot))
	r.Method(http.MethodGet, "/dns-providers", s.handle(s.handleDNSProviders))
	s.mountPrivateCertificateRoutes(r)
	// What a listed file holds, read from disk: the chain, and of the key
	// only its path, mode and whether it matches.
	r.Method(http.MethodGet, "/detail", s.handle(s.handleCertDetail))
	// Decodes pasted text in memory; nothing is fetched or kept.
	r.Method(http.MethodPost, "/decode", s.handle(s.handleCertDecode))
	// The public parts of a listed file, which any TLS client is sent
	// anyway; never its key.
	r.Method(http.MethodGet, "/download", s.handle(s.handleCertDownload))
	// Checks over the files and the server blocks nginx loads: key modes,
	// shared and weak keys, mismatched pairs, names a block's certificate
	// does not cover, and certbot names that resolve elsewhere, asked of
	// this host's resolver for the host's own lineages only. Neither
	// answer carries a key.
	r.Method(http.MethodGet, "/coverage", s.handle(s.handleCertCoverage))
	r.Group(func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		// A handshake with each site that names a certificate: loopback
		// dials only, and only the page's reload offer needs them.
		r.Method(http.MethodGet, "/served", s.handle(s.handleCertServed))
		// The timeline reads the audit trail and the renewal record, both
		// administrators' reading.
		r.Method(http.MethodGet, "/history", s.handle(s.handleCertHistory))
		r.Method(http.MethodPost, "/issue", s.handle(s.handleCertIssue))
		// The argv an issuance would run, checked as /issue checks it and
		// run by nothing; the DNS token stays out of it, as a file path.
		r.Method(http.MethodPost, "/issue/preview", s.handle(s.handleCertIssuePreview))
		// What would fail the issuance, asked first: DNS and CAA queries for
		// the caller's names, and for a webroot a challenge file written
		// where certbot would and removed again, fetched over loopback.
		r.Method(http.MethodPost, "/issue/preflight", s.handle(s.handleCertIssuePreflight))
		// Where a finished certbot job failed, read from its own output.
		r.Method(http.MethodGet, "/jobs/{id}/diagnosis", s.handle(s.handleCertJobDiagnosis))
		// How close a real issuance for ?domains= is to Let's Encrypt's
		// limits, from certbot's archive and this process's failed runs.
		r.Method(http.MethodGet, "/rate-limits", s.handle(s.handleCertRateLimits))
		// The ACME account's contact: certbot asks the authority for it.
		r.Method(http.MethodGet, "/account", s.handle(s.handleCertAccount))
		// Every account certbot keeps, each contact asked of its authority,
		// and the authorities the issue form offers; whether an External
		// Account Binding is saved, never the key.
		r.Method(http.MethodGet, "/accounts", s.handle(s.handleCertAccounts))
		// certbot update_account for an account on disk, at its authority.
		r.Method(http.MethodPost, "/accounts/email", s.handle(s.handleCertAccountEmail))
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/import", s.handle(s.handleCertImport))
		// Writes nothing, but it may fetch an intermediate from the address
		// a certificate names, which is why it sits behind admin too.
		r.Method(http.MethodPost, "/import/inspect", s.handle(s.handleCertImportInspect))
		// Export is administrator-only because a private key can impersonate the site.
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/export", s.handle(s.handleCertExport))
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/dns-credentials", s.handle(s.handleDNSCredentials))
		// A DNS-01 dry run against a domain the caller names: an outbound
		// exchange with the authority and a write to that zone's DNS.
		r.Method(http.MethodPost, "/dns-credentials/{provider}/test", s.handle(s.handleDNSCredentialsTest))
		// Installing a package runs its maintainer's scripts as root, the
		// same tier as /packages/install.
		r.Method(http.MethodPost, "/certbot/install", s.handle(s.handleCertbotInstall))
		r.Method(http.MethodPost, "/renew", s.handle(s.handleCertRenew))
		// The renewal schedule's own record: the timer's service journal,
		// or certbot's log on a host that renews from cron, which holds
		// the ACME exchange itself.
		r.Method(http.MethodGet, "/renewal/log", s.handle(s.handleRenewalLog))
		r.Method(http.MethodPost, "/renewal/run", s.handle(s.handleRenewalRun))
		r.Method(http.MethodPut, "/renewal-hook", s.handle(s.handleRenewalHookInstall))
		s.mountCertTransparencyRoutes(r)
		// Caddy's release copies whose domain no route and no release names:
		// what the prune below would remove.
		r.Method(http.MethodGet, "/evidence", s.handle(s.handleCertEvidence))
		s.destructive(r, func(r chi.Router) {
			// Removing the hook stops nginx reloading after renewals; the
			// same switch puts it back, so no phrase.
			r.Method(http.MethodDelete, "/renewal-hook", s.handle(s.handleRenewalHookRemove))
			// Removing a saved DNS token is recoverable — paste it again
			// — so it takes the ordinary confirmation and no phrase.
			r.Method(http.MethodDelete, "/dns-credentials/{provider}", s.handle(s.handleDNSCredentialsRemove))
			// Removing an orphaned release copy loses only the record of a
			// certificate Caddy has since renewed or let go.
			r.Method(http.MethodDelete, "/evidence", s.handle(s.handleCertEvidencePrune))
			// Revocation cannot be undone: the authority publishes that
			// the certificate is no longer to be trusted, and every
			// client holding it starts refusing the site.
			r.Method(http.MethodPost, "/revoke", s.handle(s.handleCertRevoke))
			// Deleting without revoking leaves the certificate valid where
			// a copy of it is, and removes only this host's files and its
			// renewal: the ordinary confirmation, no phrase.
			r.Method(http.MethodPost, "/delete", s.handle(s.handleCertDelete))
			r.Method(http.MethodDelete, "/imported/{name}", s.handle(s.handleImportedDelete))
			// A certificate the Docker ingress holds for a name no route
			// serves: Caddy orders another if a route asks again, so the
			// ordinary confirmation and no phrase.
			r.Method(http.MethodDelete, "/caddy", s.handle(s.handleCaddyCertificateDelete))
		})
	})
}

// handleCertServed answers which certificate each enabled nginx site naming
// ?path= serves, asked of nginx over a handshake. ?settle=1 asks again for a
// few seconds while a site serves another: what to read right after a reload,
// which nginx finishes a moment after the signal.
func (s *Server) handleCertServed(w http.ResponseWriter, r *http.Request) error {
	path := r.URL.Query().Get("path")
	if path == "" {
		return httpx.BadRequest("path is required")
	}
	settle, err := httpx.QueryBool(r, "settle")
	if err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	served, err := s.modules.proxy.ServedCertificates(ctx, path, settle)
	if errors.Is(err, proxysvc.ErrCertificateNotListed) {
		return httpx.Err(http.StatusNotFound, "not_found", "No listed certificate has that path.")
	}
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, served)
	return nil
}

// handleCertCoverage answers which certificate covers each server name, and
// which listed certificates no server block names.
func (s *Server) handleCertCoverage(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	httpx.JSON(w, http.StatusOK, s.modules.proxy.CertificateCoverage(ctx))
	return nil
}

// handleCertDetail answers with the certificate file at ?path=, which must be
// one the inventory lists.
func (s *Server) handleCertDetail(w http.ResponseWriter, r *http.Request) error {
	path := r.URL.Query().Get("path")
	if path == "" {
		return httpx.BadRequest("path is required")
	}
	detail, err := s.modules.proxy.CertificateDetail(path)
	if errors.Is(err, proxysvc.ErrCertificateNotListed) {
		return httpx.Err(http.StatusForbidden, "not_listed", "Only a certificate the list shows can be read.")
	}
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, detail)
	return nil
}

// handleCertDownload answers with one public part of the listed certificate
// at ?path=: ?part= is fullchain, cert or chain.
func (s *Server) handleCertDownload(w http.ResponseWriter, r *http.Request) error {
	path := r.URL.Query().Get("path")
	if path == "" {
		return httpx.BadRequest("path is required")
	}
	file, err := s.modules.proxy.CertificatePart(path, r.URL.Query().Get("part"))
	if errors.Is(err, proxysvc.ErrCertificateNotListed) {
		return httpx.Err(http.StatusForbidden, "not_listed", "Only a certificate the list shows can be downloaded.")
	}
	if err != nil {
		return httpx.Refused(err)
	}
	writeCertificateFile(w, file)
	return nil
}

type certExportRequest struct {
	Path string `json:"path"`
	// Format is "key" for the PEM private key or "pfx".
	Format   string `json:"format"`
	Password string `json:"password"`
	Legacy   bool   `json:"legacy"`
}

// handleCertExport answers with the private key of the listed certificate
// at path, as PEM or in a password-sealed PFX. The audit entry names the certificate and the format and
// holds neither the key nor the password.
func (s *Server) handleCertExport(w http.ResponseWriter, r *http.Request) error {
	var req certExportRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Path == "" {
		return httpx.BadRequest("path is required")
	}
	part, err := s.modules.proxy.CertificatePart(req.Path, "cert")
	if errors.Is(err, proxysvc.ErrCertificateNotListed) {
		return httpx.Err(http.StatusForbidden, "not_listed", "Only a certificate the list shows can be exported.")
	}
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "certificates.export", part.Name,
		map[string]any{"path": req.Path, "format": req.Format, "legacy": req.Format == "pfx" && req.Legacy})
	var file *proxysvc.CertificateFile
	switch req.Format {
	case "key":
		file, _, err = s.modules.proxy.CertificateKeyFile(req.Path)
	case "pfx":
		ctx, cancel := timeoutCtx(r, 30*time.Second)
		defer cancel()
		file, err = s.modules.proxy.CertificatePFX(ctx, req.Path, req.Password, req.Legacy)
	default:
		return httpx.BadRequest("format must be key or pfx, not %q", req.Format)
	}
	if errors.Is(err, proxysvc.ErrKeyNotFound) {
		return httpx.Err(http.StatusNotFound, "no_key", "No private key is known for this certificate on this host.")
	}
	if err != nil {
		return httpx.Refused(err)
	}
	writeCertificateFile(w, file)
	return nil
}

// writeCertificateFile sends the file as a download no cache keeps.
func writeCertificateFile(w http.ResponseWriter, file *proxysvc.CertificateFile) {
	w.Header().Set("Content-Type", file.Type)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": file.Filename}))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(file.Body)
}

// handleCertHistory is the timeline of the certificate named ?name=: the
// versions certbot archived, what was done to it here, and the renewal runs
// that failed it.
func (s *Server) handleCertHistory(w http.ResponseWriter, r *http.Request) error {
	name := r.URL.Query().Get("name")
	if name == "" {
		return httpx.BadRequest("name is required")
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	events := proxysvc.ArchivedVersions(name)
	entries, _, err := s.Audit.List(ctx, audit.Filter{Action: "certificates.", Limit: 1000})
	if err != nil {
		return httpx.Internal(err)
	}
	for _, e := range entries {
		// Batch actions name every certificate they touched, joined.
		if !slices.Contains(strings.Split(e.Target, ", "), name) {
			continue
		}
		title := e.Action
		if !e.Success {
			title += " (failed)"
		}
		events = append(events, proxysvc.CertificateEvent{
			Time: e.TS, Kind: "audit", Title: title, Detail: "by " + e.Username,
		})
	}
	var logNote string
	if proxysvc.CertbotLineageExists(name) {
		log, err := s.modules.proxy.RenewalLog(ctx)
		if err != nil {
			logNote = "Renewal failures could not be read: " + err.Error()
		}
		events = append(events, proxysvc.RenewalFailuresFor(log, name)...)
	}
	sort.SliceStable(events, func(i, j int) bool { return events[i].Time.After(events[j].Time) })
	if events == nil {
		events = []proxysvc.CertificateEvent{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"events": events, "note": logNote})
	return nil
}

// handleCertDecode decodes a pasted PEM certificate chain or signing request.
func (s *Server) handleCertDecode(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		PEM string `json:"pem"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, proxysvc.MaxDecodeBytes+4<<10)
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if len(req.PEM) > proxysvc.MaxDecodeBytes {
		return httpx.Err(http.StatusRequestEntityTooLarge, "too_large", "Paste at most 256 KiB.")
	}
	decoded, err := proxysvc.DecodePEM(req.PEM)
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, decoded)
	return nil
}

func (s *Server) handleCertList(w http.ResponseWriter, r *http.Request) error {
	certs, err := s.modules.proxy.CertificateInventory(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	if err := s.labelCertificateUsers(r.Context(), certs); err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, certs)
	return nil
}

// labelCertificateUsers says who serves each certificate in the operator's
// words. UsedBy holds what the proxy knows a site by, and for a deployment
// that is its route's file name: "just-dashboard-env-12.conf" was the whole
// answer to "what breaks when this expires". A deployment's route becomes
// its project and environment and opens the project; a route whose
// deployment is gone, or archived, is a leftover and opens on Sites, where
// it can be removed.
func (s *Server) labelCertificateUsers(ctx context.Context, certs []proxysvc.Certificate) error {
	index := map[string]int{}
	var hosts []proxysvc.VHost
	for _, cert := range certs {
		for _, site := range cert.UsedBy {
			if _, seen := index[site]; !seen {
				index[site] = len(hosts)
				hosts = append(hosts, proxysvc.VHost{Name: site})
			}
		}
	}
	if len(hosts) == 0 {
		return nil
	}
	if err := s.markDeploymentRoutes(ctx, hosts); err != nil {
		return err
	}
	for i := range certs {
		if len(certs[i].UsedBy) == 0 {
			continue
		}
		labels := make([]proxysvc.CertificateUser, 0, len(certs[i].UsedBy))
		for _, site := range certs[i].UsedBy {
			labels = append(labels, certificateUser(hosts[index[site]]))
		}
		certs[i].UsedByLabels = labels
	}
	return nil
}

// certificateUser is one site as a certificate's reader is told of it.
func certificateUser(host proxysvc.VHost) proxysvc.CertificateUser {
	user := proxysvc.CertificateUser{Site: host.Name, Label: host.Name, Href: "/proxy/sites/" + url.PathEscape(host.Name)}
	switch owner := host.Owner; {
	case owner != nil && !owner.Archived:
		user.Label = owner.Project + " · " + owner.Environment
		user.Href = "/deploy/" + strconv.FormatInt(owner.ProjectID, 10)
	case deploymentRouteRe.MatchString(host.Name):
		user.Label, user.Leftover = "leftover route", true
	default:
		// A host the ingress's own Caddyfile serves is listed as
		// docker-caddy:<container>:<host>; the host is its name.
		if rest, found := strings.CutPrefix(host.Name, "docker-caddy:"); found {
			if _, name, ok := strings.Cut(rest, ":"); ok && name != "" {
				user.Label = name
			}
		}
	}
	return user
}

// handleCertbot answers with certbot's own view, parsed.
//
// It knows things the PEM files do not: which lineage a certificate belongs
// to, and whether anything is scheduled to renew it. The second is the one
// that matters — an expired Let's Encrypt certificate is almost never a
// forgotten renewal, it is a renewal timer that stopped and told nobody.
func (s *Server) handleCertbot(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 90*time.Second)
	defer cancel()
	state := s.modules.proxy.CertbotState(ctx)
	if !state.Available {
		return httpx.Err(http.StatusServiceUnavailable, "certbot_unavailable",
			"certbot is not installed on this host")
	}
	state.FillInstalls(ctx, s.modules.updates.Manager())
	httpx.JSON(w, http.StatusOK, state)
	return nil
}

// handleCertIssue starts an issuance and hands back the job to watch.
//
// The validation is synchronous and the command is not. A bad email, an
// unknown DNS provider or a wildcard over an HTTP challenge are all mistakes
// the operator should hear about in the response to their own click — not a
// minute later as a job that failed. Everything past that point is an ACME
// exchange with a certificate authority, which is exactly the kind of wait
// that wants a console rather than a spinner.
func (s *Server) handleCertIssue(w http.ResponseWriter, r *http.Request) error {
	var req proxysvc.IssueRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 90*time.Second)
	defer cancel()
	plan, credentials, binding, err := s.planCertIssue(ctx, req)
	if err != nil {
		return err
	}
	args := plan.Args
	replacing := plan.ReplacesTestCertificate
	authority := plan.Authority
	target := strings.Join(req.Domains, ", ")
	httpx.SetAudit(r, "certificates.issue", target,
		map[string]any{"method": req.Method, "testRun": req.Staging, "dryRun": req.DryRun, "replacesTestCertificate": replacing,
			"keyType": req.KeyType, "certName": req.CertName, "replacesKeyOf": plan.ReplacesKeyOf,
			"credentialsSaved": credentials != nil, "authority": authority.Server,
			"eabSaved": binding.save != nil, "eabUsed": binding.use != nil, "streamed": true})
	s.rememberCertbotEmail(r.Context(), req.Email)

	title := "Issuing a certificate for " + target
	switch {
	case req.DryRun:
		title = "Dry run for " + target
	case req.Staging:
		title = testIssueTitle + target
	case replacing:
		title = "Replacing the test certificate for " + target
	case plan.ReplacesKeyOf != "":
		title = "Replacing the key of " + plan.ReplacesKeyOf
	}
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapSystemAdmin,
		Kind:       "certbot.issue", Title: title, Target: target, Timeout: 10 * time.Minute,
	}, func(ctx context.Context, out jobs.Emitter) error {
		if credentials != nil {
			path, err := credentials.Save()
			if err != nil {
				return fmt.Errorf("the %s credentials could not be saved: %w", credentials.Provider().Name, err)
			}
			out.Status("Saved the %s credentials to %s, readable by root only.", credentials.Provider().Name, path)
		}
		kept := ""
		switch {
		case req.Staging || req.DryRun:
			// certbot's --dry-run asks its staging authority only when no
			// other server is named; with one configured it rehearses there.
			if !authority.LetsEncrypt {
				out.Status("A test run: certbot goes through the whole exchange with %s and saves nothing — no certificate is written.", authority.Server)
			} else {
				out.Status("A test run: certbot goes through the whole exchange with Let's Encrypt's staging authority and saves nothing — no certificate is written, and nothing counts against the real rate limits.")
			}
		case replacing:
			out.Status("These names have a test certificate from a staging authority. certbot replaces it with a real one rather than keeping it until it is due.")
		case plan.ReplacesKeyOf != "":
			out.Status("%s has a key of another type or size. certbot issues it again with the new key rather than keeping it until it is due, which counts as a duplicate certificate.", plan.ReplacesKeyOf)
		default:
			if authority.Staging {
				out.Status("%s is a staging authority: the certificate it signs is a test one, and browsers refuse it.", authority.Server)
			}
			kept = "certbot did not issue a new certificate: the one these names already have is not due for renewal yet, so it was kept as it is."
		}
		var changed []string
		err := s.withBinding(ctx, out, authority, binding, args, func(args []string) error {
			var err error
			changed, err = certbotJob(ctx, out, args, kept)
			return err
		})
		if err != nil {
			return err
		}
		if err := s.reloadAfterRenewal(ctx, out, changed); err != nil {
			return err
		}
		if replacing {
			// Whether nginx serves the new files is asked of nginx: certonly
			// reloads nothing itself, but it runs certbot's deploy hooks on a
			// renewed lineage, and one that reloads nginx is how most hosts
			// keep certonly certificates served.
			served, err := s.modules.proxy.ServedLineage(ctx, req.Domains, true)
			if err != nil {
				out.Status("The real certificate replaced the test one on disk. Which certificate nginx serves could not be checked: %v.", err)
			} else {
				out.Status("%s", proxysvc.ReplacementServed(served))
			}
		}
		return nil
	})
}

// planCertIssue checks an issuance request whole: the argv, the DNS token
// and the External Account Binding it carries. Both are saved by the job,
// first thing, so a refused request — or one that finds certbot busy —
// leaves nothing on disk or in the database.
func (s *Server) planCertIssue(ctx context.Context, req proxysvc.IssueRequest) (proxysvc.IssuePlan, *proxysvc.DNSCredentials, issueBinding, error) {
	plan, err := s.modules.proxy.PlanIssue(ctx, req)
	if err != nil {
		return plan, nil, issueBinding{}, httpx.Refused(err)
	}
	binding, err := s.planIssueBinding(ctx, req, plan.Authority)
	if err != nil {
		return plan, nil, binding, err
	}
	if req.Method != "dns" || strings.TrimSpace(req.Credentials) == "" {
		return plan, nil, binding, nil
	}
	checked, err := proxysvc.CheckDNSCredentials(req.DNSProvider, req.Credentials)
	if err != nil {
		return plan, nil, binding, httpx.Refused(err)
	}
	return plan, &checked, binding, nil
}

// handleCertIssuePreview answers with the command /issue would run for the
// same request, refused the same way. Nothing is saved or run.
func (s *Server) handleCertIssuePreview(w http.ResponseWriter, r *http.Request) error {
	var req proxysvc.IssueRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 90*time.Second)
	defer cancel()
	plan, _, binding, err := s.planCertIssue(ctx, req)
	if err != nil {
		return err
	}
	plan.Args = append([]string{"certbot"}, plan.Args...)
	if binding.use != nil {
		// The job's file is made when it starts; its name is mktemp's.
		plan.Args = append(plan.Args, "--config", "/tmp/just-dashboard-eab.XXXXXXXXXX")
	}
	httpx.JSON(w, http.StatusOK, plan)
	return nil
}

// handleCertIssuePreflight checks the request's names before a run: where
// they resolve, their CAA records, the challenge path, the lineage certbot
// would use and the rate limits. The challenge file it writes is removed
// before it answers, so it records no audit entry.
func (s *Server) handleCertIssuePreflight(w http.ResponseWriter, r *http.Request) error {
	var req proxysvc.IssueRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	result, err := s.modules.proxy.IssuePreflight(ctx, req, s.failedIssues())
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

func (s *Server) handleCertRateLimits(w http.ResponseWriter, r *http.Request) error {
	var domains []string
	for _, d := range strings.Split(r.URL.Query().Get("domains"), ",") {
		if d = strings.TrimSpace(d); d != "" {
			domains = append(domains, d)
		}
	}
	if len(domains) == 0 || len(domains) > 100 {
		return httpx.BadRequest("name between 1 and 100 domains")
	}
	for _, d := range domains {
		if !proxysvc.ValidCertDomain(d) {
			return httpx.BadRequest("%q is not a valid domain name", d)
		}
	}
	httpx.JSON(w, http.StatusOK, proxysvc.CertificateRateLimits(domains, s.failedIssues()))
	return nil
}

// testIssueTitle opens a test run's job title, which is how a failed run
// that counts against the real limits is told from one that does not.
const testIssueTitle = "Test issuance for "

// failedIssues is the real issuance runs that failed while this process
// held their jobs.
func (s *Server) failedIssues() []proxysvc.FailedIssue {
	var failed []proxysvc.FailedIssue
	for _, job := range s.modules.jobs.List() {
		if job.Kind != "certbot.issue" || job.Status != jobs.StatusFailed || job.EndedAt == nil ||
			strings.HasPrefix(job.Title, testIssueTitle) {
			continue
		}
		failed = append(failed, proxysvc.FailedIssue{Domains: strings.Split(job.Target, ", "), At: *job.EndedAt})
	}
	return failed
}

// handleCertAccount answers with the ACME account a real issuance orders
// under, so the form can offer its contact rather than ask for it again.
func (s *Server) handleCertAccount(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 45*time.Second)
	defer cancel()
	account, err := proxysvc.CertbotAccount(ctx)
	if err != nil {
		return httpx.Err(http.StatusServiceUnavailable, "certbot_unavailable", err.Error())
	}
	httpx.JSON(w, http.StatusOK, account)
	return nil
}

// startCertbotJob starts a certbot job unless another is running. A second
// certbot fails on the lock the first holds, and the page's console would
// swap the running job for the one that is about to fail.
//
// The job family keeps two of the page's jobs apart; certbot's turn
// (proxysvc.HoldCertbot) keeps a job and a deployment run's order apart. A
// job that finds a run ordering starts as it always did and waits for the
// run inside its own console, saying so, as the run waits for a job.
func (s *Server) startCertbotJob(w http.ResponseWriter, r *http.Request, spec jobs.Spec, run jobs.Runner) error {
	spec.StartedBy = httpx.MustPrincipal(r).Username()
	holder := spec.Title + " (started by " + spec.StartedBy + " from the Certificates page)"
	job, ok := s.modules.jobs.StartExclusive("certbot.", spec, func(ctx context.Context, out jobs.Emitter) error {
		release, err := proxysvc.HoldCertbot(ctx, holder, func(holder string) {
			out.Status("Waiting for certbot, which is busy with %s; this job continues when it finishes.", holder)
		})
		if err != nil {
			return err
		}
		defer release()
		return run(ctx, out)
	})
	if !ok {
		if !strings.HasPrefix(job.Kind, "certbot.") {
			return packageJobBusy(job)
		}
		return httpx.Err(http.StatusConflict, "certbot_busy",
			fmt.Sprintf("certbot is already running (%s, started by %s). Wait for it to finish.", job.Title, job.StartedBy))
	}
	httpx.JSON(w, http.StatusAccepted, job)
	return nil
}

// certbotJob runs certbot and turns a non-zero exit into an error, so a failed
// order reads as a failed job rather than as a job that succeeded while
// printing a problem. It answers with the lineages the run renewed or issued.
//
// kept, when set, is what to say if certbot exits 0 having replaced nothing.
// It does that when a certificate is not due — "no action taken" on an
// issuance, "not due for renewal" on a renewal — and the job read as a
// success that had done what was asked. The lineages' serials, compared
// before and after, tell the two apart whatever certbot's wording.
func certbotJob(ctx context.Context, out jobs.Emitter, args []string, kept string) ([]string, error) {
	return checkedCertbotJob(ctx, out, args, kept, nil)
}

// Check after the job has its turn and certbot is ready to run. A deployment
// could have renewed the lineage while this job was waiting for it.
func checkedCertbotJob(ctx context.Context, out jobs.Emitter, args []string, kept string, check func() error) ([]string, error) {
	environment, err := proxysvc.CertbotEnvironment()
	if err != nil {
		return nil, err
	}
	cmd, err := proxysvc.CertbotCommand(ctx, environment, args...)
	if err != nil {
		return nil, err
	}
	before, beforeErr := proxysvc.CertbotSerials()
	if check != nil {
		if err := check(); err != nil {
			return nil, err
		}
	}
	code, err := out.RunCmd(cmd, append([]string{"certbot"}, args...))
	if err != nil {
		return nil, err
	}
	if code != 0 {
		return nil, fmt.Errorf("certbot exited %d — the last lines above say why", code)
	}
	if beforeErr != nil {
		return nil, nil
	}
	after, err := proxysvc.CertbotSerials()
	if err != nil {
		return nil, nil
	}
	if kept != "" && len(before) > 0 && maps.Equal(before, after) {
		out.Status("%s", kept)
	}
	return proxysvc.ChangedLineages(before, after), nil
}

// reloadAfterRenewal reloads nginx once a run has renewed a certificate an
// enabled site serves, and refreshes the Docker Caddy ingress's copies of
// what it renewed. nginx keeps the certificate it read at its last reload,
// and certbot reloads it only for a lineage its nginx plugin installed —
// never for a brand-new one, whatever hooks are installed; a Caddy route
// serves an immutable copy of its lineage, which only the dashboard moves
// on. The reload tests the configuration first, and a failing test is the
// job's failure, as is a copy that could not be refreshed: the certificate
// is renewed, but no browser gets it.
func (s *Server) reloadAfterRenewal(ctx context.Context, out jobs.Emitter, changed []string) error {
	if len(changed) == 0 {
		return nil
	}
	var failures []error
	routes, err := s.modules.proxy.RefreshIngressCertificates(ctx)
	switch {
	case errors.Is(err, proxysvc.ErrIngressUnavailable):
		// Nothing is known to serve a copy: the pass refreshes any route
		// that does once the ingress answers, so this is said, not failed.
		out.Status("%s", proxysvc.NotRefreshedFor(err).Error())
	case err != nil:
		failures = append(failures, proxysvc.NotRefreshedFor(err))
	case len(routes) > 0:
		out.Status("%s", proxysvc.RefreshedFor(routes))
	}
	if sites := s.modules.proxy.SitesServingLineages(changed); len(sites) > 0 {
		res, err := s.modules.proxy.Reload(ctx, proxysvc.KindNginx)
		if err != nil {
			why := err.Error()
			if errors.Is(err, proxysvc.ErrInvalidConf) {
				why = "its configuration test failed"
				if res != nil && res.Validation != nil {
					for _, line := range strings.Split(strings.TrimSpace(res.Validation.Output), "\n") {
						out.Line("stderr", line)
					}
				}
			}
			failures = append(failures, proxysvc.NotReloadedFor(sites, why))
		} else {
			out.Status("%s", proxysvc.ReloadedFor(sites))
		}
	}
	return errors.Join(failures...)
}

type renewRequest struct {
	Name   string `json:"name"`
	DryRun bool   `json:"dryRun"`
	Force  bool   `json:"force"`
}

func (s *Server) handleCertRenew(w http.ResponseWriter, r *http.Request) error {
	var req renewRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	args, err := s.modules.proxy.RenewArgs(req.Name, req.DryRun, req.Force)
	if err != nil {
		return httpx.Refused(err)
	}
	target := req.Name
	if target == "" {
		target = "every certificate due"
	}
	httpx.SetAudit(r, "certificates.renew", target,
		map[string]any{"dryRun": req.DryRun, "force": req.Force, "streamed": true})

	title := "Renewing " + target
	if req.DryRun {
		title = "Dry run: renewing " + target
	}
	kept := ""
	switch {
	case req.DryRun || req.Force:
	case req.Name == "":
		kept = "Nothing was due for renewal, so certbot changed nothing."
	default:
		kept = req.Name + " is not due for renewal yet, so certbot left it as it was."
	}
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapSystemAdmin,
		Kind:       "certbot.renew", Title: title, Target: target, Timeout: 10 * time.Minute,
	}, func(ctx context.Context, out jobs.Emitter) error {
		if req.DryRun {
			out.Status("A dry run performs the whole exchange against the staging authority and changes nothing on disk.")
		}
		if req.Force {
			out.Status("Forced renewal spends one of the five duplicate certificates Let's Encrypt allows per week.")
		}
		changed, err := certbotJob(ctx, out, args, kept)
		if err != nil {
			return err
		}
		return s.reloadAfterRenewal(ctx, out, changed)
	})
}

// handleRenewalRun starts the service the renewal timer starts, now, and
// reports its run. It is the timer's renewal rather than one of this page's:
// systemd records how it went, so the page's reading of the schedule
// changes with it — what an operator wants after fixing why it failed.
func (s *Server) handleRenewalRun(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	service, err := proxysvc.RenewalServiceFor(ctx)
	if errors.Is(err, proxysvc.ErrRenewalNotSystemd) {
		return httpx.Err(http.StatusConflict, "renewal_not_systemd",
			"certbot renews from cron here, so there is no service to start. Use Renew all due instead.")
	}
	if err != nil {
		return httpx.Err(http.StatusConflict, "renewal_not_scheduled", err.Error())
	}
	httpx.SetAudit(r, "certificates.renewal.run", service, map[string]any{"streamed": true})
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapSystemAdmin,
		Kind:       "certbot.renewal", Title: "Running " + service, Target: service, Timeout: 15 * time.Minute,
	}, func(ctx context.Context, out jobs.Emitter) error {
		before, _ := proxysvc.CertbotSerials()
		previous, running, err := proxysvc.RenewalInvocation(ctx, service)
		if err != nil {
			return err
		}
		if running {
			// Starting a run in progress waits for it: that run is ours.
			previous = ""
			out.Status("%s is already running; waiting for it to finish.", service)
		}
		out.Status("%s is the renewal the timer runs: certbot renews every certificate that is due, and systemd records how it went.", service)
		started := make(chan renewalStart, 1)
		go func() {
			code, err := out.RunCmd(proxysvc.StartRenewalCommand(ctx, service), []string{"systemctl", "start", service})
			started <- renewalStart{code, err}
		}()
		var start renewalStart
		select {
		case start = <-started:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			return s.stopRenewalRun(ctx, out, service, before, started)
		}
		code, err := start.code, start.err
		if err != nil {
			return err
		}
		run, failures, reason, readErr := proxysvc.RenewalRunAfter(ctx, service, previous)
		if readErr == nil {
			for _, line := range run.Lines {
				if !line.Systemd {
					out.Line("stdout", line.Text)
				}
			}
		}
		changed := []string{}
		if after, err := proxysvc.CertbotSerials(); err == nil {
			changed = proxysvc.ChangedLineages(before, after)
		}
		if len(changed) > 0 {
			out.Status("Renewed %s.", strings.Join(changed, ", "))
		}
		failed := code != 0 || (run != nil && run.Result == "failed")
		if !failed {
			if len(changed) == 0 {
				out.Status("Nothing was due for renewal, so certbot changed nothing.")
			}
			return s.reloadAfterRenewal(ctx, out, changed)
		}
		// What did renew still has to reach nginx.
		if err := s.reloadAfterRenewal(ctx, out, changed); err != nil {
			out.Status("%s", err.Error())
		}
		return renewalRunFailure(service, code, failures, reason, readErr)
	})
}

// renewalStart is how the `systemctl start` that waits on a renewal run
// ended.
type renewalStart struct {
	code int
	err  error
}

// stopRenewalRun stops the run of the renewal service a stopped or timed-out
// job started. The systemctl that waits on the run is only a client:
// killing it leaves systemd's start and certbot running. The job holds
// certbot's lock until the service has stopped, and a certificate certbot
// saved before it stopped is renewed all the same, so nginx is reloaded for
// it as after any run.
func (s *Server) stopRenewalRun(ctx context.Context, out jobs.Emitter, service string, before map[string]string, started <-chan renewalStart) error {
	stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
	defer cancel()
	out.Status("Stopping %s: systemd ends certbot's run.", service)
	output, err := proxysvc.StopRenewalCommand(stopCtx, service).CombinedOutput()
	for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
		if line != "" {
			out.Line("stderr", line)
		}
	}
	if err != nil {
		out.Status("%s could not be stopped (%v), so it keeps running and the page reads it as running until it ends.", service, err)
		return ctx.Err()
	}
	// The start waiting on the run returns once the run is over.
	select {
	case <-started:
	case <-stopCtx.Done():
	}
	out.Status("Stopped %s.", service)
	if after, err := proxysvc.CertbotSerials(); err == nil {
		if changed := proxysvc.ChangedLineages(before, after); len(changed) > 0 {
			out.Status("Renewed %s before it stopped.", strings.Join(changed, ", "))
			if err := s.reloadAfterRenewal(stopCtx, out, changed); err != nil {
				out.Status("%s", err.Error())
			}
		}
	}
	return ctx.Err()
}

// renewalRunFailure is a failed run of the renewal service, in the words its
// journal gives.
func renewalRunFailure(service string, code int, failures []proxysvc.RenewalFailure, reason string, readErr error) error {
	switch {
	case len(failures) > 0:
		parts := make([]string, 0, len(failures))
		for _, f := range failures {
			parts = append(parts, f.Lineage+": "+f.Reason)
		}
		return fmt.Errorf("%s failed to renew %s", service, strings.Join(parts, "; "))
	case reason != "":
		return fmt.Errorf("%s failed: %s", service, reason)
	case readErr != nil && code != 0:
		return fmt.Errorf("systemctl start %s exited %d — the lines above say why", service, code)
	}
	return fmt.Errorf("%s failed (exit %d)", service, code)
}

// handleRenewalLog answers with the renewal schedule's recent runs.
func (s *Server) handleRenewalLog(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	log, err := s.modules.proxy.RenewalLog(ctx)
	if errors.Is(err, proxysvc.ErrRenewalNotScheduled) {
		return httpx.Err(http.StatusServiceUnavailable, "renewal_not_scheduled", err.Error())
	}
	if err != nil {
		return httpx.Err(http.StatusBadGateway, "renewal_log", err.Error()).Retry()
	}
	httpx.JSON(w, http.StatusOK, log)
	return nil
}

// handleRenewalHookInstall installs the deploy hook that reloads nginx after
// every renewal, or restores it over a copy changed by hand.
func (s *Server) handleRenewalHookInstall(w http.ResponseWriter, r *http.Request) error {
	before, _ := proxysvc.RenewalHookStatus()
	hook, err := proxysvc.InstallRenewalHook()
	if errors.Is(err, proxysvc.ErrRenewalHookForeign) {
		return httpx.Err(http.StatusConflict, "hook_foreign",
			hook.Path+" is not this dashboard's file, so it is left as it is.")
	}
	if err != nil {
		return httpx.Err(http.StatusInternalServerError, "hook_write_failed", "The hook could not be written: "+err.Error())
	}
	httpx.SetAudit(r, "certificates.renewal-hook.install", hook.Path, map[string]any{"was": before.State})
	httpx.JSON(w, http.StatusOK, hook)
	return nil
}

func (s *Server) handleRenewalHookRemove(w http.ResponseWriter, r *http.Request) error {
	before, _ := proxysvc.RenewalHookStatus()
	hook, err := proxysvc.RemoveRenewalHook()
	switch {
	case errors.Is(err, proxysvc.ErrRenewalHookForeign):
		return httpx.Err(http.StatusConflict, "hook_foreign",
			hook.Path+" is not this dashboard's file, so it is left as it is.")
	case errors.Is(err, proxysvc.ErrRenewalHookMissing):
		return httpx.Err(http.StatusNotFound, "not_found", "The hook is not installed.")
	case err != nil:
		return httpx.Err(http.StatusInternalServerError, "hook_write_failed", "The hook could not be removed: "+err.Error())
	}
	httpx.SetAudit(r, "certificates.renewal-hook.remove", hook.Path, map[string]any{"was": before.State})
	httpx.JSON(w, http.StatusOK, hook)
	return nil
}

type revokeRequest struct {
	Name   string                      `json:"name"`
	Expect *proxysvc.CertificateReview `json:"expect,omitempty"`
}

func certificateChanged() error {
	return httpx.Err(http.StatusConflict, "certificate_changed", proxysvc.ErrCertificateChanged.Error())
}

// handleCertRevoke is irreversible in the way that matters: the authority
// records the certificate as untrusted and there is no undo, so every client
// holding it starts refusing the site.
func (s *Server) handleCertRevoke(w http.ResponseWriter, r *http.Request) error {
	var req revokeRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	args, err := s.modules.proxy.RevokeArgs(req.Name)
	if err != nil {
		return httpx.Refused(err)
	}
	if err := s.modules.proxy.CheckLineage(req.Name, req.Expect); err != nil {
		return certificateChanged()
	}
	httpx.SetAudit(r, "certificates.revoke", req.Name, map[string]any{"streamed": true})
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapDestructive,
		Kind:       "certbot.revoke", Title: "Revoking " + req.Name, Target: req.Name,
		Timeout: 5 * time.Minute,
	}, func(ctx context.Context, out jobs.Emitter) error {
		_, err := checkedCertbotJob(ctx, out, args, "", func() error {
			return s.modules.proxy.CheckLineage(req.Name, req.Expect)
		})
		return err
	})
}

type certDeleteRequest struct {
	// Names are certbot lineages, deleted one after another in one job:
	// certbot holds one lock for all of its work.
	Names []string `json:"names"`
	// Force deletes a lineage an enabled site serves.
	Force bool `json:"force"`
	// Expect, if present, has one review per name in the same order.
	Expect []proxysvc.CertificateReview `json:"expect,omitempty"`
}

func (req certDeleteRequest) review(i int) *proxysvc.CertificateReview {
	if req.Expect == nil {
		return nil
	}
	return &req.Expect[i]
}

// handleCertDelete runs certbot delete over lineages, which removes their
// files and renewal configuration and revokes nothing. A lineage an enabled
// site serves is refused before the job starts unless the operator
// acknowledged it.
func (s *Server) handleCertDelete(w http.ResponseWriter, r *http.Request) error {
	var req certDeleteRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if len(req.Names) == 0 {
		return httpx.BadRequest("names is required")
	}
	if req.Expect != nil && len(req.Expect) != len(req.Names) {
		return httpx.BadRequest("expect must include one review per lineage")
	}
	runs := make([][]string, 0, len(req.Names))
	var served []string
	for i, name := range req.Names {
		args, err := s.modules.proxy.DeleteArgs(name)
		if err != nil {
			return httpx.Refused(err)
		}
		if err := s.modules.proxy.CheckLineage(name, req.review(i)); err != nil {
			return certificateChanged()
		}
		if err := s.modules.proxy.LineageInUse(name, req.Force); err != nil {
			return certificateInUse(err)
		}
		served = append(served, s.modules.proxy.SitesServingLineages([]string{name})...)
		runs = append(runs, args)
	}
	target := strings.Join(req.Names, ", ")
	httpx.SetAudit(r, "certificates.delete", target,
		map[string]any{"force": req.Force, "servedBy": served, "streamed": true})
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapDestructive,
		Kind:       "certbot.delete", Title: "Deleting " + target, Target: target, Timeout: 5 * time.Minute,
	}, func(ctx context.Context, out jobs.Emitter) error {
		out.Status("certbot deletes the files and the renewal configuration and revokes nothing: a copy of the certificate elsewhere stays valid until it expires.")
		for i, args := range runs {
			if _, err := checkedCertbotJob(ctx, out, args, "", func() error {
				name := req.Names[i]
				if err := s.modules.proxy.CheckLineage(name, req.review(i)); err != nil {
					return err
				}
				return s.modules.proxy.LineageInUse(name, req.Force)
			}); err != nil {
				return fmt.Errorf("%s: %w", req.Names[i], err)
			}
			out.Status("Deleted %s.", req.Names[i])
		}
		if len(served) > 0 {
			out.Status("nginx keeps serving what it read at its last reload. Point %s at another certificate before the next reload, which fails until then.",
				strings.Join(served, ", "))
		}
		return nil
	})
}

// handleImportedDelete removes an imported certificate and its key.
func (s *Server) handleImportedDelete(w http.ResponseWriter, r *http.Request) error {
	name := chi.URLParam(r, "name")
	force, err := httpx.QueryBool(r, "force")
	if err != nil {
		return err
	}
	var req struct {
		Expect *proxysvc.CertificateReview `json:"expect"`
	}
	if err := httpx.DecodeOptionalJSON(r, &req); err != nil {
		return err
	}
	err = s.modules.proxy.DeleteReviewedImport(name, force, req.Expect)
	var inUse *proxysvc.CertificateInUseError
	switch {
	case errors.Is(err, proxysvc.ErrCertificateChanged):
		return certificateChanged()
	case errors.As(err, &inUse):
		return certificateInUse(err)
	case errors.Is(err, proxysvc.ErrImportNotFound):
		return httpx.Err(http.StatusNotFound, "not_found", err.Error())
	case err != nil:
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "certificates.imported.delete", name, map[string]any{"force": force})
	httpx.NoContent(w)
	return nil
}

// handleCaddyCertificateDelete removes a certificate the Docker ingress holds
// and no route serves, by the path the inventory lists it at. The routes are
// read again here: one that serves the name refuses the delete, and so does
// a Caddy that cannot be asked.
func (s *Server) handleCaddyCertificateDelete(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Path   string                      `json:"path"`
		Expect *proxysvc.CertificateReview `json:"expect,omitempty"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Path == "" {
		return httpx.BadRequest("path is required")
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	released, err := s.modules.deployRuns.ReleasedHostnames(ctx)
	if err != nil {
		return httpx.Internal(err)
	}
	out, err := s.modules.proxy.DeleteReviewedCaddyCertificate(ctx, req.Path, released, req.Expect)
	var inUse *proxysvc.CaddyCertificateInUseError
	var problem *proxysvc.IngressProblem
	switch {
	case errors.Is(err, proxysvc.ErrCertificateChanged):
		return certificateChanged()
	case errors.As(err, &inUse):
		labelled := make([]string, 0, len(inUse.Routes))
		for _, route := range inUse.Routes {
			hosts := []proxysvc.VHost{{Name: route}}
			if err := s.markDeploymentRoutes(ctx, hosts); err != nil {
				return httpx.Internal(err)
			}
			user := certificateUser(hosts[0])
			if user.Leftover {
				user.Label = "the leftover route " + route
			}
			labelled = append(labelled, user.Label)
		}
		return certificateInUse(&proxysvc.CaddyCertificateInUseError{Name: inUse.Name, Routes: labelled})
	case errors.Is(err, proxysvc.ErrCaddyCertificatePath):
		return httpx.Refused(err)
	case errors.Is(err, proxysvc.ErrCaddyCertificateNotFound), errors.Is(err, proxysvc.ErrNoCaddyIngress):
		return httpx.Err(http.StatusNotFound, "not_found", err.Error())
	case errors.As(err, &problem):
		return ingressProblemError(problem)
	case err != nil:
		// Not knowing what Caddy serves is not "unused": nothing was removed.
		return httpx.Err(http.StatusServiceUnavailable, "caddy_unreadable", err.Error())
	}
	detail := map[string]any{"path": out.Path, "copies": out.Copies, "keptCopies": out.KeptCopies}
	if out.CopiesError != "" {
		detail["copiesError"] = out.CopiesError
	}
	httpx.SetAudit(r, "certificates.caddy.delete", out.Name, detail)
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// certificateInUse is the refusal to delete a certificate a site serves; its
// message names the sites.
func certificateInUse(err error) error {
	return httpx.Err(http.StatusConflict, "in_use", err.Error())
}

func (s *Server) handleDNSProviders(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 90*time.Second)
	defer cancel()
	providers, err := s.modules.proxy.ListDNSProviders(ctx)
	if err != nil {
		return httpx.Err(http.StatusBadGateway, "certbot_plugins", err.Error()).Retry()
	}
	httpx.JSON(w, http.StatusOK, providers)
	return nil
}

type dnsCredentialsRequest struct {
	Provider    string `json:"provider"`
	Credentials string `json:"credentials"`
}

// handleDNSCredentials stores an API token for a DNS plugin. The token is a
// credential for somebody's whole DNS zone, so it is written 0600 into
// certbot's own tree and never read back out — the UI shows whether one exists,
// not what it is.
func (s *Server) handleDNSCredentials(w http.ResponseWriter, r *http.Request) error {
	var req dnsCredentialsRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	path, err := proxysvc.WriteDNSCredentials(req.Provider, req.Credentials)
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "certificates.dns.credentials", req.Provider, map[string]any{"file": path})
	httpx.JSON(w, http.StatusOK, map[string]any{"provider": req.Provider, "saved": true})
	return nil
}

type dnsTestRequest struct {
	Domain string `json:"domain"`
}

// handleDNSCredentialsTest rehearses a DNS-01 challenge through a provider's
// saved credentials: certbot's --dry-run, streamed as a job, nothing saved.
func (s *Server) handleDNSCredentialsTest(w http.ResponseWriter, r *http.Request) error {
	var req dnsTestRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	provider := chi.URLParam(r, "provider")
	ctx, cancel := timeoutCtx(r, 90*time.Second)
	defer cancel()
	args, err := proxysvc.DNSTestArgs(ctx, provider, req.Domain)
	if err != nil {
		return httpx.Refused(err)
	}
	name := provider
	if p, ok := proxysvc.DNSProviderFor(provider); ok {
		name = p.Name
	}
	httpx.SetAudit(r, "certificates.dns.credentials.test", provider, map[string]any{"domain": req.Domain, "streamed": true})
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapSystemAdmin,
		Kind:       "certbot.dns-test", Title: "Testing the " + name + " credentials on " + req.Domain,
		Target: req.Domain, Timeout: 10 * time.Minute,
	}, func(ctx context.Context, out jobs.Emitter) error {
		out.Status("A dry run: certbot writes the challenge record through %s, has the authority check it, and saves no certificate.", name)
		_, err := certbotJob(ctx, out, args, "")
		if err == nil {
			out.Status("The %s credentials work for %s.", name, req.Domain)
		}
		return err
	})
}

type certbotInstallRequest struct {
	// Plugin is the certbot plugin to install, or empty for certbot itself.
	Plugin string `json:"plugin"`
}

// handleCertbotInstall installs certbot, or one of its plugins, with the
// host's package manager, then asks certbot whether it now has it: a package
// can install beside a certbot that never loads it, and the job says so
// rather than succeeding.
func (s *Server) handleCertbotInstall(w http.ResponseWriter, r *http.Request) error {
	var req certbotInstallRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := s.refuseWhileHubReboots(r.Context()); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 90*time.Second)
	defer cancel()
	manager := s.modules.updates.Manager()
	pkg, err := proxysvc.CertbotPackage(ctx, manager, req.Plugin)
	if err != nil {
		return httpx.Refused(err)
	}
	name, args, env, err := s.modules.updates.InstallCommand([]string{pkg})
	if err != nil {
		if e := notSupported(err); e != nil {
			return e
		}
		return httpx.Refused(err)
	}
	what := "certbot"
	if req.Plugin != "" {
		what = "certbot's " + req.Plugin + " plugin"
	}
	httpx.SetAudit(r, "certificates.certbot.install", pkg, map[string]any{"manager": name, "plugin": req.Plugin})
	return s.startCertbotJob(w, r, jobs.Spec{
		Capability: auth.CapSystemAdmin,
		Kind:       "certbot.install", Title: "Installing " + what, Target: pkg, Timeout: time.Hour,
	}, func(ctx context.Context, out jobs.Emitter) error {
		defer s.modules.updates.Invalidate()
		if err := s.runPackageCommand(ctx, out, env, name, args); err != nil {
			return err
		}
		ready, err := proxysvc.CertbotInstalled(ctx, req.Plugin)
		if err != nil {
			return err
		}
		out.Status("%s", ready)
		return nil
	})
}

func (s *Server) handleDNSCredentialsRemove(w http.ResponseWriter, r *http.Request) error {
	provider := chi.URLParam(r, "provider")
	if err := proxysvc.RemoveDNSCredentials(provider); err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "certificates.dns.credentials.remove", provider, nil)
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleCertEvidence(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	released, err := s.modules.deployRuns.ReleasedHostnames(ctx)
	if err != nil {
		return httpx.Internal(err)
	}
	orphans, err := s.modules.proxy.OrphanedCertificateEvidence(ctx, released)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, orphans)
	return nil
}

// handleCertEvidencePrune removes the release copies the operator confirmed,
// each checked again against the routes and releases as they are now.
func (s *Server) handleCertEvidencePrune(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		Names []string `json:"names"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if len(req.Names) == 0 {
		return httpx.BadRequest("names is required")
	}
	ctx, cancel := timeoutCtx(r, 60*time.Second)
	defer cancel()
	released, err := s.modules.deployRuns.ReleasedHostnames(ctx)
	if err != nil {
		return httpx.Internal(err)
	}
	result, err := s.modules.proxy.PruneCertificateEvidence(ctx, released, req.Names)
	httpx.SetAudit(r, "certificates.evidence.prune", strings.Join(result.Removed, ","), map[string]any{
		"removed": result.Removed, "kept": result.Kept,
	})
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, result)
	return nil
}

// handleCertImport takes a certificate somebody bought or was given.
//
// The key is checked against the certificate before either is written: a
// mismatched pair is accepted by every text editor and refused by nginx at
// reload, and finding that out on a live server is the expensive way.
func (s *Server) handleCertImport(w http.ResponseWriter, r *http.Request) error {
	var req proxysvc.ImportInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	res, err := s.modules.proxy.Import(ctx, req)
	var exists *proxysvc.ExistingImportError
	if errors.As(err, &exists) {
		return httpx.Err(http.StatusConflict, "certificate_exists", err.Error())
	}
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "certificates.import", res.Name,
		map[string]any{"domains": res.Cert.Domains, "expires": res.Cert.NotAfter, "replaced": res.Replaced,
			"pfx": len(req.PFX) > 0, "fetchedIssuer": req.FetchIssuer})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

// handleCertImportInspect answers what an import would do — the names, the
// chain, the expiry, and the import it would replace — without writing.
func (s *Server) handleCertImportInspect(w http.ResponseWriter, r *http.Request) error {
	var req proxysvc.ImportInput
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	res, err := s.modules.proxy.InspectImport(ctx, req)
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

// handleCertJobDiagnosis reads a failed certbot job's output into the
// problems it reported, each at the stage of validation it failed and that
// stage's owner. A job that is not certbot's, or did not fail, has none.
func (s *Server) handleCertJobDiagnosis(w http.ResponseWriter, r *http.Request) error {
	job, lines, ok := s.modules.jobs.Get(chi.URLParam(r, "id"))
	if !ok || !strings.HasPrefix(job.Kind, "certbot.") {
		return httpx.Err(http.StatusNotFound, "not_found", "No certbot job by that id is held; the dashboard keeps the last fifty jobs.")
	}
	out := struct {
		Job      string                       `json:"job"`
		Status   jobs.Status                  `json:"status"`
		Problems []proxysvc.IssuanceDiagnosis `json:"problems"`
	}{Job: job.ID, Status: job.Status, Problems: []proxysvc.IssuanceDiagnosis{}}
	if job.Status == jobs.StatusFailed {
		texts := make([]string, 0, len(lines))
		for _, line := range lines {
			if line.Stream != "status" {
				texts = append(texts, line.Text)
			}
		}
		if problems := proxysvc.DiagnoseIssuanceHere(texts); problems != nil {
			out.Problems = problems
		}
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}
