package api

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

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

// backupContainerPauser is the Docker owner's side of a job's paused
// containers: a pause and an unpause by name or id, nothing else. Backups
// decides when; Docker decides how.
type backupContainerPauser struct {
	docker *dockerx.Client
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

// PauseContainer never pauses one of the dashboard's own containers, which a
// job saved before the save refused them can still name: the run leaves it
// running (backups.ErrOwnContainer). A Docker that cannot be listed refuses,
// as the pause itself would.
func (p *backupContainerPauser) PauseContainer(ctx context.Context, nameOrID string) error {
	if p.own != nil {
		own, err := p.own(ctx)
		if err != nil {
			return err
		}
		if _, isOwn := own(nameOrID); isOwn {
			return backups.ErrOwnContainer
		}
	}
	return p.docker.Lifecycle(ctx, nameOrID, dockerx.ActionPause, nil)
}

func (p *backupContainerPauser) UnpauseContainer(ctx context.Context, nameOrID string) error {
	return p.docker.Lifecycle(ctx, nameOrID, dockerx.ActionUnpause, nil)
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
	// Protected means an enabled job covers it — every path of it, or its
	// native dump. A paused job is listed under coveredBy but does not count.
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
func (s *Server) backupResources(ctx context.Context, all []*backups.Job) backupResourceReport {
	report := backupResourceReport{Resources: []backupResource{}, Unavailable: map[string]string{}, TimeZone: backups.ScheduleTimeZone()}
	// An imported job's sources are paths on the server it came from; that
	// one of them is also a path here protects nothing here.
	jobs := make([]*backups.Job, 0, len(all))
	for _, job := range all {
		if !job.Imported {
			jobs = append(jobs, job)
		}
	}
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
		if st, err := os.Stat(s.Cfg.NginxDir); err == nil && st.IsDir() {
			dir := filepath.Clean(s.Cfg.NginxDir)
			add(backupResource{Kind: "proxy", ID: "nginx", Name: "Nginx configuration", Detail: dir,
				Paths: []string{dir}, Suggest: backupSuggestion{Sources: []string{dir}}})
		}
	}
	if s.Cfg.CaddyFile != "" {
		if st, err := os.Stat(s.Cfg.CaddyFile); err == nil && !st.IsDir() {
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
		own := func(string) (string, bool) { return "", false }
		if answer, err := s.dashboardsOwnContainers(ctx); err == nil {
			own = answer
		}
		withoutOwn := func(names []string) []string {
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
		if stacks, err := s.modules.docker.ListStacks(ctx, s.Cfg.ComposeRoots); err == nil {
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

	if projects, err := s.modules.deployStore.List(ctx); err == nil {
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
		if repos, err := s.modules.git.Discover(ctx); err == nil {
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

	if rows, err := s.Store.DB.QueryContext(ctx, `SELECT id FROM db_connections ORDER BY name`); err == nil {
		var ids []int64
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err == nil {
				ids = append(ids, id)
			}
		}
		rows.Close()
		for _, id := range ids {
			conn, dsn, err := s.dbConnRow(ctx, id)
			if err != nil {
				continue
			}
			// A connection to a server rather than to one database has
			// nothing a dump could take, and Backups nothing to offer for it.
			if backups.DumpNeedsDatabase(string(conn.Driver)) && connectionDatabase(conn, dsn) == "" {
				continue
			}
			res := backupResource{
				Kind: "database", ID: conn.Name, Name: conn.Name,
				Detail:       string(conn.Driver) + " · " + firstNonEmpty(conn.Database, conn.Host),
				ConnectionID: conn.ID,
				Suggest:      backupSuggestion{Name: "Database " + conn.Name, DatabaseDumps: []int64{conn.ID}},
			}
			// A SQLite connection is also a file, and a job that snapshots
			// that file protects it as well as a dump would.
			if conn.Driver == dbx.DriverSQLite {
				if info, err := dbx.ParseDSN(conn.Driver, dsn); err == nil && filepath.IsAbs(info.Database) {
					res.Paths = []string{info.Database}
				}
			}
			add(res)
		}
	}

	for i := range report.Resources {
		coverResource(&report.Resources[i], jobs)
	}
	sortBackupResources(report.Resources)
	return report
}

// sortBackupResources puts what needs a job first, then by kind and name, so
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

// coverResource decides which jobs protect a resource. A file resource is
// covered when every one of its paths sits under a job source and none of
// the job's exclusions leaves it out; a database
// when a job dumps it natively, or, for SQLite, snapshots or archives its
// file.
func coverResource(res *backupResource, jobs []*backups.Job) {
	for _, job := range jobs {
		covers := false
		if res.ConnectionID != 0 {
			for _, id := range job.DatabaseDumps {
				if id == res.ConnectionID {
					covers = true
				}
			}
			if !covers && len(res.Paths) > 0 {
				for _, p := range job.SQLitePaths {
					if filepath.Clean(p) == filepath.Clean(res.Paths[0]) {
						covers = true
					}
				}
			}
		}
		if !covers && len(res.Paths) > 0 {
			// What the job's exclusions leave out it does not cover, the
			// way its run passes over it.
			covers = true
			for _, p := range res.Paths {
				if !backups.Covers(job.Sources, job.Excludes, p) {
					covers = false
					break
				}
			}
		}
		if !covers {
			if res.mountpoint != "" && anySourceCovers(job.Sources, res.mountpoint) {
				res.EmptyBy = append(res.EmptyBy, backupCoverer{JobID: job.ID, JobName: job.Name, Enabled: job.Enabled})
			}
			continue
		}
		res.CoveredBy = append(res.CoveredBy, backupCoverer{JobID: job.ID, JobName: job.Name, Enabled: job.Enabled})
		if job.Enabled {
			res.Protected = true
		}
		if job.LastSuccessAt != nil && (res.LastBackupAt == nil || job.LastSuccessAt.After(*res.LastBackupAt)) {
			at := *job.LastSuccessAt
			res.LastBackupAt = &at
		}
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
