// Package api is the dashboard's HTTP surface: the one router (Routes, in
// routes.go), the Server whose fields are the feature modules (server.go,
// modules.go), and the handlers, one handlers_<area>*.go group per area with
// its mount function. A handler decodes, names its audit action and calls the
// feature package that owns the work; what joins several features lives here
// too. It must not reorder what Routes fixes (allowlist, authentication, rate
// limit, capability). See docs/internal/architecture/request-lifecycle.md.
package api

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/agent"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/config"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/githubrepos"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/requesthistory"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfcfg"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/wsx"
)

// Server owns the dependency graph the handlers close over. Feature modules
// are attached as fields so a module that cannot initialise on this host
// (no Docker socket, no systemd) degrades to a clear error on its own routes
// instead of preventing the dashboard from starting.
type Server struct {
	// deployOpenAPI is the description of the deployment API, read off the
	// router Routes returns the first time it is asked for (deploy_openapi.go).
	deployOpenAPI atomic.Pointer[deployOpenAPISource]

	Cfg         *config.Config
	Log         *slog.Logger
	Store       *store.Store
	Auth        *auth.Service
	Sealer      *auth.Sealer
	Audit       *audit.Logger
	ingressStop context.CancelFunc
	ingressDone chan struct{}
	Authn       *httpx.Authenticator
	WS          *wsx.Upgrader
	// Agent is non-nil only in agent mode, where it is both the TLS identity
	// and the record of which hub this server answers to.
	Agent    *agent.Identity
	loginLim *httpx.Limiter
	// passkeyLim is beginning a passkey sign-in, which only hands out a
	// sealed challenge; the finish spends loginLim like a password does.
	passkeyLim *httpx.Limiter
	apiLim     *httpx.Limiter
	destrLim   *httpx.Limiter
	// streamLim is Remote Desktop's stream bridge, whose page loads a
	// hundred of its own files at once; on apiLim that one page would spend
	// the whole dashboard's burst.
	streamLim *httpx.Limiter
	// Disk usage recursively visits client-selected trees. Two concurrent
	// scans are enough for the UI without letting requests multiply host I/O.
	diskScans chan struct{}

	// Reserve database names during image pulls so concurrent quick setups
	// cannot both select the same free container and persistent volume.
	databaseProvisionMu    sync.Mutex
	databaseProvisionNames map[string]bool

	// How the table exports each account started and named ended, for the
	// page to ask after a download (handlers_db_transfer.go).
	dbExports exportRegistry

	// The dashboard's own address, for links that leave the dashboard
	// (notifications, commit statuses). See dashboardEndpoint.
	endpointMu       sync.Mutex
	endpointCache    string
	endpointCachedAt time.Time

	// The icons deployed websites declare, read once an hour per project.
	favicons faviconCache

	// What the deployments' scrape read that costs a Docker call per
	// environment, kept for a minute between scrapes (deployment_metrics_export.go).
	deployScrape scrapeCache

	// mapSources holds the server map's last answer from every source it
	// reads (map_sources.go), so an open map costs the server little.
	mapSources mapSources

	// The GitHub accounts' own pictures, read once an hour per account.
	avatars    avatarCache
	forgeMedia forgeMediaCache

	// githubAccessOverride stands in for resolveGitHubRepoAccess in tests of
	// the GitHub page's repository routes, which then need no connection,
	// App or token: a test hands the handlers a client aimed at a fake GitHub.
	githubAccessOverride func(r *http.Request) (*githubrepos.RepoAccess, error)

	// workspaceHomeOverride is where the assistant's workspaces are kept in a
	// test, in place of the terminal account's home.
	workspaceHomeOverride string

	// What the DNS record routes reach, which a test replaces
	// (handlers_deploy_dns_record.go).
	dnsRecords dnsRecordHooks

	// What the database inventory last found on this machine, kept for the
	// few seconds between two polls (handlers_db_inventory.go).
	dbInventory dbInventoryState

	// The reference a bare image id was created from, by image id, for
	// choosing a container's log lens. The container list reports a moved
	// tag's image as sha256:…, and a Postgres container read as an app is
	// the first thing a database page would get wrong.
	logImageRefs sync.Map

	// Each database connection's logs as last resolved, by connection id,
	// for the page's two polls to share (handlers_db_logs.go).
	dbLogSourcesKept sync.Map

	// What the connection routes remember between requests: each server's
	// answer about what it is, its last fleet reading, and the unit it was
	// last seen running under (handlers_db_connection.go).
	// Each running container's name by id, for the process table's owners
	// (handlers_procs.go).
	procContainers containerNames

	dbConns dbConnState
	// Certificates for the databases this dashboard started
	// (database_tls.go).
	dbTLS dbTLSState
	// Point-in-time recovery's readings and base backup schedule
	// (database_pitr.go).
	pitr           pitrState
	dbMetricsStop  context.CancelFunc
	dbMetricsDone  chan struct{}
	dbMetricOffset int
	// dbMetricThinnedAt is when thinning the history past its raw window was
	// last tried, and dbMetricThinnedTo how far back it has completed; only
	// the recorder's pass reads or writes them.
	dbMetricThinnedAt time.Time
	dbMetricThinnedTo int64
	// The background repair of connections sealed under another master key
	// (database_stranded.go).
	dbStrandedStop context.CancelFunc
	dbStrandedDone chan struct{}
	// The statement recorder's readings between one and the next
	// (database_statements.go).
	dbStatements statementHistory

	// The SQL editor's assistant: its conversations, its install-wide budget
	// and how it reaches its provider (handlers_db_assistant.go).
	assistant *assistantState
	// The drawings' shared-library downloads and live rooms (boards_live.go).
	boards *boardsState
	// The sockets hub sessions have open, each closed when its session ends
	// (hub_session_sockets.go).
	hubSockets hubSockets
	// The tool calls each MCP key has in flight (handlers_mcp.go).
	mcp mcpState

	// background is the goroutines Start launches itself rather than through
	// a module: stopBackground ends them and Shutdown waits for them, so none
	// is still writing when the store closes behind it.
	background     sync.WaitGroup
	stopBackground context.CancelFunc
	shutdownOnce   sync.Once
	// peersOnce makes backup partners' host once (hub_backup_peers.go).
	peersOnce sync.Once
	// faultedTasks replaces safego.Faulted in GET /dashboard/health; nil
	// outside tests.
	faultedTasks func() []safego.Task

	modules moduleSet
}

