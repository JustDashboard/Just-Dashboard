package api

import (
	"context"
	"net"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/jobs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/vms"
	"github.com/go-chi/chi/v5"
)

type localVirtualMachines interface {
	virtualMachines
	OpenDisplay(context.Context, string, string, vms.Connection) (net.Conn, error)
	Close()
}

type virtualMachines interface {
	Inventory(context.Context, string) vms.Inventory
	Detail(context.Context, string, string) (vms.Machine, error)
	ValidateCreate(context.Context, string, vms.CreateRequest) error
	Create(context.Context, string, vms.CreateRequest) error
	Change(context.Context, string, string, vms.Change) error
	Connect(context.Context, string, string, vms.Connection, uint16, uint16) (vms.Console, error)
}

func (s *Server) mountVMRoutes(r chi.Router) {
	r.Route("/vms", func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapRead))
		s.mountVMInstallRoutes(r)
		s.mountCloudVMRoutes(r)
		r.Method(http.MethodGet, "/", s.handle(s.handleVirtualMachines))
		r.Method(http.MethodGet, "/{provider}/{id}", s.handle(s.handleVirtualMachine))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireSession)
			r.With(httpx.RequireCapability(auth.CapTerminal)).
				Method(http.MethodGet, "/{provider}/{id}/console", s.handle(s.handleVirtualMachineConsole))
			r.With(httpx.RequireCapability(auth.CapTerminal)).
				Method(http.MethodGet, "/libvirt/{id}/display", s.handle(s.handleVirtualMachineDisplay))
			r.With(httpx.RequireCapability(auth.CapSystemAdmin)).
				Method(http.MethodPost, "/{provider}", s.handle(s.handleVirtualMachineCreate))

			// A literal route owns each action and its capability. There is
			// no body field that can switch a start into a forced shutdown.
			for _, action := range []string{"start", "shutdown", "restart", "pause", "resume"} {
				r.With(httpx.RequireCapability(auth.CapServiceControl)).
					Method(http.MethodPost, "/{provider}/{id}/"+action, s.vmChange(action))
			}
			for _, action := range []string{"resize", "enable-autostart", "disable-autostart", "snapshot"} {
				r.With(httpx.RequireCapability(auth.CapSystemAdmin)).
					Method(http.MethodPost, "/{provider}/{id}/"+action, s.vmChange(action))
			}
			s.destructive(r, func(r chi.Router) {
				for _, action := range []string{"force-stop", "delete", "undefine", "restore", "delete-snapshot"} {
					r.Method(http.MethodPost, "/{provider}/{id}/"+action, s.vmChange(action))
				}
			})
		})
	})
}

func vmError(err error) error {
	code := vms.ErrorCode(err)
	status := http.StatusConflict
	switch code {
	case "vm_invalid":
		status = http.StatusBadRequest
	case "vm_not_found":
		status = http.StatusNotFound
	case "vm_unavailable":
		status = http.StatusServiceUnavailable
	case "vm_timeout":
		status = http.StatusGatewayTimeout
	case "vm_provider_error":
		status = http.StatusBadGateway
	}
	return httpx.Err(status, code, err.Error())
}

func (s *Server) handleVirtualMachines(w http.ResponseWriter, r *http.Request) error {
	var inv, cloud vms.Inventory
	var wg sync.WaitGroup
	local, err := httpx.QueryBool(r, "local")
	if err != nil {
		return err
	}
	scope := r.URL.Query().Get("provider")
	if owner := vmCloudOwner(httpx.MustPrincipal(r)); owner > 0 && !local {
		wg.Go(func() { cloud = s.modules.vmCloud.For(owner).Inventory(r.Context(), scope) })
	}
	inv = s.modules.vms.Inventory(r.Context(), scope)
	wg.Wait()
	if len(cloud.Providers) != 0 {
		draft := vmConnectionDraft(httpx.MustPrincipal(r))
		for i := range cloud.Providers {
			cloud.Providers[i].ConnectionDraft = draft
		}
	}
	inv.Providers = append(inv.Providers, cloud.Providers...)
	inv.Machines = append(inv.Machines, cloud.Machines...)
	principal := httpx.MustPrincipal(r)
	for i := range inv.Providers {
		if len(inv.Providers[i].InstallMedia) > 0 {
			inv.Providers[i].ConsoleDisabled = !s.Cfg.TerminalEnable || !principal.Can(auth.CapTerminal)
			if principal.Assistant {
				// These IDs bind the reviewed media selection. Keep the
				// descriptions without changing another reader's cached list.
				media := slices.Clone(inv.Providers[i].InstallMedia)
				for j := range media {
					media[j].ID = ""
				}
				inv.Providers[i].InstallMedia = media
			}
		}
	}
	for i := range inv.Machines {
		s.applyVMReadPolicy(principal, &inv.Machines[i])
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, inv)
	return nil
}

func (s *Server) handleVirtualMachine(w http.ResponseWriter, r *http.Request) error {
	provider := chi.URLParam(r, "provider")
	service, err := s.vmService(r, provider)
	if err != nil {
		return err
	}
	m, err := service.Detail(r.Context(), provider, chi.URLParam(r, "id"))
	if err != nil {
		return vmError(err)
	}
	s.applyVMReadPolicy(httpx.MustPrincipal(r), &m)
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, m)
	return nil
}

