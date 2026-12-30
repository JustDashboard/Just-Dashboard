package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/go-chi/chi/v5"
)

// VMSetup describes a local installation, independently of whether an
// installed provider can enumerate guests. Command is the manual equivalent.
// The client echoes Plan, never the command or even a package name.
type VMSetup struct {
	Provider     string              `json:"provider"`
	Method       string              `json:"method"`
	CanInstall   bool                `json:"canInstall"`
	Reason       string              `json:"reason"`
	ToolDetected bool                `json:"toolDetected"`
	KVM          bool                `json:"kvm"`
	Packages     []string            `json:"packages"`
	Additions    []VMInstallAddition `json:"additions,omitempty"`
	Requirements []string            `json:"requirements"`
	NextSteps    []string            `json:"nextSteps"`
	DocsURL      string              `json:"docsURL"`
	Command      string              `json:"command,omitempty"`
	Plan         string              `json:"plan,omitempty"`
}

type vmInstallPlan struct {
	VMSetup
	title, tool string
	argv, env   []string
}

type vmInstallPackages interface {
	InstallCommand([]string) (string, []string, []string, error)
	DpkgInterrupted() bool
}

// Keep the host probes and the single writer replaceable independently.
// A setup read never has to invoke a hypervisor or start an installer.
type vmInstaller struct {
	s        *Server
	packages vmInstallPackages
	probes   chan struct{}
	inspect  func(tool string) (vmInstallHost, error)
	probe    func(context.Context, string, ...string) (string, error)
	run      func(context.Context, jobs.Emitter, vmInstallPlan) error
}

func (s *Server) mountVMInstallRoutes(r chi.Router) {
	i := vmInstaller{
		s: s, packages: s.modules.updates, probes: make(chan struct{}, 1),
		inspect: inspectVMInstallHost, probe: vmInstallProbe, run: runVMInstall,
	}
	i.mount(r)
}

func (i vmInstaller) mount(r chi.Router) {
	r.Method(http.MethodGet, "/{provider}/setup", i.s.handle(i.setup))
	r.With(httpx.RequireSession, httpx.RequireCapability(auth.CapSystemAdmin)).
		Method(http.MethodPost, "/{provider}/install", i.s.handle(i.install))
}

func (i vmInstaller) setup(w http.ResponseWriter, r *http.Request) error {
	w.Header().Set("Cache-Control", "no-store")
	p, err := i.plan(r.Context(), chi.URLParam(r, "provider"))
	if err != nil {
		var refusal *httpx.APIError
		if !errors.As(err, &refusal) || refusal.Code != "hub_reboot_pending" {
			return err
		}
		p.Reason = refusal.Message
	}
	// The assistant can explain the package changes. Only the person
	// reviewing them should receive the value the install route accepts.
	if httpx.MustPrincipal(r).Assistant {
		p.Plan = ""
	}
	httpx.JSON(w, http.StatusOK, p.VMSetup)
	return nil
}

func (i vmInstaller) reviewed(ctx context.Context, provider, plan string) (vmInstallPlan, error) {
	p, err := i.plan(ctx, provider)
	if err != nil {
		return p, err
	}
	if !p.CanInstall {
		return p, httpx.Err(http.StatusConflict, "vm_install_unavailable", p.Reason)
	}
	if p.Plan == "" || p.Plan != plan {
		return p, httpx.Err(http.StatusConflict, "vm_setup_changed", "The installation plan changed. Review the current setup before installing.")
	}
	return p, nil
}

type vmInstallRequest struct{ plan string }

// A confirmation must have exactly one meaning. The default struct
// decoder accepts repeated keys and matches field names without case.
func (body *vmInstallRequest) UnmarshalJSON(data []byte) error {
	dec := json.NewDecoder(bytes.NewReader(data))
	open, err := dec.Token()
	if err == nil && open == json.Delim('{') {
		key, err := dec.Token()
		if err == nil && key == "plan" && dec.Decode(&body.plan) == nil && body.plan != "" && !dec.More() {
			return nil
		}
	}
	return httpx.BadRequest("Send only the plan from this provider’s setup page.")
}