func New(cfg *config.Config, log *slog.Logger, st *store.Store, svc *auth.Service, sealer *auth.Sealer, aud *audit.Logger, id *agent.Identity) *Server {
	s := &Server{
		Cfg:    cfg,
		Log:    log,
		Store:  st,
		Auth:   svc,
		Sealer: sealer,
		Audit:  aud,
		Agent:  id,
		// Secure is dropped in exactly two configurations, and both of them are
		// plain HTTP by design: local development, and the ssh-tunnel install
		// where the proxy serves http://localhost because the tunnel is
		// already the encrypted, authenticated hop. Most browsers do accept a
		// Secure cookie from localhost — they treat it as a trustworthy origin
		// — but not all of them have, and a session cookie the browser
		// silently declines to store is a login page that simply loops.
		Authn: &httpx.Authenticator{Svc: svc, Secure: !cfg.Dev && cfg.TLSMode != selfcfg.TLSOff, Failures: httpx.NewFailureBudget(60, 60)},
		WS:    wsx.NewUpgrader(cfg.AllowedOrigins, !cfg.Dev && cfg.TLSMode != selfcfg.TLSOff),
		// Login is deliberately tight: five attempts a minute per address on
		// top of the per-account lockout.
		loginLim:   httpx.NewLimiter(10, 5),
		passkeyLim: httpx.NewLimiter(60, 20),
		apiLim:     httpx.NewLimiter(600, 120).PerCredential(),
		// Destructive routes get their own budget so a scripted delete loop
		// cannot run away even with a valid admin token.
		destrLim:  httpx.NewLimiter(30, 10),
		streamLim: httpx.NewLimiter(3000, 600),
		diskScans: make(chan struct{}, 2),
		assistant: newAssistantState(),
		boards:    newBoardsState(),
	}
	// Every socket is tied to the session that opened it where that session
	// is one a hub sign-in made.
	s.WS.SetGuard(s.guardHubSocket)
	s.initModules()
	return s
}

