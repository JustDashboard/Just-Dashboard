package api

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/contentguard"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/metrics"
	"github.com/Wayy01/Just-Dashboard/backend/internal/procs"
	"github.com/Wayy01/Just-Dashboard/backend/internal/sysinfo"
	"github.com/go-chi/chi/v5"
)

func (s *Server) mountProcessRoutes(r chi.Router) {
	r.Route("/pm2", func(r chi.Router) {
		r.Method(http.MethodGet, "/", s.handle(s.handlePM2List))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapServiceControl))
			r.Method(http.MethodPost, "/save", s.handle(s.handlePM2Save))
			r.Method(http.MethodPost, "/{name}/start", s.handle(s.pm2Action(procs.PM2Start)))
			r.Method(http.MethodPost, "/{name}/reload", s.handle(s.pm2Action(procs.PM2Reload)))
			r.Method(http.MethodPost, "/{name}/reset", s.handle(s.pm2Action(procs.PM2Reset)))
			r.Method(http.MethodPost, "/{name}/scale", s.handle(s.handlePM2Scale))
			// Every process of one account's daemon. The literal `daemons`
			// segment wins over `{name}` in chi, and PM2 itself reserves
			// `all`, so neither can be an application's name.
			r.Method(http.MethodPost, "/daemons/{user}/start", s.handle(s.pm2AllAction(procs.PM2Start)))
			r.Method(http.MethodPost, "/daemons/{user}/reload", s.handle(s.pm2AllAction(procs.PM2Reload)))
		})
		r.Group(func(r chi.Router) {
			// Starting a program that is not yet under PM2 runs whatever file
			// the operator names, as the chosen host account. That is code
			// execution rather than service control, and is gated like the
			// other things that are: the terminal, host accounts, cron.
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			r.Method(http.MethodPost, "/start", s.handle(s.handlePM2Start))
		})
		s.destructive(r, func(r chi.Router) {
			r.Method(http.MethodPost, "/{name}/stop", s.handle(s.pm2Action(procs.PM2Stop)))
			r.Method(http.MethodPost, "/{name}/restart", s.handle(s.pm2Action(procs.PM2Restart)))
			// Flushing empties the log files; that is the only thing on this
			// page that loses data outright.
			r.Method(http.MethodPost, "/{name}/flush", s.handle(s.pm2Action(procs.PM2Flush)))
			r.Method(http.MethodDelete, "/{name}", s.handle(s.pm2Action(procs.PM2Delete)))
			r.Method(http.MethodPost, "/daemons/{user}/stop", s.handle(s.pm2AllAction(procs.PM2Stop)))
			r.Method(http.MethodPost, "/daemons/{user}/restart", s.handle(s.pm2AllAction(procs.PM2Restart)))
		})
	})

	r.Route("/systemd", func(r chi.Router) {
		r.Method(http.MethodGet, "/", s.handle(s.handleUnitList))
		r.Method(http.MethodGet, "/timers", s.handle(s.handleTimerList))
		r.Method(http.MethodGet, "/{name}", s.handle(s.handleUnitShow))
		r.Method(http.MethodGet, "/{name}/files", s.handle(s.handleUnitFiles))
		r.Method(http.MethodGet, "/{name}/security", s.handle(s.handleUnitSecurity))
		r.Method(http.MethodGet, "/{name}/related", s.handle(s.handleUnitRelated))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapServiceControl))
			r.Method(http.MethodPost, "/{name}/start", s.handle(s.unitAction(procs.UnitStart)))
			r.Method(http.MethodPost, "/{name}/reload", s.handle(s.unitAction(procs.UnitReload)))
			r.Method(http.MethodPost, "/{name}/reset-failed", s.handle(s.unitAction(procs.UnitResetFailed)))
			r.Method(http.MethodPost, "/{name}/thaw", s.handle(s.unitAction(procs.UnitThaw)))
		})
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			r.Method(http.MethodPost, "/daemon-reload", s.handle(s.handleDaemonReload))
			r.Method(http.MethodPost, "/{name}/enable", s.handle(s.unitAction(procs.UnitEnable)))
			r.Method(http.MethodPost, "/{name}/disable", s.handle(s.unitAction(procs.UnitDisable)))
			r.Method(http.MethodPost, "/{name}/unmask", s.handle(s.unitAction(procs.UnitUnmask)))
			// Limits change what the running unit may use, and persistent
			// ones write a drop-in: host configuration, not service control.
			r.Method(http.MethodPut, "/{name}/limits", s.handle(s.handleUnitLimits))
			s.destructive(r, func(r chi.Router) {
				// Masking changes the unit files, so it is system.admin as
				// enable is; and nothing starts the unit again until it is
				// unmasked, so it is destructive as stop is.
				r.Method(http.MethodPost, "/{name}/mask", s.handle(s.unitAction(procs.UnitMask)))
			})
		})
		s.destructive(r, func(r chi.Router) {
			r.Method(http.MethodPost, "/{name}/stop", s.handle(s.unitAction(procs.UnitStop)))
			r.Method(http.MethodPost, "/{name}/restart", s.handle(s.unitAction(procs.UnitRestart)))
			// A signal can end the unit's processes; a frozen unit serves
			// nothing until it is thawed.
			r.Method(http.MethodPost, "/{name}/kill", s.handle(s.handleUnitKill))
			r.Method(http.MethodPost, "/{name}/freeze", s.handle(s.unitAction(procs.UnitFreeze)))
		})
	})

	r.Route("/processes", func(r chi.Router) {
		r.Method(http.MethodGet, "/", s.handle(s.handleProcessList))
		r.Method(http.MethodGet, "/inventory", s.handle(s.handleProcessInventory))
		r.Method(http.MethodGet, "/{pid}", s.handle(s.handleProcessDetail))
		r.Method(http.MethodGet, "/{pid}/tree", s.handle(s.handleProcessTree))
		r.Method(http.MethodGet, "/{pid}/inspect", s.handle(s.handleProcessInspect))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			r.Method(http.MethodPut, "/{pid}/priority", s.handle(s.handleProcessPriority))
			r.Method(http.MethodPut, "/{pid}/oom", s.handle(s.handleProcessOOM))
		})
		s.destructive(r, func(r chi.Router) {
			r.Method(http.MethodPost, "/{pid}/signal", s.handle(s.handleProcessSignal))
		})
	})

	r.Route("/cron", func(r chi.Router) {
		r.Method(http.MethodGet, "/users", s.handle(s.handleCronUsers))
		r.Method(http.MethodGet, "/system", s.handle(s.handleCronSystem))
		r.Method(http.MethodGet, "/user/{user}", s.handle(s.handleCronUserGet))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			s.destructive(r, func(r chi.Router) {
				// A crontab is replaced wholesale, so a write loses whatever
				// was there before.
				r.Method(http.MethodPut, "/user/{user}", s.handle(s.handleCronUserPut))
			})
		})
	})
}

