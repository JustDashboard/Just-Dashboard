package dockerx

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

// Compose stacks are discovered from the labels the compose plugin writes onto
// every container it creates, so a stack is visible whether or not its project
// directory is somewhere we were told to look.
const (
	labelProject    = "com.docker.compose.project"
	labelService    = "com.docker.compose.service"
	labelWorkingDir = "com.docker.compose.project.working_dir"
	labelConfigFile = "com.docker.compose.project.config_files"
	// labelEnvironmentFile lists the files given as --env-file, comma
	// separated; empty when compose read the project folder's .env.
	labelEnvironmentFile = "com.docker.compose.project.environment_file"
	// labelConfigHash is compose's hash of the service's configuration when
	// the container was made, and labelImageDigest the id of the image it was
	// made from: the two things `up` compares to decide on a recreate.
	labelConfigHash  = "com.docker.compose.config-hash"
	labelImageDigest = "com.docker.compose.image"
)

type ComposeService struct {
	Name      string `json:"name"`
	Container string `json:"container"`
	State     string `json:"state"`
	Status    string `json:"status"`
	Image     string `json:"image"`
	// Health and Ports are carried so a stack card can answer "is it working"
	// and "where do I reach it" without opening every container in turn —
	// which is the whole reason somebody looks at a stack rather than at the
	// container table.
	Health string `json:"health,omitempty"`
	Ports  []Port `json:"ports"`
	// Missing marks a service the compose file declares that has no container
	// at all. Nothing else in Docker will ever mention it: `docker ps` cannot
	// list what does not exist, so a service that failed to create is
	// indistinguishable from one that was never written down.
	Missing bool `json:"missing,omitempty"`
	// Finished is a container that exited 0 with nobody asking it to: a job
	// that ran and is done (SettleFinishedJobs), which a stack's state
	// counts as done rather than down. Sent, so the list's line under the
	// state and its strip say finished of it where they said it was down.
	Finished bool `json:"finished,omitempty"`

	// configHash and imageDigest are the container's labelConfigHash and
	// labelImageDigest, read by the deploy preview and never sent.
	configHash  string
	imageDigest string
}

type ComposeStack struct {
	Name        string           `json:"name"`
	WorkingDir  string           `json:"workingDir"`
	ConfigFiles []string         `json:"configFiles"`
	Services    []ComposeService `json:"services"`
	Running     int              `json:"running"`
	// Total is how many services the compose file declares — not how many
	// containers exist. Those are different questions, and answering the
	// second while labelling it the first is what produced "0/0 up" for a
	// stack that had never been deployed and "1/1 up" for one whose second
	// service had failed to create.
	Total   int  `json:"total"`
	Managed bool `json:"managed"`

	// Declared is the service list from the compose file, and DeclaredSource
	// says where it came from: "compose" is `docker compose config`, which
	// resolves includes, profiles and variables; "file" is a direct read of
	// the YAML, which is what a polling list can afford and does not resolve
	// any of that; "" means no file was reachable. The distinction is on the
	// wire because a count that might be wrong should say so.
	Declared       []string `json:"declared"`
	DeclaredSource string   `json:"declaredSource,omitempty"`

	// Containers is how many containers Docker holds for this project,
	// running or not. Deployed is whether that number is above zero — the
	// difference between "a compose file exists" and "this is a thing on the
	// server", which the overview and the stacks page used to count
	// differently and report as two different stack totals.
	Containers int  `json:"containers"`
	Deployed   bool `json:"deployed"`

	// Orphans are running containers labelled with this project that the
	// compose file does not declare. They are what a renamed or removed
	// service leaves behind, and nothing in Docker will ever mention them
	// again.
	Orphans []string `json:"orphans"`

	// State is the word, Summary the sentence. Both are computed here so
	// every surface that shows a stack says the same thing about it.
	State   StackState `json:"state"`
	Summary string     `json:"summary"`

	// Own says the stack is the dashboard's own, as the server decides it
	// (api's dashboardsOwnProjects), which refuses its compose verbs and its
	// file's save: the pages withhold them on this word too, which also
	// knows a dashboard found only by the data directory it mounts. Only the
	// list and detail reads set it.
	Own bool `json:"own,omitempty"`
	// NamedInFile is the name the folder's own compose file (or its .env)
	// gives the project, where the stack runs under another one (`-p`) and
	// its folder was folded into it (runningFrom): `docker compose up` in the
	// folder without that flag starts a second copy under this name.
	NamedInFile string `json:"namedInFile,omitempty"`

	// How compose was run for this stack, for StackProject and never sent:
	// recordedFiles says ConfigFiles came from the containers' labels rather
	// than from discovery, envFiles are the labels' --env-file list, and
	// declaredName is the name a stack found only on disk gives itself in its
	// file or its folder's .env.
	recordedFiles bool
	envFiles      []string
	declaredName  string
}