func (s *Server) applyVMReadPolicy(p *httpx.Principal, m *vms.Machine) {
	if p.Assistant {
		m.TargetToken = ""
	}
	if p.Kind != "session" || p.Assistant || p.HubSession || !p.Can(auth.CapTerminal) {
		m.KeySSH = nil
	}
	if !s.Cfg.TerminalEnable {
		m.Console, m.Display, m.SSH, m.KeySSH = "", "", nil, nil
		m.ConsoleDisabled = true
	}
}

func (s *Server) handleVirtualMachineCreate(w http.ResponseWriter, r *http.Request) error {
	provider := chi.URLParam(r, "provider")
	httpx.SetAudit(r, "vm.create", provider, nil)
	var req vms.CreateRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	service, err := s.vmService(r, provider)
	if err != nil {
		return err
	}
	if err := service.ValidateCreate(r.Context(), provider, req); err != nil {
		return vmError(err)
	}
	// Clones and image downloads may take minutes. The browser can leave
	// without cancelling a copy or starting a second one on reconnect.
	spec := jobs.Spec{
		Kind: "vms.create." + provider, Title: "Create virtual machine", Target: req.Name,
		StartedBy: httpx.MustPrincipal(r).Username(), Capability: auth.CapSystemAdmin, Timeout: 30 * time.Minute,
	}
	outcome := httpx.AuditEntry(r)
	target := provider + "/" + req.Name
	if s.modules.vmCloud.Supports(provider) {
		spec.OwnerID = vmCloudOwner(httpx.MustPrincipal(r))
		// A cloud job is private, while the server audit is shared.
		target = provider + "/create-" + auth.RandomToken(12)
	}
	// The jobs manager distinguishes a cancellation from a timeout and
	// recovers runner panics. Only its terminal result can describe both.
	failure := "vm_provider_error"
	spec.Record = func(job jobs.Job, _ []jobs.Line) error {
		if job.Status == jobs.StatusRunning {
			return nil
		}
		outcome.Action, outcome.Target = "vm.create.result", target
		outcome.Success, outcome.Status = job.Status == jobs.StatusSucceeded, http.StatusOK
		detail := map[string]string{"status": string(job.Status)}
		if job.OwnerID == 0 {
			detail["jobId"] = job.ID
		}
		if !outcome.Success {
			outcome.Status = http.StatusConflict
			detail["code"] = failure
			if job.Status == jobs.StatusCancelled {
				detail["code"] = "vm_cancelled"
			}
		}
		outcome.Detail = audit.Detail(detail)
		s.Audit.Record(context.Background(), outcome)
		return nil
	}
	job, started := s.modules.jobs.StartExclusive(spec.Kind, spec, func(ctx context.Context, out jobs.Emitter) error {
		out.Status("Creating %s with %s", req.Name, provider)
		err := service.Create(ctx, provider, req)
		if err != nil {
			failure = vms.ErrorCode(err)
		}
		return err
	})
	if !started {
		return httpx.Err(http.StatusConflict, "vm_busy", "This provider is already creating a machine. Follow its progress on the provider page.")
	}
	if spec.OwnerID == 0 {
		httpx.SetAudit(r, "vm.create", target, map[string]string{"jobId": job.ID})
	} else {
		httpx.SetAudit(r, "vm.create", target, nil)
	}
	httpx.JSON(w, http.StatusAccepted, job)
	return nil
}

func (s *Server) vmChange(action string) http.Handler {
	return s.handle(func(w http.ResponseWriter, r *http.Request) error {
		provider, id := chi.URLParam(r, "provider"), chi.URLParam(r, "id")
		target := provider + "/" + id
		httpx.SetAudit(r, "vm."+action, target, nil)
		var body *struct {
			TargetToken string `json:"targetToken,omitempty"`
			Snapshot    string `json:"snapshot,omitempty"`
			CPUs        int    `json:"cpus,omitempty"`
			MemoryMiB   int    `json:"memoryMiB,omitempty"`
		}
		if err := httpx.DecodeJSON(r, &body); err != nil {
			return err
		}
		if body == nil {
			return httpx.BadRequest("Expected a virtual machine action.")
		}
		change := vms.Change{Action: action, TargetToken: body.TargetToken, Snapshot: body.Snapshot, CPUs: body.CPUs, MemoryMiB: body.MemoryMiB}
		ctx, cancel := timeoutCtx(r, 5*time.Minute)
		defer cancel()
		service, err := s.vmService(r, provider)
		if err != nil {
			return err
		}
		if err := service.Change(ctx, provider, id, change); err != nil {
			return vmError(err)
		}
		body.TargetToken = ""
		if s.modules.vmCloud.Supports(provider) {
			body.Snapshot = ""
		}
		httpx.SetAudit(r, "vm."+action, target, body)
		httpx.JSON(w, http.StatusOK, map[string]bool{"ok": true})
		return nil
	})
}
