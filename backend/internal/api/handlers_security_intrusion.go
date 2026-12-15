package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/go-chi/chi/v5"
)

// CrowdSec and Suricata, the intrusion tools beside fail2ban on the Security
// section's Intrusion page. Mounted from mountSecurityRoutes.
//
// An absent tool is information, as fail2ban's is: both readings answer 200
// with installed false, and the page draws the placeholder.
func (s *Server) mountSecurityIntrusionRoutes(r chi.Router) {
	r.Route("/security/crowdsec", func(r chi.Router) {
		// The decisions are the addresses currently banned and why, which
		// fail2ban's status shows to every role that can read it.
		r.Method(http.MethodGet, "/", s.handle(s.handleCrowdSec))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			r.Method(http.MethodPost, "/decisions", s.handle(s.handleCrowdSecAdd))
			// Releasing a ban re-admits whatever earned it. Recoverable —
			// the engine bans it again on its next offence — but it is
			// the one action here that lowers a defence, so it is
			// marked like the other releases that do.
			s.destructive(r, func(r chi.Router) {
				r.Method(http.MethodDelete, "/decisions/{id}", s.handle(s.handleCrowdSecDelete))
			})
			// The fixes the view offers for what it finds, each a job: hub
			// items brought up to date, and a service's log read (its
			// collection installed, an acquisition file written, the
			// configuration tested before the reload).
			r.Method(http.MethodPost, "/hub/upgrade", s.handle(s.handleCrowdSecHubUpgrade))
			r.Method(http.MethodPost, "/logs/{service}", s.handle(s.handleCrowdSecReadLog))
		})
	})
	// Every engine's refused addresses folded by address. Each list is
	// readable on its own page by any role, so the merge is too.
	r.Method(http.MethodGet, "/security/blocks", s.handle(s.handleSecurityBlocks))
	// An alert names the internal hosts it was raised about and the ports they
	// were reached on, so Suricata is system.admin for the reason the failed
	// logins are.
	r.Route("/security/suricata", func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodGet, "/", s.handle(s.handleSuricata))
		// The setup after installing, each a job worth watching: fetching
		// rules, moving the capture onto another interface (tested with
		// `suricata -T`, put back if Suricata does not come back), and
		// starting the service. The inline queue rules are read, never set.
		r.Method(http.MethodPost, "/rules/update", s.handle(s.handleSuricataRulesUpdate))
		r.Method(http.MethodPost, "/interface", s.handle(s.handleSuricataInterface))
		r.Method(http.MethodPost, "/start", s.handle(s.handleSuricataStart))
		// A signature's rule, looked up in the loaded rule files.
		r.Method(http.MethodGet, "/rules/{sid}", s.handle(s.handleSuricataRule))
	})
}

// handleSecurityBlocks reads the three engines concurrently and merges them.
// An engine that could not be read is reported as such, never as empty.
func (s *Server) handleSecurityBlocks(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 40*time.Second)
	defer cancel()
	var (
		wg        sync.WaitGroup
		f2b       *netsec.Fail2banStatus
		fw        *netsec.FirewallStatus
		decisions []netsec.CrowdSecDecision
		csRead    bool
	)
	wg.Add(3)
	go func() {
		defer wg.Done()
		if st, err := s.modules.netsec.Fail2banStatus(ctx); err == nil {
			f2b = st
		}
	}()
	go func() {
		defer wg.Done()
		if st, err := s.modules.netsec.Status(ctx); err == nil {
			fw = st
		}
	}()
	go func() {
		defer wg.Done()
		list, installed, err := s.modules.netsec.CrowdSecDecisions(ctx)
		decisions, csRead = list, installed && err == nil
	}()
	wg.Wait()
	view := netsec.MergeBlocks(f2b, decisions, csRead, fw)
	if f2b != nil && f2b.Running && len(f2b.Jails) > 0 {
		names := make([]string, 0, len(f2b.Jails))
		for _, j := range f2b.Jails {
			if j.CurrentlyBan > 0 {
				names = append(names, j.Name)
			}
		}
		view.AddBanTimes(s.modules.netsec.Fail2banBanTimes(ctx, names))
	}
	httpx.JSON(w, http.StatusOK, view)
	return nil
}

func (s *Server) handleCrowdSec(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 40*time.Second)
	defer cancel()
	view, err := s.modules.netsec.CrowdSec(ctx)
	if err != nil {
		return httpx.Internal(err)
	}
	// A decision covering the reader's own address is worth saying first:
	// where a bouncer enforces it, the next request from there is dropped.
	view.Yours = netsec.DecisionsCovering(view.Decisions, s.networkClient(r))
	if !view.Installed && s.modules.docker != nil {
		if list, err := s.modules.docker.ListContainers(ctx, false); err == nil {
			for _, c := range list {
				if strings.Contains(c.Image, "crowdsecurity/crowdsec") {
					view.Container = c.Name
					break
				}
			}
		}
	}
	httpx.JSON(w, http.StatusOK, view)
	return nil
}