// ListStacks groups running containers by compose project and then folds in
// any compose file found on disk under the configured roots, so a stack that
// is fully stopped still appears and can be brought up.
func (c *Client) ListStacks(ctx context.Context, roots []string) ([]ComposeStack, error) {
	// The general container listing rather than a filtered one of its own:
	// it already resolves health and uptime for everything running, which a
	// stack card needs and which a second query would have to inspect for all
	// over again.
	items, err := c.ListContainers(ctx, true)
	if err != nil {
		return nil, err
	}
	return StacksOf(items, roots), nil
}

// StacksOf is ListStacks over a listing the caller already has.
func StacksOf(items []Container, roots []string) []ComposeStack {
	stacks := map[string]*ComposeStack{}
	for _, it := range items {
		project := it.Labels[labelProject]
		if project == "" {
			continue
		}
		st, ok := stacks[project]
		if !ok {
			st = &ComposeStack{
				Name:        project,
				WorkingDir:  it.Labels[labelWorkingDir],
				ConfigFiles: splitConfigFiles(it.Labels[labelConfigFile]),
				Services:    []ComposeService{},
				envFiles:    splitConfigFiles(it.Labels[labelEnvironmentFile]),
			}
			st.recordedFiles = len(st.ConfigFiles) > 0
			stacks[project] = st
		}
		name := it.Labels[labelService]
		if name == "" {
			name = it.Name
		}
		ports := it.Ports
		if ports == nil {
			ports = []Port{}
		}
		st.Services = append(st.Services, ComposeService{
			Name:      name,
			Container: it.ID,
			State:     it.State,
			Status:    it.Status,
			Image:     it.Image,
			Health:    it.Health,
			Ports:     ports,

			configHash:  it.Labels[labelConfigHash],
			imageDigest: it.Labels[labelImageDigest],
		})
		st.Containers++
		if it.State == "running" {
			st.Running++
		}
	}
	// Built once, for the first folder that asks: the running projects'
	// folders and files with their symlinks resolved, rather than resolved
	// again for every folder found.
	var running *runningFolders
	for _, found := range discoverComposeFiles(roots) {
		// The files compose would read there, so the name and the services
		// come from what a deploy runs; the file discovery saw when they
		// cannot be listed.
		files, err := defaultComposeFiles(found.dir)
		if err != nil {
			files = []string{found.file}
		}
		for i, file := range files {
			if !filepath.IsAbs(file) {
				files[i] = filepath.Join(found.dir, file)
			}
		}
		// Named as compose names the project there, so a folder whose file
		// says which running project it is folds into it.
		name, declared, _ := diskProjectName(found.dir, files)
		if st, ok := stacks[name]; ok {
			if st.WorkingDir == "" {
				st.WorkingDir = found.dir
				running.add(st)
			}
			if len(st.ConfigFiles) == 0 {
				st.ConfigFiles = files
			}
			continue
		}
		if running == nil {
			running = indexRunningFolders(stacks)
		}
		if from := running.from(found.dir, files); len(from) > 0 {
			for _, st := range from {
				if declared && name != st.Name {
					st.NamedInFile = name
				}
			}
			continue
		}
		st := &ComposeStack{
			Name:        name,
			WorkingDir:  found.dir,
			ConfigFiles: files,
			Services:    []ComposeService{},
		}
		if declared {
			st.declaredName = name
		}
		stacks[name] = st
	}
	out := make([]ComposeStack, 0, len(stacks))
	for _, st := range stacks {
		sort.Slice(st.Services, func(i, j int) bool { return st.Services[i].Name < st.Services[j].Name })
		// Only a stack whose compose file we can locate can be acted on;
		// the UI greys out up/down for the rest instead of failing later.
		st.Managed = st.WorkingDir != "" && dirExists(st.WorkingDir)
		resolveStackShape(st)
		out = append(out, *st)
	}
	// Running stacks first, then stopped ones, then compose files that have
	// never been up. Alphabetical alone put a directory of leftover test
	// compose files ahead of the services actually carrying traffic, purely
	// because of where their names fell — and the first screenful is the one
	// an operator reads when something is wrong.
	sort.Slice(out, func(i, j int) bool {
		if a, b := stackRank(out[i]), stackRank(out[j]); a != b {
			return a < b
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// runningFolders are the folders and files the projects Docker holds
// containers for were started from, each resolved once (sameFolderPath) for
// every folder discovery finds on one list.
type runningFolders struct {
	byFolder map[string][]runningFolder
}

type runningFolder struct {
	stack *ComposeStack
	// files are the files its containers record, resolved; nil where they
	// record none, which any of the folder's files then matches.
	files map[string]bool
}

func indexRunningFolders(stacks map[string]*ComposeStack) *runningFolders {
	index := &runningFolders{byFolder: map[string][]runningFolder{}}
	for _, st := range stacks {
		index.add(st)
	}
	return index
}

// add indexes a project with containers and a folder; one is added again
// only when its folder is first learnt, so nothing is indexed twice.
func (r *runningFolders) add(st *ComposeStack) {
	if r == nil || st.Containers == 0 || st.WorkingDir == "" {
		return
	}
	entry := runningFolder{stack: st}
	if st.recordedFiles {
		entry.files = map[string]bool{}
		for _, file := range st.ConfigFiles {
			if !filepath.IsAbs(file) {
				file = filepath.Join(st.WorkingDir, file)
			}
			entry.files[sameFolderPath(file)] = true
		}
	}
	folder := sameFolderPath(st.WorkingDir)
	r.byFolder[folder] = append(r.byFolder[folder], entry)
}

// from are the projects Docker holds containers for that were started from
// this folder's own files under a name of their own (`docker compose -p shop
// up` in shop-prod), or none. Their containers record the folder and the
// files, so the folder is that project and not a second stack beside it,
// which would list as never deployed and deploy as a new project into a
// second copy of every container. A project the folder ran from other files
// only (`-f other.yaml`) leaves the folder's own file a stack of its own.
func (r *runningFolders) from(dir string, files []string) []*ComposeStack {
	candidates := r.byFolder[sameFolderPath(dir)]
	if len(candidates) == 0 {
		return nil
	}
	own := map[string]bool{}
	for _, file := range files {
		own[sameFolderPath(file)] = true
	}
	var out []*ComposeStack
	for _, candidate := range candidates {
		if candidate.files == nil {
			out = append(out, candidate.stack)
			continue
		}
		for file := range own {
			if candidate.files[file] {
				out = append(out, candidate.stack)
				break
			}
		}
	}
	return out
}

// evalSymlinks is filepath.EvalSymlinks, a variable so a test can count
// what a list resolves.
var evalSymlinks = filepath.EvalSymlinks

// sameFolderPath is a path as runningFolders compares it: cleaned, and
// through its symlinks where they resolve, as a label records the path
// compose was given and discovery the one it walked to.
func sameFolderPath(path string) string {
	path = filepath.Clean(path)
	if resolved, err := evalSymlinks(path); err == nil {
		return resolved
	}
	return path
}

// stackRank orders a stack by how much it is currently doing.
func stackRank(st ComposeStack) int {
	switch {
	case st.Running > 0:
		return 0
	case st.Containers > 0:
		return 1
	default:
		return 2
	}
}

// resolveStackShape fills in what a stack *should* consist of, then says what
// it is doing.
//
// Reading the compose file directly rather than asking compose: this runs for
// every stack on a list that polls every fifteen seconds, and `docker compose
// config` is a subprocess each time. Administrator stack detail requests may
// replace this with Compose's resolved answer; other accounts keep the static
// list without evaluating includes or the backend environment. DeclaredSource
// records that distinction.
func resolveStackShape(st *ComposeStack) {
	if len(st.ConfigFiles) > 0 {
		if declared := declaredServicesFromFile(st.ConfigFiles); len(declared) > 0 {
			st.Declared = declared
			st.DeclaredSource = "file"
		}
	}
	if st.Declared == nil {
		st.Declared = []string{}
	}
	st.Orphans = orphanServices(st)
	st.Deployed = st.Containers > 0
	st.Total = len(st.Declared)
	if st.Total == 0 {
		// No file to count from. Reporting the container count as the total
		// would be claiming the file declares exactly what happens to be
		// running, which is precisely what was wrong before.
		st.Total = st.Containers
	}
	// A service the file declares with no container is invisible in Docker:
	// `docker ps` cannot list what does not exist, so a service that failed to
	// create looks the same as one that was never written down.
	present := map[string]bool{}
	for _, svc := range st.Services {
		present[svc.Name] = true
	}
	for _, name := range st.Declared {
		if !present[name] {
			st.Services = append(st.Services, ComposeService{Name: name, Missing: true, Ports: []Port{}})
		}
	}
	sort.Slice(st.Services, func(i, j int) bool { return st.Services[i].Name < st.Services[j].Name })
	st.State, st.Summary = describeStack(st)
}

// orphanServices names running containers the compose file does not declare.
func orphanServices(st *ComposeStack) []string {
	if len(st.Declared) == 0 {
		return []string{}
	}
	declared := map[string]bool{}
	for _, name := range st.Declared {
		declared[name] = true
	}
	out := []string{}
	for _, svc := range st.Services {
		if !svc.Missing && !declared[svc.Name] {
			out = append(out, svc.Name)
		}
	}
	sort.Strings(out)
	return out
}

func splitConfigFiles(v string) []string {
	if v == "" {
		return []string{}
	}
	return strings.Split(v, ",")
}

func dirExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && st.IsDir()
}

type composeFile struct{ dir, file string }

var composeNames = []string{
	"docker-compose.yml", "docker-compose.yaml", "compose.yml", "compose.yaml",
}

// discoverComposeFiles walks the configured roots shallowly. A full-depth walk
// of /home on a busy server is slow and would surface vendored fixtures, so
// the search stops three levels down.
func discoverComposeFiles(roots []string) []composeFile {
	found := []composeFile{}
	seen := map[string]bool{}
	for _, root := range roots {
		base := strings.Count(filepath.Clean(root), string(os.PathSeparator))
		filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			if d.IsDir() {
				name := d.Name()
				if name == "node_modules" || name == ".git" || name == "vendor" {
					return filepath.SkipDir
				}
				if strings.Count(filepath.Clean(path), string(os.PathSeparator))-base > 3 {
					return filepath.SkipDir
				}
				return nil
			}
			for _, want := range composeNames {
				if d.Name() == want {
					dir := filepath.Dir(path)
					if !seen[dir] {
						seen[dir] = true
						found = append(found, composeFile{dir: dir, file: path})
					}
				}
			}
			return nil
		})
	}
	return found
}

type ComposeAction string

const (
	ComposeUp      ComposeAction = "up"
	ComposeDown    ComposeAction = "down"
	ComposeRestart ComposeAction = "restart"
	ComposePull    ComposeAction = "pull"
	ComposeStop    ComposeAction = "stop"
	ComposeStart   ComposeAction = "start"
)

type ComposeResult struct {
	Action   ComposeAction `json:"action"`
	Stack    string        `json:"stack"`
	ExitCode int           `json:"exitCode"`
	Output   string        `json:"output"`
	Duration string        `json:"duration"`
}

// RunCompose drives the compose plugin. Compose orchestration has no Engine
// API equivalent — the daemon knows nothing about projects — so this is the
// one place the package invokes a binary. The argument vector is built
// explicitly and never passed through a shell, and the project, its folder and
// its files come from the container labels (StackProject) rather than from
// user input.
func (c *Client) RunCompose(ctx context.Context, project ComposeProject, action ComposeAction, service string) (*ComposeResult, error) {
	defer c.forgetDiskUsage()
	defer c.listing.changed()
	base, err := project.composeBase()
	if err != nil {
		return nil, err
	}
	// The streaming runner's steps, so a verb is the same command whichever
	// way it is asked for: this had a table of its own that knew six verbs,
	// and the POST routes for build, update and recreate answered "unknown
	// action" without running anything.
	steps, err := composeSteps(action, service)
	if err != nil {
		return nil, err
	}
	dir := filepath.Clean(project.Dir)

	// The streaming runner's bound too: an update's pull and a build's pull
	// of base images are the same minutes whichever way they were asked for.
	ctx, cancel := context.WithTimeout(ctx, 30*time.Minute)
	defer cancel()

	start := time.Now()
	environment := composeEnvironment("COMPOSE_PROGRESS=plain", "DOCKER_CLI_HINTS=false")
	var buf bytes.Buffer
	code := 0
	for i, step := range steps {
		if i > 0 {
			// Checked again before a later step, as the runner checks: the
			// pull before it may have taken minutes, and the files are the
			// ones on disk now.
			if base, err = project.composeBase(); err != nil {
				code = -1
				break
			}
		}
		code, err = runComposePorts(ctx, dir, base, step.Args, environment, filepath.Join(dir, ".just-dashboard-ports.yml"), func(line LogLine) error { fmt.Fprintln(&buf, line.Text); return nil })
		if err != nil || code != 0 {
			// A failed pull stops an update before it recreates anything,
			// as the streaming runner stops it.
			break
		}
	}
	stack := project.Name
	if stack == "" {
		stack = filepath.Base(dir)
	}
	res := &ComposeResult{Action: action, Stack: stack, Output: buf.String(), Duration: time.Since(start).Round(time.Millisecond).String(), ExitCode: code}
	if err != nil {
		if res.ExitCode == 0 {
			res.ExitCode = -1
		}
		fmt.Fprintln(&buf, err)
		res.Output = buf.String()
	}
	return res, nil
}

// maxComposeRead is the most of a compose file, or the .env beside it, the
// dashboard reads: the editor's own limit.
const maxComposeRead = 8 << 20

// ErrComposeNotRegular and ErrComposeTooLarge refuse what is no compose file
// to read: a device, a pipe or a socket where the file should be, or a file
// past maxComposeRead.
var (
	ErrComposeNotRegular = errors.New("not a regular file")
	ErrComposeTooLarge   = errors.New("larger than a compose file is read")
)

// ReadComposeFile returns a file of a stack's own, read only when it is a
// regular file and no larger than maxComposeRead.
//
// The path comes from a container's labels, which whoever made the container
// wrote. A label naming /dev/zero read without end, and a pipe held the deploy
// that recorded it open for good, so the file is looked at before it is
// opened, opened without waiting for a writer, and read no further than the
// limit. Where the bytes are shown to a reader, the caller reads through
// files.Read instead, which also holds the path to JD_FILE_ROOTS.
func ReadComposeFile(path string) (string, error) {
	if info, err := os.Stat(path); err != nil {
		return "", err
	} else if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%w: %s", ErrComposeNotRegular, path)
	}
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return "", err
	}
	defer file.Close()
	if info, err := file.Stat(); err != nil {
		return "", err
	} else if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%w: %s", ErrComposeNotRegular, path)
	}
	b, err := io.ReadAll(io.LimitReader(file, maxComposeRead+1))
	if err != nil {
		return "", err
	}
	if len(b) > maxComposeRead {
		return "", fmt.Errorf("%w: %s", ErrComposeTooLarge, path)
	}
	return string(b), nil
}