func (s *Server) handlePM2Save(w http.ResponseWriter, r *http.Request) error {
	res, err := s.modules.pm2.Save(r.Context())
	if err != nil {
		return mapProcsError(err)
	}
	httpx.SetAudit(r, "pm2.save", "startup list", map[string]any{"exitCode": res.ExitCode})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

func mapProcsError(err error) error {
	switch {
	case errors.Is(err, procs.ErrNotInstalled):
		return httpx.Err(http.StatusServiceUnavailable, "not_installed", err.Error())
	case errors.Is(err, procs.ErrNoSystemd):
		// Not a command that failed: nothing was run. systemctl is here and
		// has no manager to ask, which is a property of the host.
		return httpx.Err(http.StatusServiceUnavailable, "systemd_not_running", err.Error()).
			Because("systemctl is installed, but "+procs.SystemdRunDir+" is not there: the host was not booted with systemd, or the dashboard's container runs without the host's /run/systemd mounted.", "")
	case errors.Is(err, procs.ErrInvalidName):
		return httpx.Err(http.StatusBadRequest, "invalid_name", err.Error())
	case errors.Is(err, procs.ErrInvalidValue):
		return httpx.Err(http.StatusBadRequest, "invalid_value", err.Error())
	case systemdNotRunning(err):
		return httpx.Absent("systemd", "systemd is not running on this server.", err)
	default:
		return httpx.Wrap(http.StatusBadGateway, "command_failed", err)
	}
}

// systemdNotRunning reads systemctl's own refusal on a machine whose init is
// something else (a container, WSL 1, a chroot): the program is there and the
// thing it talks to is not. That is this server lacking systemd, the same
// answer as systemctl missing, and not a command that failed.
func systemdNotRunning(err error) bool {
	return strings.Contains(err.Error(), "System has not been booted with systemd")
}

func (s *Server) handlePM2List(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.pm2.Available() {
		httpx.JSON(w, http.StatusOK, map[string]any{"available": false, "processes": []any{}})
		return nil
	}
	list, err := s.modules.pm2.List(r.Context())
	if err != nil {
		return mapProcsError(err)
	}
	for index := range list {
		if err := s.checkPM2LogPaths(list[index].OutLogPath, list[index].ErrLogPath); err != nil {
			list[index].LogsUnavailableReason = "Ask an administrator to include this process's log directory in JD_LOG_ROOTS."
		} else {
			list[index].LogsAvailable = true
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"available": true, "processes": list, "daemons": s.modules.pm2.Daemons(),
	})
	return nil
}

func (s *Server) pm2AllAction(action procs.PM2Action) httpx.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		account := chi.URLParam(r, "user")
		res, err := s.modules.pm2.ControlAll(r.Context(), account, action)
		if err != nil {
			return mapProcsError(err)
		}
		httpx.SetAudit(r, "pm2."+string(action)+".all", account, map[string]any{"exitCode": res.ExitCode})
		httpx.JSON(w, http.StatusOK, res)
		return nil
	}
}

