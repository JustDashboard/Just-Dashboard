package api

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	cerrdefs "github.com/containerd/errdefs"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfupdate"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/uninstall"
)

// Backups owns each pause from Docker's acknowledgement until its release.
// Only the initial inspection may use a mutable name or short ID.
type backupContainerPauser struct {
	docker *dockerx.Client
	audit  *audit.Logger
	// own answers whether a name is one of the dashboard's own containers
	// (Server.dashboardsOwnContainers).
	own func(context.Context) (func(string) (string, bool), error)
}

// backupHostRoot is where docker-compose.yml mounts the server's whole
// filesystem in the backend's container (`/:/host`).
var backupHostRoot = "/host"

// dashboardsOwnContainers reads the containers once and answers, for a name
// or id as a job names it, the container Docker would take it for and
// whether that is one of the dashboard's own: a container of a project the
// stack routes call the dashboard's (dashboardsOwnProjects), or the one
// mounting its data directory.
func (s *Server) dashboardsOwnContainers(ctx context.Context) (func(string) (string, bool), error) {
	list, err := s.modules.docker.ListContainers(ctx, true)
	if err != nil {
		return nil, err
	}
	marked := s.markDashboardsOwnContainers(list)
	self := proxysvc.SelfContainer(runningContainers(list), s.Cfg.DataDir)
	return func(nameOrID string) (string, bool) {
		c := dockerContainerNamed(marked, nameOrID)
		if c == nil {
			return "", false
		}
		return strings.TrimPrefix(c.Name, "/"), c.Own || (self != nil && self.ID == c.ID)
	}, nil
}

// dockerContainerNamed is the container Docker takes a reference for: the
// whole id, then a name, then the one id it is the start of.
func dockerContainerNamed(list []dockerx.Container, ref string) *dockerx.Container {
	ref = strings.TrimPrefix(strings.TrimSpace(ref), "/")
	if ref == "" {
		return nil
	}
	for i := range list {
		if list[i].ID == ref {
			return &list[i]
		}
	}
	for i := range list {
		if strings.TrimPrefix(list[i].Name, "/") == ref {
			return &list[i]
		}
		for _, name := range list[i].Names {
			if strings.TrimPrefix(name, "/") == ref {
				return &list[i]
			}
		}
	}
	var found *dockerx.Container
	for i := range list {
		if strings.HasPrefix(list[i].ID, ref) {
			if found != nil {
				return nil
			}
			found = &list[i]
		}
	}
	return found
}

// refuseOwnContainerPause refuses a job that would pause one of the
// dashboard's own containers. Only a job that pauses anything asks Docker,
// so one that pauses nothing saves while Docker is down; one that does is
// refused then, as the check cannot be made.
func (s *Server) refuseOwnContainerPause(ctx context.Context, names []string) error {
	if len(names) == 0 {
		return nil
	}
	own, err := s.dashboardsOwnContainers(ctx)
	if err != nil {
		return s.dockerErr(err)
	}
	for _, name := range names {
		if resolved, isOwn := own(name); isOwn {
			if resolved == "" {
				resolved = name
			}
			return httpx.BadRequest("%s is one of the dashboard's own containers; pausing it would stop the dashboard that has to resume it.", resolved)
		}
	}
	return nil
}

func (p *backupContainerPauser) InspectForPause(ctx context.Context, ref string) (backups.PauseTarget, error) {
	state, err := p.docker.InspectPause(ctx, ref)
	if cerrdefs.IsNotFound(err) {
		return backups.PauseTarget{}, backups.ErrContainerGone
	}
	return backups.PauseTarget(state), err
}