func (i vmInstaller) install(w http.ResponseWriter, r *http.Request) error {
	provider := chi.URLParam(r, "provider")
	httpx.SetAudit(r, "vm.install", provider, nil)
	if _, ok := vmInstallRecipe(provider); !ok {
		return httpx.ErrNotFound
	}
	var body vmInstallRequest
	if err := httpx.DecodeJSON(r, &body); err != nil {
		return err
	}
	if r.URL.RawQuery != "" {
		return httpx.BadRequest("Send only the plan from this provider’s setup page.")
	}
	p, err := i.reviewed(r.Context(), provider, body.plan)
	if err != nil {
		return err
	}

	// The hub checks this exact job kind before a reboot. The jobs manager
	// checks and reserves the package transaction under the same lock.
	who := httpx.AuditEntry(r)
	who.Target = provider
	spec := jobs.Spec{
		Kind: "packages.install", Title: "Installing " + p.title, Target: provider,
		StartedBy: who.Username, Capability: auth.CapSystemAdmin, Timeout: time.Hour,
		DetachedRecorder: "vm.install", Record: i.s.vmInstallRecorder(&who),
	}
	job, started := i.s.modules.jobs.StartExclusive("packages.", spec, func(ctx context.Context, out jobs.Emitter) error {
		// Recheck inside the reservation too. A reboot or another completed
		// transaction may have raced the synchronous review.
		fresh, err := i.reviewed(ctx, provider, p.Plan)
		if err != nil {
			return errors.New("The installation is no longer available as reviewed. Reopen setup and check this server.")
		}
		finish := i.s.modules.updates.BeginMutation()
		defer finish()
		if err := i.run(ctx, out, fresh); err != nil {
			return err
		}
		out.Status("Installation finished. Check the provider and complete any remaining setup on this server.")
		return nil
	})
	if !started {
		return httpx.Err(http.StatusConflict, "vm_busy", "A package job is running. Wait for it to finish, then review the setup again.")
	}
	httpx.SetAudit(r, "vm.install", provider, map[string]any{"jobId": job.ID, "method": p.Method, "packages": p.Packages})
	httpx.JSON(w, http.StatusAccepted, job)
	return nil
}

func vmInstallOutcome(who audit.Entry, job jobs.Job) audit.Entry {
	who.Action = "vm.install.result"
	who.Success, who.Status = job.Status == jobs.StatusSucceeded, http.StatusOK
	if !who.Success {
		who.Status = http.StatusConflict
	}
	who.Detail = audit.Detail(map[string]string{"jobId": job.ID, "status": string(job.Status)})
	return who
}

func (s *Server) adoptVMInstallRecorder(marker string, job jobs.Job) jobs.Recorder {
	if marker != "vm.install" || job.Kind != "packages.install" || job.Capability != auth.CapSystemAdmin {
		return nil
	}
	return s.vmInstallRecorder(nil)
}

// A quick job can finish before the middleware records HTTP 202. Use the
// authenticated request while it is available. In both paths the recorder
// must return a failed write so the job keeps its recovery files.
func (s *Server) vmInstallRecorder(request *audit.Entry) jobs.Recorder {
	return func(job jobs.Job, _ []jobs.Line) error {
		if job.Status == jobs.StatusRunning {
			return nil
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		tx, err := s.Store.DB.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		var who audit.Entry
		if request != nil {
			who = *request
		} else {
			who, err = acceptedVMInstall(ctx, tx, job)
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			if err != nil {
				return err
			}
		}
		mirror, err := s.Audit.RecordTx(ctx, tx, vmInstallOutcome(who, job))
		if err != nil {
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
		mirror()
		return nil
	}
}

// Only a successful acceptance in the audit log establishes who started the
// installer. The detached files can be changed or replayed. Take no identity,
// command output or error text from them and record an outcome at most once.
func acceptedVMInstall(ctx context.Context, tx *sql.Tx, job jobs.Job) (audit.Entry, error) {
	var who audit.Entry
	err := tx.QueryRowContext(ctx, `
		WITH events AS (
			SELECT * FROM audit_log WHERE action IN ('vm.install','vm.install.result')
			  AND target = ? AND CASE WHEN json_valid(detail) THEN json_extract(detail, '$.jobId') END = ?
		)
		SELECT user_id, username, role, ip, actor, target, method, path, key_id, key_name, session_id, hub_user
		  FROM events WHERE action = 'vm.install' AND method = 'POST' AND status = 202 AND success = 1
		   AND (SELECT COUNT(*) FROM events) = 1`,
		job.Target, job.ID).Scan(&who.UserID, &who.Username, &who.Role, &who.IP, &who.Actor, &who.Target, &who.Method,
		&who.Path, &who.KeyID, &who.KeyName, &who.SessionID, &who.HubUser)
	return who, err
}

func runVMInstall(ctx context.Context, out jobs.Emitter, p vmInstallPlan) error {
	// Unlike a general package operation this cannot silently repair an
	// unrelated interrupted dpkg transaction. Run only the reviewed argv,
	// detached from the dashboard and with a clean environment even on the
	// fallback path where the job runs as a child of the backend.
	if err := ctx.Err(); err != nil {
		return err
	}
	args := append([]string{"-i"}, p.env...)
	args = append(args, p.argv...)
	// The console and its restart record need the short manual equivalent,
	// never the Python program or the private transaction digest.
	if p.Method == "apt" {
		out.Status("The command below is the manual equivalent. The dashboard checks the approved additions under APT’s lock.")
	}
	code, err := out.RunDetached(ctx, nil, strings.Fields(p.Command), "/usr/bin/env", args...)
	if err != nil {
		return err
	}
	if code != 0 {
		return &jobs.ExitError{Code: code, Err: fmt.Errorf("%s exited %d. Check the installation log.", p.Method, code)}
	}
	return nil
}
