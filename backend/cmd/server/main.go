// Command server runs the VPS management dashboard API.
//
// The process is root-equivalent by design: it drives the Docker socket,
// systemd, the firewall and a PTY. It therefore refuses to start in any
// configuration that would leave it reachable from an untrusted network —
// see internal/config for the allowlist rules.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/admin"
	"github.com/Wayy01/Just-Dashboard/backend/internal/agent"
	"github.com/Wayy01/Just-Dashboard/backend/internal/api"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/clihost"
	"github.com/Wayy01/Just-Dashboard/backend/internal/config"
	"github.com/Wayy01/Just-Dashboard/backend/internal/gitx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/healthprobe"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfcfg"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
	"github.com/Wayy01/Just-Dashboard/backend/internal/stackports"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/uninstall"
	"github.com/Wayy01/Just-Dashboard/backend/internal/version"
)

// init keeps the main thread on the main goroutine for the life of the process.
//
// hostexec.InHostMounts and the network namespace helpers move a locked thread
// into another namespace and let it end with its goroutine. The runtime cannot
// end the main thread, so a goroutine that happened to be scheduled there would
// leave it parked in that namespace for good. The process's identity is that
// thread: /proc/<pid>/ns is what docker exec, and so the health check, joins.
func init() { runtime.LockOSThread() }

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--network-sqm-check" {
		fmt.Println("sqm-v1")
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--network-sqm-restore" {
		if len(os.Args) != 3 {
			fmt.Fprintln(os.Stderr, "SQM restoration needs a directory")
			os.Exit(2)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		if err := netx.RestoreSQMBootStandalone(ctx, os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "--network-native-check" {
		fmt.Println(netx.NativeRecoveryCapability())
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--ssh-downgrade" {
		os.Exit(runSSHDowngrade(os.Args[2:], os.Stdout, os.Stderr))
	}
	if len(os.Args) == 2 && os.Args[1] == "--network-recovery-check" {
		return
	}
	if len(os.Args) > 1 && (os.Args[1] == "--network-recover" || os.Args[1] == "--network-recover-boot") {
		if len(os.Args) != 4 {
			fmt.Fprintln(os.Stderr, "network recovery needs a directory and change ID")
			os.Exit(2)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		recover := netx.RecoverNetworkStandalone
		if os.Args[1] == "--network-recover-boot" {
			recover = netx.RecoverNetworkBootStandalone
		}
		if err := recover(ctx, os.Args[2], os.Args[3]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--admin" {
		if agent, _ := strconv.ParseBool(config.Env("JD_AGENT_MODE")); agent && !keyMaintenance(os.Args[2:]) {
			fmt.Fprintln(os.Stderr, "local dashboard accounts are unavailable in agent mode")
			os.Exit(1)
		}
		dataDir := config.Env("JD_DATA_DIR")
		if dataDir == "" {
			dataDir = "/var/lib/just-dashboard"
		}
		// Rotation may scan a large store. Linking waits for a person to approve a
		// code on another device, so it gets the time it asks for, and an
		// interrupt ends the wait cleanly instead of leaving a request behind.
		timeout := 30 * time.Second
		if admin.LongRunning(os.Args[2:]) {
			timeout = 70 * time.Minute
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		ctx, cancel := context.WithTimeout(ctx, timeout)
		if err := admin.Run(ctx, dataDir, os.Args[2:], os.Stdin, os.Stdout, os.Stderr); err != nil {
			cancel()
			stop()
			var exit *admin.ExitError
			if errors.As(err, &exit) {
				if exit.Msg != "" {
					fmt.Fprintln(os.Stderr, exit.Msg)
				}
				os.Exit(exit.Code)
			}
			fmt.Fprintln(os.Stderr, "admin command failed:", err)
			os.Exit(1)
		}
		cancel()
		stop()
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "--git-editor" {
		if err := gitx.RunEditor(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	// The container's health check is cmd/healthcheck, a program of its own
	// that links none of this one. The flag runs the same probe and stays for
	// a container still described by an older image's HEALTHCHECK.
	healthcheck := flag.Bool("healthcheck", false, "probe the local server and exit non-zero if it is unhealthy")
	agentMode := flag.Bool("agent", false, "run as an agent managed by a hub: no human login, mutual TLS only")
	agentReset := flag.Bool("agent-reset", false, "forget the enrolled hub so this agent can be enrolled again, then exit")
	// The upgrade half of internal/selfupdate. This same binary is started in
	// a separate container to carry out an upgrade, because the containers it
	// replaces include the one that asked for it — see that package for why
	// the work cannot be a child process of the server.
	selfUpdate := flag.Bool("self-update", false,
		"carry out the dashboard upgrade recorded in -state-dir, then exit")
	// The settings half of the same idea: applying a port change or a restart
	// recreates the container that asked for it, so a sibling does the work
	// and this is the flag that makes this binary that sibling.
	selfRestart := flag.Bool("self-restart", false,
		"carry out the dashboard restart recorded in -state-dir, then exit")
	// The last of the three: removing the dashboard takes down the container
	// that was asked, so a sibling finishes the job, and this flag makes this
	// binary that sibling.
	selfUninstall := flag.Bool("self-uninstall", false,
		"carry out the dashboard uninstall recorded in -state-dir, then exit")
	stateDir := flag.String("state-dir", "",
		"directory holding the upgrade record and its transcript (the value of JD_DATA_DIR)")
	preparePorts := flag.String("prepare-ports", "", "select available dashboard ports in the checkout before starting Compose")
	startStack := flag.Bool("start-stack", false, "start and verify Compose after preparing ports")
	flag.Parse()
	if *preparePorts != "" {
		dir, err := filepath.Abs(*preparePorts)
		if err == nil {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
			defer cancel()
			if *startStack {
				err = stackports.Start(ctx, dir, "docker-compose.yml", os.Stdout, func() error {
					command := hostexec.CommandInDir(ctx, dir, "docker", "compose", "up", "-d", "--wait", "--wait-timeout", "90")
					command.Stdout, command.Stderr = os.Stdout, os.Stderr
					return command.Run()
				}, nil)
			} else {
				_, err = stackports.Reconcile(ctx, dir, "docker-compose.yml", os.Stdout)
			}
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "port selection failed:", err)
			os.Exit(1)
		}
		return
	}
	if *healthcheck {
		healthprobe.Main()
		return
	}
	if *selfUpdate {
		// Deliberately before config.Load and everything under it. The updater
		// is given no master key, no database and no environment from the
		// process that started it: everything it needs is in the record on
		// disk, which is also what the operator reads afterwards, so the job
		// described is exactly the job that ran.
		dir := *stateDir
		if dir == "" {
			dir = config.Env("JD_DATA_DIR")
		}
		if dir == "" {
			fmt.Fprintln(os.Stderr, "fatal: -self-update needs -state-dir (the dashboard's JD_DATA_DIR)")
			os.Exit(2)
		}
		if err := selfupdate.RunUpdater(dir); err != nil {
			fmt.Fprintln(os.Stderr, "update failed:", err)
			os.Exit(1)
		}
		return
	}
	if *selfRestart {
		// Before config.Load, for the reason -self-update is: this process is
		// given no master key, no database and nothing from the environment of
		// the process that started it. The record on disk is the whole job.
		dir := *stateDir
		if dir == "" {
			dir = config.Env("JD_DATA_DIR")
		}
		if dir == "" {
			fmt.Fprintln(os.Stderr, "fatal: -self-restart needs -state-dir (the dashboard's JD_DATA_DIR)")
			os.Exit(2)
		}
		if err := selfcfg.RunRestart(dir); err != nil {
			fmt.Fprintln(os.Stderr, "restart failed:", err)
			os.Exit(1)
		}
		return
	}
	if *selfUninstall {
		// Before config.Load, like the other two: the record on disk is the
		// whole job, and this process is handed no secret.
		dir := *stateDir
		if dir == "" {
			dir = config.Env("JD_DATA_DIR")
		}
		if dir == "" {
			fmt.Fprintln(os.Stderr, "fatal: -self-uninstall needs -state-dir (the dashboard's JD_DATA_DIR)")
			os.Exit(2)
		}
		if err := uninstall.RunUninstall(dir); err != nil {
			fmt.Fprintln(os.Stderr, "uninstall failed:", err)
			os.Exit(1)
		}
		return
	}
	if err := run(*agentMode, *agentReset); err != nil {
		fmt.Fprintln(os.Stderr, "fatal:", err)
		os.Exit(1)
	}
}

// Agents have an encrypted store but no local dashboard accounts. Argument
// validation and the root requirement still apply in admin.Run.
func keyMaintenance(args []string) bool {
	return len(args) > 0 && (args[0] == "rotate-master-key" || args[0] == "check-key-downgrade")
}

func run(agentFlag, agentReset bool) error {
	level := slog.LevelInfo
	if config.Env("JD_LOG_LEVEL") == "debug" {
		level = slog.LevelDebug
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(log)

	cfg, err := config.Load()
	if err != nil {
		return err
	}
	// The flag is the ergonomic form; the environment variable is what the
	// compose file sets. Either turns agent mode on.
	cfg.AgentMode = cfg.AgentMode || agentFlag
	st, err := store.Open(cfg.DataDir)
	if err != nil {
		return err
	}
	defer st.Close()

	sealer, err := auth.SealerForStore(context.Background(), st.DB, cfg.MasterKeyHex)
	if err != nil {
		return err
	}
	svc := auth.NewService(st, sealer, cfg.SessionTTL, cfg.IdleTTL, cfg.Require2FA)
	aud := audit.New(st, log)

	var identity *agent.Identity
	if cfg.AgentMode {
		identity, err = agent.Load(filepath.Join(cfg.DataDir, "agent"))
		if err != nil {
			return err
		}
		if agentReset {
			if err := identity.Reset(); err != nil {
				return err
			}
			log.Warn("agent enrolment cleared; start the agent again to mint a new token",
				"agent_id", identity.ID())
			return nil
		}
		if err := announceAgent(identity, log); err != nil {
			return err
		}
	} else {
		// An agent has no interactive account to bootstrap: the hub is the
		// only caller, and it authenticates with a certificate.
		if err := bootstrapAdmin(context.Background(), svc, st, log); err != nil {
			return err
		}
	}

	// From here on the dashboard spawns children — docker compose, deploy
	// hooks, dumps, git — and every one of them inherits os.Environ(). The
	// master key decrypts TOTP seeds, database DSNs, deploy env and backup
	// credentials, so a project's own compose file declaring
	// `environment: [LEAK=${JD_MASTER_KEY}]` was enough to carry it into a
	// container the pusher controls. It is already in memory; nothing below
	// reads it from the environment again.
	scrubSecretEnv()

	srv := api.New(cfg, log, st, svc, sealer, aud, identity)
	// For the ways out that are not a signal; a stop by signal has already
	// shut it down, within the budget, by the time this runs.
	defer srv.Shutdown()

	httpSrv, endRequests := newHTTPServer(cfg.Addr, srv.Routes())
	defer endRequests()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := srv.Start(ctx); err != nil {
		return fmt.Errorf("start background workers: %w", err)
	}
	// Waited for at shutdown: the store is closed when run returns, and a
	// purge still writing then is a write to a closed database.
	janitorDone := safego.Go(ctx, log, "session janitor", func(ctx context.Context) { janitor(ctx, svc, log) })
	if exe, err := os.Executable(); err == nil {
		refreshHostCLI(log, filepath.Join(filepath.Dir(exe), "jd"), hostexec.HostPath)
	}
	proxysvc.InstallAppDomainHook = installHostCLI

	if cfg.AgentMode {
		tlsCfg, err := agentTLS(identity)
		if err != nil {
			return err
		}
		httpSrv.TLSConfig = tlsCfg
	}

	errCh := make(chan error, 1)
	go func() {
		log.Info("just-dashboard listening",
			"version", version.Build(),
			"addr", cfg.Addr, "allowlist", len(cfg.AllowedCIDRs),
			"agent", cfg.AgentMode)
		var err error
		if cfg.AgentMode {
			// The certificate and key are already in the TLS config.
			err = httpSrv.ListenAndServeTLS("", "")
		} else {
			err = httpSrv.ListenAndServe()
		}
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		log.Info("shutting down")
		budget, cancel := context.WithTimeout(context.Background(), shutdownBudget)
		defer cancel()
		// Requests first, so nothing new reaches a module that is stopping;
		// bounded, so they cannot spend the time the modules need.
		drainHTTP(httpSrv, endRequests, requestGrace, httpDrain, log)
		srv.ShutdownContext(budget)
		if !waitFor(budget, janitorDone) {
			log.Warn("the session janitor was still running when shutdown ended")
		}
		log.Info("stopped")
		return nil
	}
}

// scrubSecretEnv removes the boot-time secrets from the process environment
// once they have been consumed, so that nothing spawned later can read them.
// Both prefixes are cleared: config.Env falls back to the legacy VPSD_ names,
// so leaving those set would leave the same value readable under another name.
func scrubSecretEnv() {
	for _, name := range []string{"MASTER_KEY", "BOOTSTRAP_PASSWORD"} {
		os.Unsetenv("JD_" + name)
		os.Unsetenv("VPSD_" + name)
	}
}

// janitor sweeps expired sessions so a stolen cookie cannot outlive its window
// simply because nobody logged in again.
func janitor(ctx context.Context, svc *auth.Service, log *slog.Logger) {
	t := time.NewTicker(10 * time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if err := svc.PurgeExpired(ctx); err != nil {
				log.Warn("session purge failed", "err", err)
			}
		}
	}
}

// bootstrapAdmin creates the first admin on an empty database.
//
// A password nobody chose — one this process generated and printed to its own
// log — must be changed at first login. A password the operator set through
// the installer is theirs already, and asking for a new one thirty seconds
// after they typed it is a demand with nothing behind it. Two-factor
// enrollment is a separate matter, decided by JD_REQUIRE_2FA.
func bootstrapAdmin(ctx context.Context, svc *auth.Service, st *store.Store, log *slog.Logger) error {
	users, err := svc.ListUsers(ctx)
	if err != nil {
		return err
	}
	if len(users) > 0 {
		return nil
	}
	username := config.Env("JD_BOOTSTRAP_USER")
	if username == "" {
		username = "admin"
	}
	password := config.Env("JD_BOOTSTRAP_PASSWORD")
	generated := password == ""
	if generated {
		password = auth.RandomToken(18)
	}
	if _, err := svc.CreateUser(ctx, username, password, auth.RoleAdmin, generated); err != nil {
		return fmt.Errorf("bootstrap admin: %w", err)
	}
	if generated {
		log.Warn("bootstrap admin created — change this password immediately",
			"username", username, "password", password)
	} else {
		log.Warn("bootstrap admin created from JD_BOOTSTRAP_PASSWORD", "username", username)
	}
	return st.SetSetting(ctx, "bootstrapped_at", time.Now().UTC().Format(time.RFC3339))
}

// announceAgent prints the enrolment token exactly once per boot while the
// agent is unclaimed, in the same spirit as the generated bootstrap password:
// the operator reads it out of the log, carries it to the hub, and it stops
// working the moment it is used or the window closes.
func announceAgent(id *agent.Identity, log *slog.Logger) error {
	if id.Enrolled() {
		log.Info("agent is enrolled",
			"agent_id", id.ID(), "hub_fingerprint", id.HubFingerprint(),
			"enrolled_at", id.EnrolledAt().Format(time.RFC3339))
		return nil
	}
	token, err := id.NewEnrolmentToken()
	if err != nil {
		return err
	}
	log.Warn("agent is not enrolled — add it to a hub with this token",
		"agent_id", id.ID(),
		"fingerprint", id.Fingerprint(),
		"enrolment_token", token,
		"expires_in", agent.TokenTTL.String())
	return nil
}

// agentTLS asks every caller for a certificate without requiring one at the
// handshake. Requiring it here would lock out /agent/enrol, which by
// definition runs before the hub is trusted; the HubOnly middleware does the
// actual enforcement per route, so an unenrolled caller can reach enrolment
// and nothing else.
func agentTLS(id *agent.Identity) (*tls.Config, error) {
	certPEM, keyPEM := id.TLSCertificate()
	pair, err := tls.X509KeyPair(certPEM, keyPEM)
	if err != nil {
		return nil, fmt.Errorf("agent tls material: %w", err)
	}
	return &tls.Config{
		Certificates: []tls.Certificate{pair},
		MinVersion:   tls.VersionTLS12,
		ClientAuth:   tls.RequestClientCert,
	}, nil
}

// refreshHostCLI brings the server's /usr/local/bin/jd up to built, the jd
// beside this binary, when the one there is an older jd (internal/clihost).
// hostPath (hostexec.HostPath) names the server's path as this process
// opens it: through PID 1's root from the backend's container, the path
// itself on a server where the backend runs directly, which has no /host
// mount to write through.
func refreshHostCLI(log *slog.Logger, built string, hostPath func(string) string) {
	replaced, err := clihost.Refresh(hostPath(clihost.Path), built)
	switch {
	case err != nil:
		log.Warn("could not update the server's jd", "path", clihost.Path, "err", err)
	case replaced:
		log.Info("updated the server's jd to this build", "path", clihost.Path)
	}
}

// installHostCLI puts the jd built beside this binary at target, the
// server's /usr/local/bin/jd as certbot's side is opened from here, when
// nothing is there (internal/clihost). Only the just-dashboard.com
// address's certificate asks for it: certbot on the host runs that jd to
// prove and renew the wildcard. proxysvc names target the way it runs
// certbot, so a backend running on the server itself, with no /host mount,
// installs where certbot looks.
func installHostCLI(target string) (bool, error) {
	exe, err := os.Executable()
	if err != nil {
		return false, err
	}
	return clihost.Install(target, filepath.Join(filepath.Dir(exe), "jd"))
}