func (s *Server) handle(fn httpx.Handler) http.Handler { return fn }

// Start brings up the background workers the API owns. Fatal startup errors
// reach main. Recoverable failures such as a backup schedule read are
// reported on the dashboard while the worker retries.
func (s *Server) Start(ctx context.Context) error {
	background, stopBackground := context.WithCancel(ctx)
	s.stopBackground = stopBackground
	// First, and whatever else fails below: a store that cannot be written is
	// the reason most of the rest would fail, and the one thing to say.
	s.keep(background, "store health", s.modules.storeHealth.Run)
	s.keep(background, "terminal clipboard cleanup", s.modules.term.CleanupClipboard)
	s.keep(background, "file transfers", s.modules.fileTransfer.run)
	// Backup partners' writes stop before they fill the disk the store is
	// on (backuppeers/space.go).
	if p := s.backupPeers(); p != nil {
		s.keep(background, "backup partners' disk floor", p.keeper.Watch)
	}
	// Before anything is served: with hub sign-in off, no grant and no hub
	// session may survive this start, and if that cannot be written the
	// dashboard does not start (hub-link-protocol.md section 9.3).
	if s.modules.hubLink != nil {
		if err := s.modules.hubLink.PrepareSignIn(ctx); err != nil {
			return err
		}
	}
	dnsCtx, dnsCancel := context.WithTimeout(ctx, 5*time.Second)
	if err := s.modules.network.ReconcileDNSEvidence(dnsCtx); err != nil {
		s.Log.Warn("interrupted DNS investigations could not be reconciled", "err", err)
	}
	dnsCancel()
	dnsServicesCtx, dnsServicesCancel := context.WithTimeout(ctx, 40*time.Second)
	if err := s.modules.dnsServices.Reconcile(dnsServicesCtx); err != nil {
		s.Log.Warn("interrupted native DNS changes could not be reconciled", "err", err)
	}
	dnsServicesCancel()
	remoteCtx, remoteCancel := context.WithTimeout(ctx, 5*time.Second)
	if err := s.modules.remoteDesktop.Reconcile(remoteCtx); err != nil {
		s.Log.Warn("interrupted remote desktop sessions could not be closed in the history", "err", err)
	}
	remoteCancel()
	// An engine or a stream bridge made by an older dashboard is made again
	// in the background, its volume kept; a current one is left alone.
	s.once("remote desktop engine upgrade", func() {
		upgradeCtx, cancel := context.WithTimeout(background, 10*time.Minute)
		defer cancel()
		err := s.modules.remoteDesktop.UpgradeEngine(upgradeCtx, func(line string) {
			s.Log.Info("remote desktop engine", "step", line)
		})
		if err != nil {
			s.Log.Warn("the remote desktop engine could not be brought up to date", "err", err)
		}
		err = s.modules.remoteDesktop.UpgradeBridge(upgradeCtx, func(line string) {
			s.Log.Info("remote desktop stream bridge", "step", line)
		})
		if err != nil {
			s.Log.Warn("the remote desktop stream bridge could not be brought up to date", "err", err)
		}
	})
	if err := s.modules.flowAccounting.Start(ctx); err != nil && s.Log != nil {
		s.Log.Warn("network socket history is unavailable", "err", err)
	}
	if err := s.modules.diagnostics.Start(ctx); err != nil {
		s.Log.Warn("durable network diagnostics are unavailable", "err", err)
	}
	if err := s.modules.captures.Start(ctx); err != nil {
		s.Log.Warn("durable packet captures are unavailable", "err", err)
	}
	pauseCtx, pauseCancel := context.WithTimeout(ctx, 30*time.Second)
	if err := s.modules.backupRunner.RecoverInterruptedRuns(pauseCtx); err != nil {
		s.Log.Warn("interrupted backup runs could not be recovered", "err", err)
	}
	pauseCancel()
	s.keep(background, "backup container recovery", s.modules.backupRunner.RetryContainerResumes)

	cleanupCtx, cleanupCancel := context.WithTimeout(ctx, 30*time.Second)
	if err := s.modules.backupRunner.RecoverRestoreChecks(cleanupCtx); err != nil {
		s.Log.Warn("backup restore verification cleanup needs attention", "err", err)
	}
	s.sweepPITR(cleanupCtx)
	// Before the engine resumes any run: a release task this process's
	// predecessor was running has nobody reading its output or its exit.
	if err := s.modules.deployRuntime.RemoveOrphanedReleaseTasks(cleanupCtx); err != nil {
		s.Log.Warn("release task containers left by a previous start could not be removed", "err", err)
	}
	// And the database copies a rehearsal it was running made: a resumed run
	// makes its own again. A copy of a release's data it was restoring is
	// ended first, so the sweep removes it; one already restored and still
	// within its lifetime is kept.
	s.modules.dataCopies.SettleInterrupted(cleanupCtx)
	// A preview's branch a restart interrupted is ended the same way; one
	// ready, or still waiting for its restore, is kept.
	s.modules.previewBranches.SettleInterrupted(cleanupCtx)
	if err := s.modules.rehearser.RemoveOrphanedRehearsals(cleanupCtx); err != nil {
		s.Log.Warn("migration rehearsal copies left by a previous start could not be removed", "err", err)
	}
	cleanupCancel()
	// A database upgrade this process's predecessor was carrying out has
	// nobody left to finish it or undo it: the old server is put back in the
	// background, since it may have to be started and waited for.
	s.once("database upgrade recovery", func() {
		upgradeCtx, cancel := context.WithTimeout(background, 10*time.Minute)
		defer cancel()
		s.recoverDatabaseUpgrades(upgradeCtx)
	})
	// The metrics recorder is started here rather than lazily on the first
	// request precisely because nothing may ever request it: its whole
	// purpose is to have been running while nobody was looking.
	if err := s.modules.metrics.Start(ctx); err != nil {
		return err
	}
	// The Docker event log is started for the same reason and never fails:
	// Docker's stream is the only record of an OOM kill or a health check
	// going red, and the daemon keeps none of it. A host with no Docker
	// simply never connects, which is a steady state rather than an error.
	s.modules.dockerEvents.Start(ctx)
	// And the deployments' share of it is written down as it arrives, so the
	// feed a project page draws reaches past the last restart of this process.
	s.modules.deployEvents.Follow(ctx, s.modules.dockerEvents)
	// Interface counters are sampled from boot for the same reason: the
	// traffic chart for three this morning exists only if something was
	// reading the counters at three.
	s.modules.network.Start(ctx)
	// A block made from the connection table with an end is lifted when it
	// ends, whether or not anybody has the page open.
	s.keep(background, "connection block expiry", s.expireBlocks)
	// What has been in the Files page's Trash longer than it is kept goes,
	// whether or not anybody opens the Trash.
	s.keep(background, "files trash expiry", s.expireFileTrash)
	if s.modules.fileIndex != nil {
		s.keep(background, "files name index", s.keepFileIndex)
	}
	// Country and feed blocklists go stale; each is fetched again a day after
	// its last refresh, whether or not anybody opens the Protection page.
	s.modules.network.StartBlocklistRefresh(ctx)
	// Route changes are only seen if something reads the tables while they
	// happen, whether or not anybody has the Routing page open.
	s.modules.network.StartRouteHistory(ctx)
	s.startDatabaseMetrics(ctx)
	s.startDatabaseTLS(ctx)
	// CrowdSec's bans are refused at every deployment route that asks, from
	// a list kept current whether or not anybody has a page open.
	s.startCrowdSecRefresh(ctx)
	s.startStrandedRepair(ctx)
	// Two things, both of which have to happen at boot rather than on request.
	// An upgrade that was in flight when this process started is settled here,
	// because after a successful one *this* process is the evidence it worked
	// and nothing else will ever look. And the periodic version check is
	// started for the reason the metrics recorder is: the operator who most
	// needs to be told about a release is the one who has not opened the
	// dashboard in a month.
	s.modules.selfUpdate.Start(ctx)
	// The same settling, for a restart rather than an upgrade. After a
	// successful one this process is likewise the only evidence it worked,
	// because the sibling that carried it out has already exited.
	s.modules.selfConfig.Start(ctx)
	// And for an uninstall: one that stopped without an outcome is closed as
	// failed, and a kept install's record is cleared by the reinstall that is
	// this process.
	s.modules.uninstall.Start(ctx)
	// Issued and renewed here rather than at install time, because the
	// certificate this obtains lives 90 days and the install that most needs
	// it is the one nobody has touched since.
	s.modules.certKeeper.Start(ctx)
	s.modules.backupSched.Start(ctx)
	s.startPITRSchedule(ctx)
	// A container that started or stopped is the usual reason a deployment
	// route needs repair, so the upkeep below looks again when Docker says
	// one did rather than only at its next tick. The keeper runs on the
	// goroutine following the stream; telling the loop never blocks.
	s.modules.dockerEvents.Keep(func(event dockerx.Event) {
		if event.Type == "container" && (event.Action == "start" || event.Action == "die") {
			s.modules.proxy.IngressChanged()
		}
	})
	ingressCtx, stopIngress := context.WithCancel(ctx)
	ingressDone := make(chan struct{})
	s.ingressStop, s.ingressDone = stopIngress, ingressDone
	// Every pass is reported, so a Docker that does not answer is said once
	// and again when it changes or recovers, and GET /dashboard/self shows
	// how the loop is doing. It was a warning every thirty seconds.
	ingressPasses := safego.NewPasses(s.Log, "deployment ingress upkeep")
	safego.Go(ingressCtx, s.Log, "deployment ingress upkeep", func(ctx context.Context) {
		s.modules.proxy.MaintainDockerIngress(ctx, func(name string, success bool) {
			s.Audit.Record(context.Background(), audit.Entry{Actor: "system", Action: "proxy.ingress.reconcile", Target: name, Success: success})
		}, func(err error) { ingressPasses.Report(ctx, err) })
	}, safego.Close(ingressDone))
	if err := s.startProxyExtras(ctx); err != nil {
		return err
	}
	if err := s.modules.deployPreviews.Start(ctx); err != nil {
		return err
	}
	s.modules.deploySchedule.Start(ctx)
	s.modules.trafficAlerts.Start(ctx)
	// The request history is recorded from boot for the reason the metrics
	// are: last Tuesday's traffic exists only if something was reading the
	// ingress's files on Tuesday, before they rolled away.
	if s.modules.requestHistory != nil {
		s.keep(background, "request history", requesthistory.NewRecorder(
			s.modules.requestHistory, s.openRequestRecord, s.modules.deployRuns.RecordedRoutes, s.Log).Run)
	}
	// Drains copy what deployments say while it happens, whether or not
	// anybody has a page open.
	s.startLogDrains(ctx)
	// The host's own alerts read the recorder's history and Docker, both
	// started above, and tell the same channels.
	s.modules.hostAlerts.Start(ctx)
	// A slow local alert or a stalled delivery must not delay the signal
	// an independent monitor uses to tell this machine is still running.
	s.keep(background, "host heartbeat", s.modules.hostHeartbeat.run)
	// Before the engine claims a run, so a deploy of a project whose
	// database link was committed as text already reads the link.
	s.repairLinkedDatabaseVariables(ctx)
	if err := s.startDeployEngine(ctx); err != nil {
		return err
	}
	// Shared container ports follow their containers from here on: a sweep
	// of what a restart left, then a pass after each container start, stop
	// or removal (handlers_docker_tailnet_shares.go).
	if s.modules.tailnetShares != nil {
		var events <-chan dockerx.Event
		stop := func() {}
		if s.modules.dockerEvents != nil {
			events, stop = s.modules.dockerEvents.Subscribe()
		}
		s.keep(background, "tailnet shares", func(ctx context.Context) {
			defer stop()
			s.modules.tailnetShares.Run(ctx, events)
		})
	}
	// After the engine, so a window a restart interrupted is settled by a
	// watcher that can already ask the engine for its rollback.
	s.modules.rollbackWatcher.Start(ctx)
	// After the engine: a stack is configured once its release is live, and
	// a pass a restart cut short runs again.
	s.modules.stacks.Start(ctx)
	// Release retention's first pass waits a minute after start-up, then
	// runs daily and after each finished run.
	s.modules.releaseImages.Start(ctx)
	// Workspaces finished runs left behind (one that failed before its
	// release task kept its checkout) go now; a run that finishes from here
	// on has its own removed as it ends. A run still under way keeps its.
	safego.Go(ctx, s.Log, "deployment workspace sweep", func(ctx context.Context) {
		removed, err := s.modules.deployExecutor.SweepWorkspaces(ctx)
		if err != nil && s.Log != nil {
			s.Log.Warn("deployment workspaces of finished runs could not all be removed", "removed", removed, "error", err)
		} else if removed > 0 && s.Log != nil {
			s.Log.Info("removed the workspaces of finished deployment runs", "removed", removed)
		}
	})
	// The tunnel's connector and routes follow the deployments routed
	// through it, so after the engine too.
	s.modules.tunnel.Start(ctx)
	// After the engine too: a run it resumes may wake an environment, and
	// the pass leaves alone an environment with a run under way.
	s.modules.sleeper.Start(ctx)
	// Copies waiting for a rollback read its run, and expired ones are
	// removed whether or not anybody has the page open.
	s.modules.dataCopies.Start(ctx)
	s.modules.previewBranches.Start(ctx)
	// Scans run one at a time behind the engine, never inside a run.
	s.startImageScans(ctx)
	s.modules.deployGit.Start(ctx)
	s.modules.previewReconciler.Start(ctx)
	s.modules.deployDatabases.Start(ctx)
	s.modules.poolers.Start(ctx)
	// Last, because a link's first heartbeat reads nearly everything above. A
	// no-op until the dashboard is linked, and always when linking is off.
	s.modules.accountLink.Start(ctx)
	s.modules.appDomain.Start(ctx)
	// The hub link beside it, sharing nothing with it.
	s.modules.hubLink.Start(ctx)
	// Runs and sends nothing until an administrator has said yes.
	s.modules.usagePing.Start(ctx)
	return nil
}