type pm2ScaleRequest struct {
	Instances int `json:"instances"`
}

func (s *Server) handlePM2Scale(w http.ResponseWriter, r *http.Request) error {
	name := chi.URLParam(r, "name")
	daemon, id, err := pm2TargetQuery(r)
	if err != nil {
		return err
	}
	var req pm2ScaleRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	res, err := s.modules.pm2.Scale(r.Context(), name, daemon, id, req.Instances)
	if err != nil {
		return mapProcsError(err)
	}
	httpx.SetAudit(r, "pm2.scale", name, map[string]any{
		"exitCode": res.ExitCode, "daemonId": daemon, "id": id, "instances": req.Instances,
	})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

func (s *Server) handlePM2Start(w http.ResponseWriter, r *http.Request) error {
	var req procs.PM2StartRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Account == "" || req.Script == "" {
		return httpx.BadRequest("account and script are required")
	}
	res, err := s.modules.pm2.Start(r.Context(), req)
	if err != nil {
		return mapProcsError(err)
	}
	httpx.SetAudit(r, "pm2.start.new", req.Script, map[string]any{
		"exitCode": res.ExitCode, "account": req.Account, "name": req.Name, "cwd": req.Cwd,
		"instances": req.Instances, "watch": req.Watch,
	})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

func (s *Server) pm2Action(action procs.PM2Action) httpx.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		name := chi.URLParam(r, "name")
		// No typed phrase: starting, stopping and restarting a process is what
		// a process manager is for, and pm2 delete removes it from pm2's list
		// rather than from disk. The dialog names the process.
		daemon, id, err := pm2TargetQuery(r)
		if err != nil {
			return err
		}
		res, err := s.modules.pm2.ControlTarget(r.Context(), name, daemon, id, action)
		if err != nil {
			return mapProcsError(err)
		}
		httpx.SetAudit(r, "pm2."+string(action), name, map[string]any{"exitCode": res.ExitCode, "daemonId": daemon, "id": id})
		httpx.JSON(w, http.StatusOK, res)
		return nil
	}
}

func (s *Server) handleUnitList(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.systemd.Available() {
		httpx.JSON(w, http.StatusOK, map[string]any{"available": false, "units": []any{}})
		return nil
	}
	// The Overview counts active and failed services. It has no use for
	// systemctl show, CPU readings or the manager's detail.
	if r.URL.Query().Get("view") == "summary" {
		units, err := s.modules.systemd.List(r.Context())
		if err != nil {
			return mapProcsError(err)
		}
		type unitState struct {
			Name        string `json:"name"`
			ActiveState string `json:"activeState"`
		}
		summary := make([]unitState, 0, len(units))
		state := r.URL.Query().Get("state")
		for _, u := range units {
			if state == "" || state == u.ActiveState {
				summary = append(summary, unitState{Name: u.Name, ActiveState: u.ActiveState})
			}
		}
		httpx.JSON(w, http.StatusOK, map[string]any{"available": true, "units": summary})
		return nil
	}
	inventory, err := s.modules.systemd.Inventory(r.Context())
	if err != nil {
		return mapProcsError(err)
	}
	units := inventory.Units
	if state := r.URL.Query().Get("state"); state != "" {
		filtered := units[:0]
		for _, u := range units {
			if u.ActiveState == state {
				filtered = append(filtered, u)
			}
		}
		units = filtered
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"available":  true,
		"units":      units,
		"manager":    inventory.Manager,
		"ratesReady": inventory.RatesReady,
	})
	return nil
}