type crowdSecDecisionRequest struct {
	Value    string `json:"value"`
	Duration string `json:"duration"`
	Reason   string `json:"reason"`
	// AcknowledgeBoundary is the operator having seen what the decision does
	// to the dashboard's boundary.
	AcknowledgeBoundary bool `json:"acknowledgeBoundary,omitempty"`
}

func (s *Server) handleCrowdSecAdd(w http.ResponseWriter, r *http.Request) error {
	var req crowdSecDecisionRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := netsec.ValidateDecision(req.Value, req.Duration, req.Reason); err != nil {
		return httpx.Refused(err)
	}
	if err := s.boundaryGate(r, "crowdsec.decision.add", netsec.BoundaryProposal{Kind: "ban", Target: req.Value}, req.AcknowledgeBoundary); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	// The caller's own address goes down with the request for the reason it
	// does on the fail2ban ban: a decision is a drop at the bouncer, and
	// banning the address you are connected from ends this session.
	out, err := s.modules.netsec.AddDecision(ctx, req.Value, req.Duration, req.Reason, s.networkClient(r))
	if err != nil {
		switch {
		case errors.Is(err, netsec.ErrLockout):
			httpx.SetAudit(r, "crowdsec.decision.add", req.Value, map[string]any{"result": "refused_lockout"})
			return httpx.Err(http.StatusConflict, "would_lock_you_out", err.Error())
		case errors.Is(err, netsec.ErrCrowdSecMissing):
			return httpx.Err(http.StatusServiceUnavailable, "crowdsec_unavailable", err.Error())
		}
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "crowdsec.decision.add", req.Value, map[string]any{"duration": req.Duration, "reason": req.Reason})
	httpx.JSON(w, http.StatusOK, map[string]string{"output": out})
	return nil
}

func (s *Server) handleCrowdSecDelete(w http.ResponseWriter, r *http.Request) error {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		return httpx.BadRequest("invalid decision id")
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	// The audit names what was released, not only its number: the decision
	// is read before it is gone. The read has a deadline of its own, so a
	// slow list leaves the release its time; a decision it does not find is
	// audited by its number.
	lookup, done := context.WithTimeout(ctx, 10*time.Second)
	var list []netsec.CrowdSecDecision
	if installed, l, err := crowdsecReleaseLookup(s, lookup); installed && err == nil {
		list = l
	}
	done()
	target, detail := decisionAudit(id, list)
	// Set before the release, so a release that is refused or finds the
	// decision gone is audited under the same name as one that worked.
	httpx.SetAudit(r, "crowdsec.decision.delete", target, detail)
	out, err := s.modules.netsec.DeleteDecision(ctx, id)
	if err != nil {
		switch {
		case errors.Is(err, netsec.ErrCrowdSecMissing):
			return httpx.Err(http.StatusServiceUnavailable, "crowdsec_unavailable", err.Error())
		case errors.Is(err, netsec.ErrDecisionGone):
			detail["result"] = "gone"
			httpx.SetAudit(r, "crowdsec.decision.delete", target, detail)
			return httpx.Err(http.StatusConflict, "decision_gone", err.Error())
		}
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"output": out})
	return nil
}

// crowdsecReleaseLookup reads the decisions a release is audited from. A
// test stands in for it to see the deadline the handler gives it.
var crowdsecReleaseLookup = func(s *Server, ctx context.Context) (bool, []netsec.CrowdSecDecision, error) {
	return s.modules.netsec.CrowdSecBans(ctx, 10000)
}

// decisionAudit is the audit entry's target and detail for a release: the
// decision's value, scope, origin and scenario where the list read before the
// release holds it, and its number otherwise.
func decisionAudit(id int, list []netsec.CrowdSecDecision) (string, map[string]any) {
	detail := map[string]any{"id": id}
	for _, d := range list {
		if d.ID == int64(id) {
			detail["value"], detail["scope"], detail["origin"], detail["scenario"] = d.Value, d.Scope, d.Origin, d.Scenario
			return d.Value, detail
		}
	}
	return strconv.Itoa(id), detail
}

// eveLogPath is the log roots' check for eve.json, which is a log and so is
// read as every log is: only inside JD_LOG_ROOTS. Its links are resolved
// once, and that resolved path is the one judged and handed back, so the
// reader opens the path that was judged; it takes every level of it without
// following a link (netsec's tailFile). Judging the path and then resolving
// it again let a link swapped in between (the account that owns
// /var/log/suricata can) lead the read outside the roots.
func (s *Server) eveLogPath(path string) (string, error) {
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		// Not written yet: judged as named, and read as named once it is.
		resolved = path
	}
	if err := s.modules.logs.AllowResolved(path, resolved); err != nil {
		return "", err
	}
	return resolved, nil
}

func (s *Server) handleSuricata(w http.ResponseWriter, r *http.Request) error {
	ctx, cancel := timeoutCtx(r, 20*time.Second)
	defer cancel()
	view, err := s.modules.netsec.Suricata(ctx, s.eveLogPath)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, view)
	return nil
}