// keep runs fn for as long as the server does, as a task that survives its own
// panics (internal/safego). Shutdown ends ctx and waits for it.
func (s *Server) keep(ctx context.Context, name string, fn func(context.Context)) {
	s.background.Add(1)
	safego.Go(ctx, s.Log, name, fn, s.background.Done)
}

// once is keep for work that is finished when it returns.
func (s *Server) once(name string, fn func()) {
	s.background.Add(1)
	safego.Once(s.Log, name, fn, s.background.Done)
}

// startDeployEngine puts tailscale's serve config and the preview address
// table in agreement, moves every address still mapped straight to its
// container behind its front, then starts the engine — in that order. A
// restart may have left a served port whose preview is gone, or a preview
// recorded as reachable that nothing serves, and both are put right before
// any preview page reads the record; an address published before every
// address had a front stops being sent the dashboard's session cookie now,
// not at its next release. The engine comes last because a run it resumes at
// boot may publish a preview the moment it starts, and a sweep still reading
// the config would take that fresh mapping for a dead one.
func (s *Server) startDeployEngine(ctx context.Context) error {
	sweepCtx, sweepCancel := context.WithTimeout(ctx, 2*time.Minute)
	sweep, err := s.modules.deployExecutor.SweepTailnet(sweepCtx)
	sweepCancel()
	if len(sweep.Withdrawn) > 0 || len(sweep.Unpublished) > 0 {
		s.Log.Info("tailnet preview addresses reconciled", "withdrawnPorts", sweep.Withdrawn, "unpublishedEnvironments", sweep.Unpublished)
	}
	if err != nil {
		s.Log.Warn("tailnet preview addresses need attention", "error", err)
	}
	frontCtx, frontCancel := context.WithTimeout(ctx, 2*time.Minute)
	fronting, err := s.modules.deployExecutor.FrontTailnetAddresses(frontCtx)
	frontCancel()
	for _, environmentID := range fronting.Fronted {
		s.Audit.Record(ctx, audit.Entry{Actor: "system", Action: "deploy.tailnet.fronted", Target: strconv.FormatInt(environmentID, 10), Success: true,
			Detail: "the tailnet address now reaches the application through the dashboard's front, which keeps the dashboard's session cookie from it"})
	}
	for environmentID, reason := range fronting.Failed {
		s.Audit.Record(ctx, audit.Entry{Actor: "system", Action: "deploy.tailnet.fronted", Target: strconv.FormatInt(environmentID, 10), Success: false, Detail: reason})
		s.Log.Warn("a tailnet address is still mapped straight to its container", "environment", environmentID, "reason", reason)
	}
	if err != nil {
		s.Log.Warn("tailnet addresses could not be moved behind their front", "error", err)
	}
	return s.modules.deployEngine.Start(ctx)
}