func (s *Server) handleTimerList(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.systemd.Available() {
		httpx.JSON(w, http.StatusOK, map[string]any{"available": false, "timers": []any{}})
		return nil
	}
	timers, err := s.modules.systemd.Timers(r.Context())
	if err != nil {
		return mapProcsError(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"available": true, "timers": timers})
	return nil
}

func (s *Server) handleDaemonReload(w http.ResponseWriter, r *http.Request) error {
	res, err := s.modules.systemd.DaemonReload(r.Context())
	if err != nil {
		return mapProcsError(err)
	}
	httpx.SetAudit(r, "systemd.daemon-reload", "systemd", map[string]any{"exitCode": res.ExitCode})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

// handleUnitShow is one unit's state and every property systemd reports.
// The Environment property carries credentials as a container's environment
// does, so credential-shaped values are masked for anybody without
// system.admin, by the same rule, in the property's own format; the rest are
// read by withholdUnitProperty.
func (s *Server) handleUnitShow(w http.ResponseWriter, r *http.Request) error {
	unit, props, err := s.modules.systemd.Detail(r.Context(), chi.URLParam(r, "name"))
	if err != nil {
		return mapProcsError(err)
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		for name, value := range props {
			props[name] = withholdUnitProperty(name, value)
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"unit": unit, "properties": props})
	return nil
}

// withholdUnitProperty is one property of a unit as a reader below
// system.admin is shown it:
//   - Environment by the environment's rule, in its own format;
//   - ExecStart and the other Exec* properties, the unit's command lines
//     (`{ path=… ; argv[]=… ; … }`), as a container's command is read;
//   - a mount's What= and Options= (a CIFS share's `password=`) and
//     LogExtraFields' KEY=value pairs, read as a command line;
//   - SetCredential and SetCredentialEncrypted, the credential itself, whole.
//
// Anything else is the unit's state, as it is.
func withholdUnitProperty(name, value string) string {
	switch {
	case value == "":
		return value
	case name == "Environment":
		return procs.MaskEnvironment(value, dockerx.IsSecretEnv, dockerx.RedactedEnvValue)
	case strings.HasPrefix(name, "SetCredential"):
		return dockerx.RedactedEnvValue
	case strings.HasPrefix(name, "Exec"), name == "What", name == "Options", name == "LogExtraFields":
		return dockerx.MaskCommandText(value)
	}
	return value
}

func (s *Server) unitAction(action procs.UnitAction) httpx.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		name := chi.URLParam(r, "name")
		// No typed phrase, for the reason pm2Action gives: restarting a unit is
		// the ordinary operation of a service manager and `systemctl start`
		// undoes it.
		res, err := s.modules.systemd.Control(r.Context(), name, action)
		if err != nil {
			return mapProcsError(err)
		}
		httpx.SetAudit(r, "systemd."+string(action), name, map[string]any{"exitCode": res.ExitCode})
		httpx.JSON(w, http.StatusOK, res)
		return nil
	}
}

func (s *Server) handleProcessList(w http.ResponseWriter, r *http.Request) error {
	list, err := s.processInventory(r)
	if err != nil {
		return err
	}
	// Keep the original array response for API clients. The dashboard uses the
	// inventory route because it also needs the full counts and filter facets.
	httpx.JSON(w, http.StatusOK, list.Processes)
	return nil
}