// Check ownership by the same ID that will be paused. A job saved before
// the save check was introduced can still name the dashboard.
func (p *backupContainerPauser) PauseContainer(ctx context.Context, id, started string) (time.Time, error) {
	own, err := p.own(ctx)
	if err != nil {
		return time.Time{}, err
	}
	if _, isOwn := own(id); isOwn {
		return time.Time{}, backups.ErrOwnContainer
	}
	current, err := p.InspectForPause(ctx, id)
	if err != nil {
		return time.Time{}, err
	}
	if current.ID != id || current.StartedAt != started {
		return time.Time{}, errors.New("container restarted before pause, retry the backup")
	}
	if current.Paused {
		return time.Time{}, backups.ErrAlreadyPaused
	}
	if !current.Running {
		return time.Time{}, backups.ErrContainerStopped
	}
	before := time.Now()
	err = p.docker.Lifecycle(ctx, id, dockerx.ActionPause, nil)
	switch {
	case cerrdefs.IsNotFound(err):
		return time.Time{}, backups.ErrContainerGone
	case cerrdefs.IsConflict(err):
		// The state can change between inspect and pause. Only an
		// explicit refusal by Docker establishes that we own nothing.
		msg := strings.ToLower(err.Error())
		if strings.Contains(msg, "already paused") {
			return time.Time{}, backups.ErrAlreadyPaused
		}
		if strings.Contains(msg, "is not running") {
			return time.Time{}, backups.ErrContainerStopped
		}
	}
	if err != nil {
		return time.Time{}, err
	}
	event, err := p.docker.PauseEvent(ctx, id, before)
	if err == nil && event.IsZero() {
		return time.Time{}, backups.ErrPauseChanged
	}
	return event, err
}

func (p *backupContainerPauser) WatchPause(id string, confirmed time.Time) backups.PauseWatch {
	return p.docker.WatchPause(id, confirmed)
}

func (p *backupContainerPauser) UnpauseContainer(ctx context.Context, id string, confirmed time.Time, watch backups.PauseWatch) error {
	var unchanged bool
	var err error
	if watch != nil {
		unchanged, err = watch.Unchanged(ctx)
	} else {
		var event time.Time
		event, err = p.docker.PauseEvent(ctx, id, confirmed)
		unchanged = event.Equal(confirmed)
	}
	if err != nil {
		return err
	}
	if !unchanged {
		return backups.ErrPauseChanged
	}
	return p.docker.Lifecycle(ctx, id, dockerx.ActionUnpause, nil)
}

func (p *backupContainerPauser) RecordContainerAction(ctx context.Context, runID int64, id, action string, err error) {
	p.audit.Record(ctx, audit.Entry{Actor: "system", Action: "backup.container." + action, Target: id, Success: err == nil,
		Detail: audit.Detail(map[string]any{"runId": runID})})
}

// backupResource is one thing on this server the dashboard already knows
// about and a backup could protect: a Docker volume, a compose stack, a
// deployment's checkout, a Git repository, a saved database, the proxy's
// configuration, or the dashboard's own data. Each carries the job the
// operator would write for it, so protecting it is one press rather than a
// form filled from memory.
type backupResource struct {
	Kind   string `json:"kind"`
	ID     string `json:"id"`
	Name   string `json:"name"`
	Detail string `json:"detail,omitempty"`
	// Paths are the directories on disk a file job would have to include.
	// A database dumped natively has none.
	Paths        []string `json:"paths,omitempty"`
	ConnectionID int64    `json:"connectionId,omitempty"`
	// ProjectID is the project a deployment is, which the frontend draws its
	// website's icon by; its id stays the name the jobs cover it by.
	ProjectID int64            `json:"projectId,omitempty"`
	Suggest   backupSuggestion `json:"suggest"`
	CoveredBy []backupCoverer  `json:"coveredBy"`
	// Configured means a scheduled or manual job takes this resource. Protected also
	// requires a current retained backup on a working schedule. CoveredBy
	// lists the job behind the reading first, with its own archive and test.
	Configured   bool       `json:"configured"`
	Protected    bool       `json:"protected"`
	LastBackupAt *time.Time `json:"lastBackupAt,omitempty"`
	// Elsewhere is where a volume's files are kept when no folder on this
	// server holds them at every moment (dockerx.KeptOnShare, KeptInMemory,
	// KeptOnMount, KeptByDriver). Such a volume has no paths and suggests no
	// job: its mountpoint is an empty folder whenever no container uses it,
	// so a job of it would archive nothing and report success. It is neither
	// protected nor waiting to be, and sorts with what needs nothing done.
	Elsewhere string `json:"elsewhere,omitempty"`
	// EmptyBy are the jobs that take a bind's or kept-elsewhere volume's
	// mountpoint and not its folder: an empty folder whenever no container
	// uses the volume, so they cover nothing. Back up… took the mountpoint
	// before it read the folder, so the reader is told why a job made for the
	// volume does not count rather than seeing it drop silently.
	EmptyBy []backupCoverer `json:"emptyBy,omitempty"`
	// mountpoint is that volume's mountpoint, which is not where its files
	// are; empty for a plain volume and every other resource.
	mountpoint string
	dbSource   string
}