// shutdownDefault is what Shutdown allows itself where nobody gave it a budget:
// the engine's grace and the ten-second waits after it.
const shutdownDefault = time.Minute

// Shutdown is ShutdownContext with a budget of its own.
func (s *Server) Shutdown() {
	ctx, cancel := context.WithTimeout(context.Background(), shutdownDefault)
	defer cancel()
	s.ShutdownContext(ctx)
}

// ShutdownContext releases the resources that outlive a request: database
// pools, live PTY sessions, the metrics sampler and the backup scheduler.
//
// ctx is the time left for all of it. Each wait below keeps its own limit and
// is cut short by ctx, so the caller can hold the whole stop under the
// container's stop_grace_period: a process killed halfway through leaves the
// next start to clean up what these waits exist to finish. It runs once; a
// second call returns at once.
func (s *Server) ShutdownContext(ctx context.Context) {
	s.shutdownOnce.Do(func() { s.shutdown(ctx) })
}

func (s *Server) shutdown(budget context.Context) {
	fleetDone := s.dbConns.fleet.stop()
	if s.stopBackground != nil {
		s.stopBackground()
	}
	s.modules.usagePing.Stop()
	s.modules.accountLink.Stop()
	s.modules.appDomain.Stop()
	s.modules.hubLink.Stop()
	s.modules.deployPreviews.Stop()
	s.modules.deployGit.Stop()
	s.modules.previewReconciler.Stop()
	s.modules.deployDatabases.Stop()
	s.modules.poolers.Stop()
	s.modules.dataCopies.Stop()
	s.modules.previewBranches.Stop()
	// Stop fresh claims first. Active work is given a bounded grace to reach a
	// persisted boundary; Engine.Shutdown never injects a cancellation into an
	// activation or restoration.
	ctx, cancel := context.WithTimeout(budget, 30*time.Second)
	if err := s.modules.deployEngine.Shutdown(ctx); err != nil && s.Log != nil {
		s.Log.Warn("deployment engine did not finish before shutdown", "err", err)
	}
	cancel()
	// A builder a database-reading build left waiting for its environment's
	// next build is removed by a timer of this process's, so it goes now,
	// its cache kept, or it would stay on the environment's networks.
	builderCtx, builderCancel := context.WithTimeout(budget, 10*time.Second)
	s.modules.docker.RemoveWaitingNetworkedBuilders(builderCtx)
	builderCancel()
	if s.ingressStop != nil {
		s.ingressStop()
		<-s.ingressDone
	}
	s.stopProxyExtras()
	s.stopDatabaseMetrics()
	s.stopDatabaseTLS()
	s.stopStrandedRepair()
	s.modules.metrics.Stop()
	s.modules.network.Stop()
	if err := s.modules.dnsServices.Close(); err != nil && s.Log != nil {
		s.Log.Warn("native DNS runtime client shutdown failed", "err", err)
	}
	if err := s.modules.remoteDesktop.Close(); err != nil && s.Log != nil {
		s.Log.Warn("remote desktop runtime client shutdown failed", "err", err)
	}
	s.modules.backupSched.Stop()
	s.stopPITRSchedule()
	s.modules.deploySchedule.Stop()
	s.modules.selfUpdate.Stop()
	s.modules.certKeeper.Stop()
	s.modules.vms.Close()
	s.modules.vmCloud.Close()
	s.modules.term.Shutdown()
	select {
	case <-fleetDone:
	case <-budget.Done():
		// Both channels can be ready after the other modules have stopped.
		if n := s.dbConns.fleet.pending(); n > 0 && s.Log != nil {
			s.Log.Warn("database fleet probes did not finish before shutdown", "remaining", n)
		}
	}
	s.modules.dbs.Shutdown()
	flowCtx, flowCancel := context.WithTimeout(budget, 10*time.Second)
	if err := s.modules.flowAccounting.Shutdown(flowCtx); err != nil && s.Log != nil {
		s.Log.Warn("network socket collector cleanup is unverified", "err", err)
	}
	flowCancel()
	s.modules.docker.Close()
	captureCtx, captureCancel := context.WithTimeout(budget, 10*time.Second)
	if err := s.modules.captures.Shutdown(captureCtx); err != nil && s.Log != nil {
		s.Log.Warn("packet capture cleanup is unverified", "err", err)
	}
	captureCancel()
	diagnosticCtx, diagnosticCancel := context.WithTimeout(budget, 10*time.Second)
	if err := s.modules.diagnostics.Shutdown(diagnosticCtx); err != nil && s.Log != nil {
		s.Log.Warn("network diagnostics did not finish stopping before shutdown", "err", err)
	}
	diagnosticCancel()
	// Other jobs are deliberately not cancelled: a certificate issuance or a package
	// upgrade interrupted halfway is worse than one that completes into a
	// dashboard that has restarted. Only the subscribers are released.
	s.modules.jobs.Shutdown()
	// What Start launched itself was told to stop first and has had all of
	// the above to do it.
	done := make(chan struct{})
	go func() {
		s.background.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-budget.Done():
		if s.Log != nil {
			s.Log.Warn("background work was still running when shutdown ended")
		}
	}
	// After the recorder above has stopped, so its last commit is in.
	if err := s.modules.requestHistory.Close(); err != nil && s.Log != nil {
		s.Log.Warn("the request history did not close cleanly", "err", err)
	}
}