func (s *Server) handleProcessInventory(w http.ResponseWriter, r *http.Request) error {
	list, err := s.processInventory(r)
	if err != nil {
		return err
	}
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

func (s *Server) processInventory(r *http.Request) (procs.ProcessList, error) {
	limit, err := httpx.QueryInt(r, "limit", 200, 0, math.MaxInt)
	if err != nil {
		return procs.ProcessList{}, err
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	rows, err := s.modules.table.Snapshot(ctx)
	if err != nil {
		return procs.ProcessList{}, httpx.Internal(err)
	}
	s.labelProcesses(ctx, rows)
	// The two pages a person reads ask for the GPU's share; the recorder's
	// workloads carry no GPU figure, so its sampler is left without the read.
	procs.MarkGPUMemory(rows, sysinfo.ReadGPUs(ctx).MemoryByPID())
	// Before the search: ?q= matched against the withheld text would answer
	// whether a guess at a password is right.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		withholdCmdlines(rows)
	}
	q := r.URL.Query()
	if limit < 50 {
		limit = 50
	}
	if limit > 500 {
		limit = 500
	}
	list := procs.Select(rows, procs.ListOptions{
		Limit: limit, Order: procs.ParseOrder(q.Get("sort")), Query: q.Get("q"),
		User: q.Get("user"), State: q.Get("state"), Manager: q.Get("manager"), Group: q.Get("group"),
	})
	return list, nil
}

func (s *Server) handleProcessDetail(w http.ResponseWriter, r *http.Request) error {
	pid, err := strconv.ParseInt(chi.URLParam(r, "pid"), 10, 32)
	if err != nil {
		return httpx.BadRequest("invalid pid")
	}
	p, err := s.modules.table.Detail(r.Context(), int32(pid))
	if err != nil {
		return httpx.ErrNotFound
	}
	rows := []procs.Process{*p}
	s.labelProcesses(r.Context(), rows)
	procs.MarkGPUMemory(rows, sysinfo.ReadGPUs(r.Context()).MemoryByPID())
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		withholdCmdlines(rows)
	}
	httpx.JSON(w, http.StatusOK, rows[0])
	return nil
}

// withholdCmdlines reads each process's command line for credentials, as a
// container's command is read, for a principal below system.admin. A
// process's argv carries `--password` and `PGPASSWORD=` as a container's
// does; every account on the host can read /proc/<pid>/cmdline, but a
// dashboard account is not a host account, and its environment is withheld
// on the same page. Its name is read too: where the kernel's 15-character
// name is cut short, the name is the first argument's last path part, and a
// program that rewrote its arguments into one title (setproctitle) puts its
// whole command line there.
func withholdCmdlines(rows []procs.Process) {
	for i := range rows {
		rows[i].Cmdline = dockerx.MaskCommandText(rows[i].Cmdline)
		rows[i].Name = dockerx.MaskCommandText(rows[i].Name)
	}
}

func (s *Server) handleProcessTree(w http.ResponseWriter, r *http.Request) error {
	pid, err := strconv.ParseInt(chi.URLParam(r, "pid"), 10, 32)
	if err != nil {
		return httpx.BadRequest("invalid pid")
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	tree, err := s.modules.table.Tree(ctx, int32(pid))
	if err != nil {
		return httpx.ErrNotFound
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		for _, links := range [][]procs.ProcessLink{tree.Ancestors, tree.Children} {
			for i := range links {
				links[i].Cmdline = dockerx.MaskCommandText(links[i].Cmdline)
				links[i].Name = dockerx.MaskCommandText(links[i].Name)
			}
		}
	}
	httpx.JSON(w, http.StatusOK, tree)
	return nil
}

// handleProcessInspect reads everything else the kernel keeps about one
// process — identity, scheduling, memory, limits, signals, descriptors,
// threads and environment — for the process page's slower read. Its
// environment and its argv carry credentials as a container's do, so they
// are masked for anybody without system.admin, by the same rules.
func (s *Server) handleProcessInspect(w http.ResponseWriter, r *http.Request) error {
	pid, err := strconv.ParseInt(chi.URLParam(r, "pid"), 10, 32)
	if err != nil {
		return httpx.BadRequest("invalid pid")
	}
	ctx, cancel := timeoutCtx(r, 30*time.Second)
	defer cancel()
	inspect, err := s.modules.table.Inspect(ctx, int32(pid))
	if err != nil {
		return httpx.ErrNotFound
	}
	// The dashboard's own environment holds the key that decrypts every
	// stored secret, and no page needs to show it: it is masked for
	// administrators too.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) || inspect.PID == int32(os.Getpid()) {
		inspect.Environment = dockerx.RedactEnv(inspect.Environment)
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		inspect.Argv = dockerx.MaskCommandWords(inspect.Argv)
	}
	httpx.JSON(w, http.StatusOK, inspect)
	return nil
}