type backupSuggestion struct {
	Name            string   `json:"name"`
	Sources         []string `json:"sources"`
	Excludes        []string `json:"excludes,omitempty"`
	SQLitePaths     []string `json:"sqlitePaths,omitempty"`
	DatabaseDumps   []int64  `json:"databaseDumps,omitempty"`
	PauseContainers []string `json:"pauseContainers,omitempty"`
}

type backupCoverer struct {
	JobID   int64  `json:"jobId"`
	JobName string `json:"jobName"`
	Enabled bool   `json:"enabled"`
	Manual  bool   `json:"manual,omitempty"`
	State   string `json:"state,omitempty"`
	backups.CoverageEvidence

	dashboard *backups.DashboardCoverage
	job       *backups.Job
	dumpID    int64
}

type backupResourceReport struct {
	Resources []backupResource `json:"resources"`
	// Unavailable names the owners that could not be asked, so an empty
	// volume list reads as "Docker is down" rather than "nothing to protect".
	Unavailable map[string]string `json:"unavailable"`
	// TimeZone is the zone a job's schedule fires in (backups.ScheduleTimeZone),
	// so a form previews its next runs on that clock rather than the browser's.
	TimeZone string `json:"timeZone,omitempty"`
}

// liveSQLiteFiles are the SQLite files this process writes all the time,
// which a backup snapshots whenever its sources hold them, listed or not
// (backups.WithLiveSQLite): the request history, which a "Dashboard data" job
// saved before it existed archives without listing.
func (s *Server) liveSQLiteFiles() []string {
	if s.modules.requestHistory == nil {
		return nil
	}
	return []string{s.modules.requestHistory.Path()}
}

// The folders of the data directory that hold nothing an archive would have to
// give back: the name index Find answers from, the small copies of pictures,
// and the records of uploads still in progress. Every backup passes over them
// (backups.WithDisposable).
const (
	thumbnailsDirName  = "thumbnails"
	fileUploadsDirName = "file-uploads"
)

func (s *Server) disposableDataDirs() []string {
	return []string{
		filepath.Join(s.Cfg.DataDir, files.IndexFolderName),
		filepath.Join(s.Cfg.DataDir, thumbnailsDirName),
		filepath.Join(s.Cfg.DataDir, fileUploadsDirName),
	}
}