func (s *Server) handleSuricataRulesUpdate(w http.ResponseWriter, r *http.Request) error {
	httpx.SetAudit(r, "suricata.rules.update", "", nil)
	return s.startEngineJob(w, r, "suricata.", jobs.Spec{Capability: auth.CapSystemAdmin, Kind: "suricata.rules", Title: "Updating Suricata's rules", Timeout: 12 * time.Minute},
		func(ctx context.Context, out jobs.Emitter) error {
			return s.modules.netsec.UpdateSuricataRules(ctx, out)
		})
}

// startEngineJob starts one of an engine's jobs unless another of the same
// engine's is running. Each ends in a reload or a restart of the engine, and
// a rule update reloading into an interface move's restart, or two
// acquisition writes each testing the other's half-written configuration,
// leave the engine in neither state; a second press, a second tab or a
// second administrator is told what holds it instead.
func (s *Server) startEngineJob(w http.ResponseWriter, r *http.Request, engine string, spec jobs.Spec, run jobs.Runner) error {
	spec.StartedBy = httpx.MustPrincipal(r).Username()
	job, ok := s.modules.jobs.StartExclusive(engine, spec, run)
	if !ok {
		httpx.AuditFailed(r)
		return httpx.Err(http.StatusConflict, "engine_busy",
			fmt.Sprintf("%s is already running (started by %s). Wait for it to finish.", job.Title, job.StartedBy))
	}
	httpx.JSON(w, http.StatusAccepted, job)
	return nil
}

type suricataInterfaceRequest struct {
	Interface string `json:"interface"`
}

func (s *Server) handleSuricataInterface(w http.ResponseWriter, r *http.Request) error {
	var req suricataInterfaceRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	ctx, cancel := timeoutCtx(r, 20*time.Second)
	defer cancel()
	plan, err := s.modules.netsec.PlanSuricataInterface(ctx, req.Interface)
	if err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "suricata.interface", plan.Interface, map[string]any{"previous": plan.Previous, "file": plan.File})
	return s.startEngineJob(w, r, "suricata.", jobs.Spec{Capability: auth.CapSystemAdmin, Kind: "suricata.interface", Title: "Moving Suricata's capture to " + plan.Interface,
		Target: plan.Interface, Timeout: 6 * time.Minute},
		func(ctx context.Context, out jobs.Emitter) error {
			return s.modules.netsec.ApplySuricataInterface(ctx, plan, out)
		})
}

func (s *Server) handleSuricataStart(w http.ResponseWriter, r *http.Request) error {
	httpx.SetAudit(r, "suricata.start", "", nil)
	return s.startEngineJob(w, r, "suricata.", jobs.Spec{Capability: auth.CapSystemAdmin, Kind: "suricata.start", Title: "Starting Suricata", Timeout: 3 * time.Minute},
		func(ctx context.Context, out jobs.Emitter) error {
			return s.modules.netsec.StartSuricata(ctx, out)
		})
}

func (s *Server) handleCrowdSecHubUpgrade(w http.ResponseWriter, r *http.Request) error {
	httpx.SetAudit(r, "crowdsec.hub.upgrade", "", nil)
	return s.startEngineJob(w, r, "crowdsec.", jobs.Spec{Capability: auth.CapSystemAdmin, Kind: "crowdsec.hub", Title: "Upgrading CrowdSec's hub items", Timeout: 10 * time.Minute},
		func(ctx context.Context, out jobs.Emitter) error {
			return s.modules.netsec.UpgradeCrowdSecHub(ctx, out)
		})
}

// handleCrowdSecReadLog's job outlasts its steps (a collection install of up
// to five minutes, crowdsec -t and the reload two each), so a slow hub ends
// as the step's own failure rather than as the job cut off halfway.
func (s *Server) handleCrowdSecReadLog(w http.ResponseWriter, r *http.Request) error {
	service := chi.URLParam(r, "service")
	if !netsec.CrowdSecLogService(service) {
		return httpx.BadRequest("no log of that service is known to the page")
	}
	httpx.SetAudit(r, "crowdsec.log.read", service, nil)
	return s.startEngineJob(w, r, "crowdsec.", jobs.Spec{Capability: auth.CapSystemAdmin, Kind: "crowdsec.log", Title: "Having CrowdSec read the " + service + " log",
		Target: service, Timeout: 10 * time.Minute},
		func(ctx context.Context, out jobs.Emitter) error {
			return s.modules.netsec.ReadCrowdSecLog(ctx, service, out)
		})
}

func (s *Server) handleSuricataRule(w http.ResponseWriter, r *http.Request) error {
	sid, err := strconv.Atoi(chi.URLParam(r, "sid"))
	if err != nil || sid < 1 {
		return httpx.BadRequest("invalid signature id")
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	rule, err := s.modules.netsec.SuricataRule(ctx, sid)
	if err != nil {
		if errors.Is(err, netsec.ErrRuleNotFound) {
			return httpx.Err(http.StatusNotFound, "rule_not_found", err.Error())
		}
		return httpx.Refused(err)
	}
	httpx.JSON(w, http.StatusOK, rule)
	return nil
}