type oomRequest struct {
	Adj       *int   `json:"adj"`
	StartedAt string `json:"startedAt,omitempty"`
}

// handleProcessOOM sets the bias the out-of-memory killer applies to one
// process, guarded like a priority change against a PID reused since the
// page read it.
func (s *Server) handleProcessOOM(w http.ResponseWriter, r *http.Request) error {
	pid64, err := strconv.ParseInt(chi.URLParam(r, "pid"), 10, 32)
	if err != nil {
		return httpx.BadRequest("invalid pid")
	}
	var req oomRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Adj == nil {
		return httpx.BadRequest("adj is required")
	}
	p, err := s.modules.table.Detail(r.Context(), int32(pid64))
	if err != nil {
		return httpx.ErrNotFound
	}
	if err := requireSameProcess(p, req.StartedAt); err != nil {
		return err
	}
	if err := procs.Controllable(p); err != nil {
		return refusedControl(p, err)
	}
	previous, _ := procs.OOMScoreAdj(int32(pid64))
	if err := s.modules.table.SetOOMScoreAdj(r.Context(), int32(pid64), *req.Adj); err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "process.oom", p.Name,
		map[string]any{"pid": pid64, "previous": previous, "adj": *req.Adj})
	httpx.NoContent(w)
	return nil
}

type priorityRequest struct {
	Nice      *int   `json:"nice"`
	StartedAt string `json:"startedAt,omitempty"`
}

func (s *Server) handleProcessPriority(w http.ResponseWriter, r *http.Request) error {
	pid64, err := strconv.ParseInt(chi.URLParam(r, "pid"), 10, 32)
	if err != nil {
		return httpx.BadRequest("invalid pid")
	}
	var req priorityRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Nice == nil {
		return httpx.BadRequest("nice is required")
	}
	p, err := s.modules.table.Detail(r.Context(), int32(pid64))
	if err != nil {
		return httpx.ErrNotFound
	}
	if err := requireSameProcess(p, req.StartedAt); err != nil {
		return err
	}
	if p.State == "zombie" {
		return refusedControl(p, procs.ErrZombie)
	}
	if err := s.modules.table.SetNice(r.Context(), int32(pid64), *req.Nice); err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "process.priority", p.Name,
		map[string]any{"pid": pid64, "previous": p.Nice, "nice": *req.Nice})
	httpx.NoContent(w)
	return nil
}

type signalRequest struct {
	Signal    string `json:"signal"`
	StartedAt string `json:"startedAt,omitempty"`
	// Tree sends the signal to every process below this one as well, which is
	// how a worker pool that respawns its workers is ended in one press.
	Tree bool `json:"tree,omitempty"`
}

func (s *Server) handleProcessSignal(w http.ResponseWriter, r *http.Request) error {
	pid64, err := strconv.ParseInt(chi.URLParam(r, "pid"), 10, 32)
	if err != nil {
		return httpx.BadRequest("invalid pid")
	}
	pid := int32(pid64)
	var req signalRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Signal == "" {
		req.Signal = "SIGTERM"
	}
	detail, err := s.modules.table.Detail(r.Context(), pid)
	if err != nil {
		return httpx.ErrNotFound
	}
	if err := requireSameProcess(detail, req.StartedAt); err != nil {
		return err
	}
	if err := procs.Controllable(detail); err != nil {
		return refusedControl(detail, err)
	}
	// No typed phrase: signalling a process is the process table's whole
	// purpose, and a supervised one comes straight back. The dialog carries the
	// pid and the command line, which is what identifies the right row.
	if req.Tree {
		reached, err := s.modules.table.SignalTree(r.Context(), pid, req.Signal)
		if errors.Is(err, procs.ErrOwnTree) {
			return httpx.Err(http.StatusConflict, "own_tree",
				fmt.Sprintf("The dashboard itself runs under %s (%d), so it cannot end that process with its children. Signal the process on its own, or stop what supervises it.", detail.Name, pid))
		}
		if err != nil {
			return httpx.Refused(err)
		}
		httpx.SetAudit(r, "process.signal", detail.Name,
			map[string]any{"pid": pid, "signal": req.Signal, "cmdline": detail.Cmdline, "tree": true, "pids": reached})
		httpx.JSON(w, http.StatusOK, map[string]any{"signalled": reached})
		return nil
	}
	if err := s.modules.table.Signal(r.Context(), pid, req.Signal); err != nil {
		return httpx.Refused(err)
	}
	httpx.SetAudit(r, "process.signal", detail.Name,
		map[string]any{"pid": pid, "signal": req.Signal, "cmdline": detail.Cmdline})
	httpx.NoContent(w)
	return nil
}