// backupResources asks each owner what it has and folds the job list over
// the answers. Owners that cannot answer are reported, not treated as empty.
func (s *Server) backupResources(ctx context.Context, jobs []*backups.Job) (backupResourceReport, error) {
	report := backupResourceReport{Resources: []backupResource{}, Unavailable: map[string]string{}, TimeZone: backups.ScheduleTimeZone()}
	add := func(res backupResource) {
		if res.Suggest.Name == "" {
			res.Suggest.Name = res.Name
		}
		if res.CoveredBy == nil {
			res.CoveredBy = []backupCoverer{}
		}
		report.Resources = append(report.Resources, res)
	}

	// The dashboard itself: its SQLite file, sealed secrets and settings.
	// The staging directory lives inside it and is what the archive is
	// written to, so the suggestion excludes it; deployment workspaces are
	// build scratch and are excluded for size, and so are the copies of the
	// database an update takes before it starts, which would put the store
	// in every archive three times.
	dataDir := filepath.Clean(s.Cfg.DataDir)
	snapshots := []string{filepath.Join(dataDir, store.DatabaseFile)}
	if s.modules.requestHistory != nil {
		// The request history too, so an archive holds it as one moment
		// rather than as a file copied while the recorder wrote to it.
		snapshots = append(snapshots, s.modules.requestHistory.Path())
	}
	add(backupResource{
		Kind: "dashboard", ID: "dashboard", Name: "Just Dashboard",
		Detail: "Settings, accounts, saved connections and deployment records",
		Paths:  []string{dataDir},
		Suggest: backupSuggestion{
			Name:    "Dashboard data",
			Sources: []string{dataDir},
			// The key a kept uninstall leaves beside the data must not travel
			// with an archive of that data.
			Excludes: []string{filepath.Join(dataDir, "staging"), filepath.Join(dataDir, "deployment-workspaces"),
				filepath.Join(dataDir, selfupdate.PreUpdateDir), filepath.Join(dataDir, uninstall.KeptEnv)},
			SQLitePaths: snapshots,
		},
	})

	if s.Cfg.NginxDir != "" {
		if st, err := os.Stat(s.Cfg.NginxDir); err != nil && !os.IsNotExist(err) {
			report.Unavailable["nginx"] = "The Nginx configuration directory could not be checked."
		} else if err == nil && st.IsDir() {
			dir := filepath.Clean(s.Cfg.NginxDir)
			add(backupResource{Kind: "proxy", ID: "nginx", Name: "Nginx configuration", Detail: dir,
				Paths: []string{dir}, Suggest: backupSuggestion{Sources: []string{dir}}})
		}
	}
	if s.Cfg.CaddyFile != "" {
		if st, err := os.Stat(s.Cfg.CaddyFile); err != nil && !os.IsNotExist(err) {
			report.Unavailable["caddy"] = "The Caddy configuration could not be checked."
		} else if err == nil && !st.IsDir() {
			dir := filepath.Dir(filepath.Clean(s.Cfg.CaddyFile))
			add(backupResource{Kind: "proxy", ID: "caddy", Name: "Caddy configuration", Detail: dir,
				Paths: []string{dir}, Suggest: backupSuggestion{Sources: []string{dir}}})
		}
	}

	if volumes, err := s.modules.docker.ListVolumesWithUsers(ctx); err != nil {
		report.Unavailable["docker"] = dockerUnavailableReason(err)
	} else {
		for _, v := range volumes {
			if res, ok := volumeBackupResource(v); ok {
				add(res)
			}
		}
		// The dashboard's own containers are never offered for a pause: the
		// backend cannot resume itself, and a paused proxy takes the
		// dashboard offline for the archive step.
		own, ownErr := s.dashboardsOwnContainers(ctx)
		if ownErr != nil {
			report.Unavailable["containers"] = "Container ownership could not be checked. No pauses are suggested."
		}
		withoutOwn := func(names []string) []string {
			if ownErr != nil {
				return nil
			}
			var out []string
			for _, name := range names {
				if _, isOwn := own(name); !isOwn {
					out = append(out, name)
				}
			}
			return out
		}
		for i := range report.Resources {
			if report.Resources[i].Kind == "volume" {
				report.Resources[i].Suggest.PauseContainers = withoutOwn(report.Resources[i].Suggest.PauseContainers)
			}
		}
		if stacks, err := s.modules.docker.ListStacks(ctx, s.Cfg.ComposeRoots); err != nil {
			report.Unavailable["stacks"] = "Compose projects could not be listed."
		} else {
			for _, st := range stacks {
				if !filepath.IsAbs(st.WorkingDir) {
					continue
				}
				var running []string
				for _, svc := range st.Services {
					if svc.State == "running" && svc.Container != "" {
						running = append(running, svc.Container)
					}
				}
				add(backupResource{
					Kind: "stack", ID: st.Name, Name: st.Name, Detail: st.Summary,
					Paths: []string{st.WorkingDir},
					Suggest: backupSuggestion{
						Name: "Stack " + st.Name, Sources: []string{st.WorkingDir}, PauseContainers: withoutOwn(running),
					},
				})
			}
		}
	}

	if projects, err := s.modules.deployStore.List(ctx); err != nil {
		report.Unavailable["deployments"] = "Deployment projects could not be listed."
	} else {
		for _, p := range projects {
			if p.ArchivedAt != nil || !filepath.IsAbs(p.RepoPath) {
				continue
			}
			add(backupResource{
				Kind: "deployment", ID: p.Name, Name: p.Name, Detail: p.RepoPath, ProjectID: p.ID,
				Paths:   []string{p.RepoPath},
				Suggest: backupSuggestion{Name: "Deployment " + p.Name, Sources: []string{p.RepoPath}},
			})
		}
	}

	if s.modules.git.Available() {
		if repos, err := s.modules.git.Discover(ctx); err != nil {
			report.Unavailable["git"] = "Repositories could not be listed."
		} else {
			for _, repo := range repos {
				add(backupResource{
					Kind: "repository", ID: repo.Path, Name: repo.Name, Detail: repo.Path,
					Paths:   []string{repo.Path},
					Suggest: backupSuggestion{Name: "Repository " + repo.Name, Sources: []string{repo.Path}},
				})
			}
		}
	} else {
		report.Unavailable["git"] = "git is not installed on this host"
	}

	if connections, err := s.allConnections(ctx); err == nil {
		for _, conn := range connections {
			// A connection to a server rather than to one database has
			// nothing a dump could take, and Backups nothing to offer for it.
			if conn.Broken {
				report.Unavailable["databases"] = "Some saved database connections could not be read. Review them in Databases."
				continue
			}
			if backups.DumpNeedsDatabase(string(conn.Driver)) && conn.Database == "" {
				continue
			}
			res := backupResource{
				Kind: "database", ID: conn.Name, Name: conn.Name,
				Detail:       string(conn.Driver) + " · " + firstNonEmpty(conn.Database, conn.Host),
				ConnectionID: conn.ID, dbSource: backupDatabaseSource(conn),
				Suggest: backupSuggestion{Name: "Database " + conn.Name, DatabaseDumps: []int64{conn.ID}},
			}
			// A SQLite connection is also a file, and a job that snapshots
			// that file protects it as well as a dump would.
			if conn.Driver == dbx.DriverSQLite && filepath.IsAbs(conn.Database) {
				res.Paths = []string{conn.Database}
			}
			add(res)
		}
	} else {
		report.Unavailable["databases"] = "Saved database connections could not be read."
	}

	if err := readBackupCoverage(ctx, s.modules.backupStore, report.Resources, jobs, time.Now()); err != nil {
		return backupResourceReport{}, err
	}
	sortBackupResources(report.Resources)
	return report, nil
}