// refusedControl says why a signal or a priority would not reach a process,
// as a conflict with the process's state rather than a malformed request. A
// zombie's answer names the parent, which is the process that can clear it.
func refusedControl(p *procs.Process, err error) error {
	if errors.Is(err, procs.ErrZombie) {
		return httpx.Err(http.StatusConflict, "process_zombie",
			fmt.Sprintf("%s (%d) has already exited; its parent, PID %d, has not collected its exit status. Restarting or ending the parent clears it.", p.Name, p.PID, p.PPID))
	}
	return httpx.Err(http.StatusConflict, "kernel_thread",
		fmt.Sprintf("%s (%d) is a kernel thread, and the kernel does not deliver signals to its own threads.", p.Name, p.PID))
}

// labelProcesses overlays on a snapshot what the cgroups do not say: which
// processes PM2 runs, and each container's name for the id its cgroup
// carries. Every reader that groups processes into workloads labels them
// here first — the table, a process's page and the workload recorder — so a
// workload is the same group whichever of them is asked.
func (s *Server) labelProcesses(ctx context.Context, rows []procs.Process) {
	// PM2 is not represented in cgroups, so its own PID inventory is the only
	// reliable way to tell a PM2 child from the same command started by hand.
	// A broken optional manager must not take the raw process table with it.
	if s.modules.pm2 != nil && s.modules.pm2.Available() {
		if managed, pmErr := s.modules.pm2.List(ctx); pmErr == nil {
			procs.MarkPM2(rows, managed)
		}
	}
	s.procContainers.label(ctx, s.modules.docker, rows)
}

// workloadSampler reads the workloads for the metrics recorder from a process
// table of the recorder's own: rates are differences between two reads, and
// sharing the handlers' table would let a page's poll shorten the interval
// the next recorded rate is measured over. Its network is measured over the
// recorder's minute rather than the pages' thirty seconds.
func (s *Server) workloadSampler() metrics.WorkloadSampler {
	table := procs.NewTable().MeasureNetworkOver(metrics.WorkloadInterval)
	return metrics.WorkloadSamplerFunc(func(ctx context.Context) ([]procs.ProcessGroup, error) {
		ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		rows, err := table.Snapshot(ctx)
		if err != nil {
			return nil, err
		}
		s.labelProcesses(ctx, rows)
		return procs.Workloads(rows), nil
	})
}

// containerNames is each running container's name by the twelve-character
// id a process's cgroup carries, read from Docker at most every few seconds:
// the table polls every two to thirty, and a process row said
// "Container · 3f9a1c0b7d2e" where the Docker pages say "postgres".
type containerNames struct {
	mu    sync.Mutex
	names map[string]string
	read  time.Time
}

const containerNamesFresh = 10 * time.Second

func (c *containerNames) label(ctx context.Context, docker *dockerx.Client, rows []procs.Process) {
	if docker == nil || !slices.ContainsFunc(rows, func(p procs.Process) bool { return p.Manager == "container" }) {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if time.Since(c.read) > containerNamesFresh {
		listCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
		list, err := docker.ListRunning(listCtx)
		cancel()
		// A Docker that does not answer keeps the names it last gave and is
		// not asked again until they would have gone stale, so a hung socket
		// costs one poll its two seconds rather than every poll.
		c.read = time.Now()
		if err == nil {
			c.names = make(map[string]string, len(list))
			for _, ct := range list {
				if len(ct.ID) >= 12 && ct.Name != "" {
					c.names[ct.ID[:12]] = strings.TrimPrefix(ct.Name, "/")
				}
			}
		}
	}
	for i := range rows {
		if rows[i].Manager == "container" {
			rows[i].ManagerLabel = c.names[rows[i].ManagerName]
		}
	}
}

// A PID can be reused between a table poll and a click. The create timestamp
// turns the pair into the process the operator actually saw; old API clients
// that do not send it keep working, while this UI fails closed on a mismatch.
func requireSameProcess(process *procs.Process, startedAt string) error {
	if startedAt == "" {
		return nil
	}
	started, err := time.Parse(time.RFC3339Nano, startedAt)
	if err != nil {
		return httpx.BadRequest("invalid process start time")
	}
	if process.CreateTime.IsZero() || !process.CreateTime.Equal(started) {
		return httpx.Err(http.StatusConflict, "process_replaced",
			"that PID now belongs to a different process; refresh the list and try again")
	}
	return nil
}

func (s *Server) handleCronUsers(w http.ResponseWriter, r *http.Request) error {
	users, err := s.modules.cron.ListCrontabUsers(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, users)
	return nil
}

func (s *Server) handleCronSystem(w http.ResponseWriter, r *http.Request) error {
	files, err := s.modules.cron.SystemCronFiles(r.Context())
	if err != nil {
		return httpx.Internal(err)
	}
	for i := range files {
		withholdCrontab(r, &files[i])
	}
	httpx.JSON(w, http.StatusOK, files)
	return nil
}

// withholdCrontab reads a crontab for a principal below system.admin as a
// container is read: a variable under a credential's name or holding a URL's
// password (`PGPASSWORD=`), and what a job's command line carries
// (`--password x`). Writing a crontab needs system.admin, so nothing
// withheld here is saved back.
func withholdCrontab(r *http.Request, ct *procs.Crontab) {
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		procs.MaskCrontab(ct, dockerx.IsSecretEnv, dockerx.MaskCommandText, dockerx.RedactedEnvValue)
	}
}

func (s *Server) handleCronUserGet(w http.ResponseWriter, r *http.Request) error {
	ct, err := s.modules.cron.UserCrontab(r.Context(), chi.URLParam(r, "user"))
	if err != nil {
		return mapProcsError(err)
	}
	withholdCrontab(r, ct)
	httpx.JSON(w, http.StatusOK, ct)
	return nil
}

type crontabRequest struct {
	Content          string  `json:"content"`
	ExpectedRevision *string `json:"expectedRevision,omitempty"`
}

func (s *Server) handleCronUserPut(w http.ResponseWriter, r *http.Request) error {
	user := chi.URLParam(r, "user")
	var req crontabRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := procs.ValidateCrontab(req.Content); err != nil {
		return httpx.Refused(err)
	}
	// What a reader below system.admin is shown in place of a value is never
	// one: a crontab saved from a withheld copy would run with it.
	// expectedRevision catches that only when it is sent.
	if dockerx.HoldsMask(req.Content) {
		return httpx.BadRequest("the crontab holds the mask shown in place of a hidden value, not the value")
	}
	// No typed phrase: this is the Save button of an editor whose contents are
	// on screen, and a Save that asks you to type the account name is a Save
	// nobody reads either.
	if err := s.modules.cron.SetUserCrontabGuarded(r.Context(), user, req.Content, req.ExpectedRevision); err != nil {
		if errors.Is(err, contentguard.ErrConflict) {
			return httpx.Err(http.StatusConflict, "content_conflict", err.Error())
		}
		return mapProcsError(err)
	}
	ct, err := s.modules.cron.UserCrontab(r.Context(), user)
	if err != nil {
		return mapProcsError(err)
	}
	httpx.SetAudit(r, "cron.update", user, map[string]any{"jobs": len(ct.Jobs)})
	httpx.JSON(w, http.StatusOK, ct)
	return nil
}

func pm2TargetQuery(r *http.Request) (string, int, error) {
	daemon, raw := r.URL.Query().Get("user"), r.URL.Query().Get("id")
	if daemon == "" && raw == "" {
		return "", -1, nil
	}
	id, err := strconv.Atoi(raw)
	if daemon == "" || err != nil || id < 0 {
		return "", -1, httpx.BadRequest("PM2 account and non-negative process id are required together")
	}
	return daemon, id, nil
}