// sortBackupResources puts what needs attention first, then by kind and name, so
// what needs doing is at the top of the list. A volume kept elsewhere needs
// nothing done here, and sorts with what is protected.
func sortBackupResources(resources []backupResource) {
	needs := func(res backupResource) bool { return !res.Protected && res.Elsewhere == "" }
	sort.SliceStable(resources, func(i, j int) bool {
		a, b := resources[i], resources[j]
		if needs(a) != needs(b) {
			return needs(a)
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		return a.Name < b.Name
	})
}

// volumeBackupResource is a Docker volume as the coverage report lists it.
// A job takes its files from where they are at every moment: a plain
// volume's mountpoint, or the folder a bind volume binds (`DataPath`), which a
// job covering that folder or a parent of it protects, and which a restore
// puts back as a folder. A volume whose files no folder here holds at every
// moment (a share, memory, another driver's) is listed with where they are
// kept instead, and no job: its mountpoint is empty whenever no container
// uses it. A plain volume with no mountpoint is not listed.
func volumeBackupResource(v dockerx.VolumeDetail) (backupResource, bool) {
	folder := v.DataPath
	if !filepath.IsAbs(folder) {
		folder = ""
	}
	if folder == "" && v.Elsewhere == "" {
		return backupResource{}, false
	}
	var users, running []string
	for _, u := range v.UsedBy {
		users = append(users, u.Name)
		if u.State == "running" {
			running = append(running, u.Name)
		}
	}
	detail := "Not mounted by any container"
	if len(users) > 0 {
		detail = "Mounted by " + strings.Join(users, ", ")
	}
	res := backupResource{Kind: "volume", ID: v.Name, Name: v.Name, Detail: detail}
	if filepath.IsAbs(v.Mountpoint) && filepath.Clean(v.Mountpoint) != folder {
		res.mountpoint = filepath.Clean(v.Mountpoint)
	}
	if folder == "" {
		res.Elsewhere = v.Elsewhere
		return res, true
	}
	res.Paths = []string{folder}
	res.Suggest = backupSuggestion{
		Name: "Volume " + v.Name, Sources: []string{folder}, PauseContainers: running,
	}
	return res, true
}

// coverResource finds the jobs configured for a resource. A SQLite file,
// including one explicitly snapshotted, must still be inside the sources and
// reachable through the exclusions along the walk.
func coverResource(res *backupResource, jobs []*backups.Job) {
	for _, job := range jobs {
		if job.Imported {
			continue // The paths and connection ids belong to another server.
		}
		c := backupCoverer{JobID: job.ID, JobName: job.Name, Enabled: job.Enabled}
		dump := res.ConnectionID != 0 && slices.Contains(job.DatabaseDumps, res.ConnectionID)
		if !dump && !jobTakesPaths(job, res.Paths) {
			if res.mountpoint != "" && anySourceCovers(job.Sources, res.mountpoint) {
				res.EmptyBy = append(res.EmptyBy, c)
			}
			continue
		}
		c.job = job
		if res.Kind == "dashboard" {
			c.dashboard = &backups.DashboardCoverage{Snapshots: res.Suggest.SQLitePaths, Excludes: res.Suggest.Excludes}
		}
		c.Manual = job.Schedule == ""
		if dump {
			c.dumpID = res.ConnectionID
		}
		res.CoveredBy = append(res.CoveredBy, c)
		res.Configured = res.Configured || job.Enabled || c.Manual
	}
}

func jobTakesPaths(job *backups.Job, paths []string) bool {
	for _, path := range paths {
		if !backups.Covers(job.Sources, job.Excludes, path) {
			return false
		}
	}
	return len(paths) > 0
}

func readBackupCoverage(ctx context.Context, store *backups.Store, resources []backupResource, jobs []*backups.Job, now time.Time) error {
	var requests []backups.CoverageRequest
	for i := range resources {
		res := &resources[i]
		// Resolve bind volumes just like a job source. A parent directory
		// archive takes the symlink itself without following it to the data.
		match := *res
		if res.Kind == "volume" && len(res.Paths) > 0 {
			path, err := store.ResolveSource(res.Paths[0])
			if err != nil {
				continue
			}
			match.Paths = []string{path}
		}
		coverResource(&match, jobs)
		res.Configured, res.CoveredBy, res.EmptyBy = match.Configured, match.CoveredBy, match.EmptyBy
		for j := range res.CoveredBy {
			c := &res.CoveredBy[j]
			if c.job.Stored.Runs > 0 {
				requests = append(requests, backups.CoverageRequest{
					Job: c.job, Paths: match.Paths, Dashboard: c.dashboard, ConnectionID: c.dumpID, SourceDigest: res.dbSource, Evidence: &c.CoverageEvidence,
				})
			}
		}
	}
	if err := store.ReadCoverage(ctx, requests); err != nil {
		return err
	}
	for i := range resources {
		res := &resources[i]
		for j := range res.CoveredBy {
			c := &res.CoveredBy[j]
			c.State = c.state(now)
		}
		// A current schedule wins over one in trouble, then manual and
		// paused jobs. The selected job owns the link, the time and the test.
		sort.SliceStable(res.CoveredBy, func(i, j int) bool {
			a, b := res.CoveredBy[i], res.CoveredBy[j]
			if a.rank() != b.rank() {
				return a.rank() < b.rank()
			}
			if a.LastBackupAt != nil && b.LastBackupAt != nil && !a.LastBackupAt.Equal(*b.LastBackupAt) {
				return a.LastBackupAt.After(*b.LastBackupAt)
			}
			if a.LastBackupAt == nil || b.LastBackupAt == nil {
				return a.LastBackupAt != nil
			}
			return a.RestoreVerified && !b.RestoreVerified
		})
		if len(res.CoveredBy) > 0 {
			first := res.CoveredBy[0]
			res.Protected = first.current()
			if first.Enabled {
				res.LastBackupAt = first.LastBackupAt
			}
		}
	}
	return nil
}

func (c backupCoverer) current() bool {
	return c.State == "backed_up" || c.State == "verified"
}

func (c backupCoverer) rank() int {
	switch {
	case c.Manual:
		return 3
	case !c.Enabled:
		return 4
	case c.current():
		return 0
	case c.State == "failed" || c.State == "restore_failed" || c.State == "overdue":
		return 1
	default:
		return 2
	}
}

func (c backupCoverer) state(now time.Time) string {
	last := c.job.LastRun
	switch {
	case !c.Enabled && !c.Manual:
		return "paused"
	case last != nil && !last.Imported && last.Status == backups.StatusFailed:
		return "failed"
	case c.RestoreFailed:
		return "restore_failed"
	case c.Manual:
		return "manual"
	case c.dashboard != nil && !c.dashboard.MatchesJob(c.job):
		return "filtered"
	case c.dashboard == nil && len(c.job.Excludes) > 0 && c.dumpID == 0:
		return "filtered"
	}
	// An edit can add a resource to a job that has been running for years.
	// Only date the first missed run from creation when the job has never
	// succeeded. A success for something else gives no such clock.
	anchor := c.LastBackupAt
	if anchor == nil && c.job.LastSuccessAt == nil {
		anchor = &c.job.CreatedAt
	}
	if anchor != nil {
		due, ok := backups.NextScheduled(c.job.Schedule, *anchor)
		if !ok {
			return "invalid_schedule"
		}
		// An @every timer counts from installation. A manual backup does
		// not move its next firing or forgive a subsequent missed dispatch.
		if now.After(due) || c.job.LastFired.After(*anchor) {
			if last != nil && last.Status == backups.StatusRunning {
				return "running"
			}
			return "overdue"
		}
	}
	switch {
	case c.job.NextRun == nil:
		return "schedule_pending"
	case c.LastBackupAt == nil:
		return "configured"
	case c.RestoreVerified:
		return "verified"
	default:
		return "backed_up"
	}
}

func anySourceCovers(sources []string, wanted string) bool {
	wanted = filepath.Clean(wanted)
	for _, source := range sources {
		relative, err := filepath.Rel(filepath.Clean(source), wanted)
		if err == nil && relative != ".." && !strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

func dockerUnavailableReason(err error) string {
	if errors.Is(err, dockerx.ErrUnavailable) {
		return "The Docker daemon is not reachable from this dashboard."
	}
	return err.Error()
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
}
