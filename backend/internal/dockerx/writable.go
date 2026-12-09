package dockerx

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	cerrdefs "github.com/containerd/errdefs"
)

// Where the writable layer went.
//
// "Writable layer: 38.7 GB" is a true sentence that helps nobody. The
// interesting questions are which directory holds it, whether that directory
// looks like data somebody meant to keep, and whether it is backed by anything
// that survives the container being recreated — because a writable layer is
// destroyed by every image update, and 35 GB under /app/data with no volume
// mounted there is a database that will vanish on the next redeploy.
//
// The measurement is honest about how it was taken. Docker has no API for
// "what is inside a container's writable layer, by directory": the daemon can
// report the total and can list the changed *paths*, and neither is a
// breakdown. So this runs `du` inside the container, which means it only works
// on a running container that ships `du`, and says so plainly when it does
// not. The alternative — walking the overlay upperdir from the host — needs
// the daemon's data root to be readable by this process and does not work at
// all for other storage drivers, so it is not attempted rather than half
// attempted.

// WritableLayerReport is the answer, with its own provenance attached.
type WritableLayerReport struct {
	ContainerID string    `json:"containerId"`
	Name        string    `json:"name"`
	MeasuredAt  time.Time `json:"measuredAt,omitzero"`

	// Total is the writable layer as Docker reports it, which is the figure
	// every other screen shows. Accounted is what the breakdown adds up to.
	// They will not match exactly — `du` counts allocated blocks and the
	// daemon counts the diff — and the difference is reported rather than
	// hidden, because two numbers that nearly agree are more trustworthy than
	// one that has been silently reconciled.
	Total     int64 `json:"total"`
	Accounted int64 `json:"accounted"`

	// State is "measured", "unavailable" or "failed". A report that could not
	// be taken is not an empty report.
	State  string `json:"state"`
	Method string `json:"method,omitempty"`
	Reason string `json:"reason,omitempty"`

	Entries []WritableEntry `json:"entries"`
	// Unbacked names the directories holding real data that no volume or bind
	// mount covers — the ones that disappear on recreate. This is the finding
	// the whole feature exists for.
	Unbacked []WritableEntry `json:"unbacked"`
}

// WritableEntry is one directory inside the container.
type WritableEntry struct {
	Path string `json:"path"`
	Size int64  `json:"size"`
	// Mounted is the mount destination covering this path, empty when nothing
	// does. A directory under a mount is not in the writable layer at all and
	// is reported so the operator can see it was considered.
	Mounted string `json:"mounted,omitempty"`
	// Persistent marks a path that looks like it holds data somebody intended
	// to keep, rather than a cache or a log. Inferred from the path, and
	// labelled as inferred everywhere it is shown.
	Persistent bool `json:"persistent"`
	// Kind is "data", "logs", "cache", "temporary" or "other" — a guess from
	// the path, used only to order the list and to word the advice.
	Kind string `json:"kind"`
}

// writableScanTimeout bounds the `du`. A container with millions of small
// files can take minutes to walk, and a request that hangs for minutes is
// indistinguishable from a broken dashboard.
const writableScanTimeout = 90 * time.Second

// writableCacheTTL keeps a breakdown long enough that opening the panel twice
// does not walk the filesystem twice, and short enough that "analyze again"
// after a cleanup means something.
const writableCacheTTL = 10 * time.Minute

type writableEntry struct {
	report *WritableLayerReport
	at     time.Time
}

var (
	writableMu    sync.Mutex
	writableCache = map[string]writableEntry{}
)

// scanRoots are the directories worth measuring. Walking `/` inside a
// container means walking the whole image as well as the writable layer, which
// on a 2 GB image is a minute of work to answer a question about the 40 GB
// that is not the image. These are where containers actually write.
var scanRoots = []string{
	"/app", "/data", "/srv", "/var/lib", "/var/log", "/var/cache",
	"/var/tmp", "/tmp", "/home", "/opt", "/usr/local", "/root", "/mnt",
}

// AnalyzeWritableLayer measures where a container's writable layer went.
func (c *Client) AnalyzeWritableLayer(ctx context.Context, id string, force bool) (*WritableLayerReport, error) {
	if !force {
		writableMu.Lock()
		entry, ok := writableCache[id]
		writableMu.Unlock()
		if ok && time.Since(entry.at) < writableCacheTTL {
			return entry.report, nil
		}
	}
	report, err := c.analyzeWritableLayer(ctx, id)
	if err != nil {
		return nil, err
	}
	writableMu.Lock()
	writableCache[id] = writableEntry{report: report, at: time.Now()}
	writableMu.Unlock()
	return report, nil
}

func (c *Client) analyzeWritableLayer(ctx context.Context, id string) (*WritableLayerReport, error) {
	detail, err := c.Inspect(ctx, id)
	if err != nil {
		return nil, err
	}
	out := &WritableLayerReport{
		ContainerID: detail.ID,
		Name:        detail.Name,
		MeasuredAt:  time.Now().UTC(),
		State:       "unavailable",
		Entries:     []WritableEntry{},
		Unbacked:    []WritableEntry{},
	}
	if du := c.diskUsage(ctx); du != nil {
		for _, ct := range du.Containers {
			if ct.ID == detail.ID {
				out.Total = ct.SizeRw
			}
		}
	}
	if detail.State != "running" {
		out.Reason = "The breakdown is measured by running `du` inside the container, which needs it to be running. Docker reports the total for a stopped container but has no API that says which directory holds it."
		return out, nil
	}

	sizes, method, err := c.measureDirectories(ctx, detail.ID)
	if err != nil {
		out.State = "failed"
		out.Reason = err.Error()
		return out, nil
	}
	out.State = "measured"
	out.Method = method

	for path, size := range sizes {
		entry := WritableEntry{Path: path, Size: size, Kind: classifyPath(path)}
		entry.Persistent = entry.Kind == "data"
		entry.Mounted = coveringMount(detail.keepingMounts(), path)
		out.Entries = append(out.Entries, entry)
		if entry.Mounted == "" {
			out.Accounted += size
		}
	}
	sort.Slice(out.Entries, func(i, j int) bool { return out.Entries[i].Size > out.Entries[j].Size })

	for _, entry := range out.Entries {
		if entry.Mounted == "" && entry.Persistent && entry.Size > 0 {
			out.Unbacked = append(out.Unbacked, entry)
		}
	}
	return out, nil
}

// measureDirectories runs one `du` inside the container.
//
// One invocation, not one per directory: an exec costs a round trip and a
// process, and a container with twelve candidate roots would otherwise pay for
// twelve. `-x` keeps it on the container's own filesystem so a bind-mounted
// host directory is not walked by accident; the paths are a fixed list defined
// in this file and never come from a request, so there is nothing here a
// caller could inject.
func (c *Client) measureDirectories(ctx context.Context, id string) (map[string]int64, string, error) {
	args := append([]string{"du", "-x", "-s", "-k"}, scanRoots...)
	ctx, cancel := context.WithTimeout(ctx, writableScanTimeout)
	defer cancel()

	// A non-zero exit is expected and is not a failure: `du` returns 1 when
	// any of the paths does not exist, which is true of most containers for
	// most of this list, and still prints a line for every path that does.
	_, raw, err := c.ExecCheck(ctx, id, args, writableScanTimeout)
	sizes := parseDu(string(raw))
	if len(sizes) == 0 {
		if err != nil {
			return nil, "", errors.New("`du` could not be run inside this container: " + err.Error() +
				". Minimal images often ship no shell utilities, in which case the breakdown cannot be measured from inside.")
		}
		return nil, "", errors.New("`du` produced nothing readable inside this container")
	}
	return sizes, "`du -x -s -k` run inside the container", nil
}

// parseDu reads `du -k` output: a size in kibibytes, a tab, a path.
func parseDu(out string) map[string]int64 {
	sizes := map[string]int64{}
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		field, path, found := strings.Cut(line, "\t")
		if !found {
			// Some implementations separate with spaces.
			field, path, found = strings.Cut(line, " ")
			if !found {
				continue
			}
			path = strings.TrimSpace(path)
		}
		kb, err := strconv.ParseInt(strings.TrimSpace(field), 10, 64)
		if err != nil || path == "" {
			continue
		}
		if strings.Contains(path, "No such file") || strings.Contains(path, "cannot") {
			continue
		}
		sizes[path] = kb * 1024
	}
	return sizes
}

// coveringMount returns the mount destination that contains a path, if any.
// A directory under a volume is storage that survives; the same directory with
// nothing mounted at it is not.
func coveringMount(mounts []MountPoint, path string) string {
	best := ""
	for _, m := range mounts {
		dest := strings.TrimSuffix(m.Destination, "/")
		if dest == "" {
			continue
		}
		if path == dest || strings.HasPrefix(path, dest+"/") {
			if len(dest) > len(best) {
				best = m.Destination
			}
		}
	}
	return best
}

// classifyPath guesses what a directory is for.
//
// A guess, and treated as one: it decides wording and ordering, never an
// action. /var/log is logs on every image there has ever been; /app/data is
// data on most of them and is a build directory on a few.
func classifyPath(path string) string {
	switch {
	case strings.HasPrefix(path, "/var/log"):
		return "logs"
	case strings.HasPrefix(path, "/var/cache"), strings.Contains(path, "/cache"):
		return "cache"
	case path == "/tmp", strings.HasPrefix(path, "/tmp/"),
		path == "/var/tmp", strings.HasPrefix(path, "/var/tmp/"):
		return "temporary"
	case strings.HasPrefix(path, "/var/lib"), strings.HasPrefix(path, "/data"),
		strings.HasPrefix(path, "/app"), strings.HasPrefix(path, "/srv"),
		strings.HasPrefix(path, "/home"), strings.HasPrefix(path, "/mnt"),
		strings.HasPrefix(path, "/root"):
		return "data"
	default:
		return "other"
	}
}

// MigrationPlan is the guided move from a writable-layer directory to a named
// volume, written out rather than performed.
//
// Deliberately not automatic. The safe version of this needs the service
// stopped, the data copied, the compose file edited and the service started
// again, with a rollback if any step fails — and the copy is of data the
// operator has told us they cannot afford to lose. So the dashboard produces
// the exact plan, the exact commands and the exact compose change, and the
// operator runs it. Everything here is a description; nothing in this file
// executes any of it.
type MigrationPlan struct {
	Container string `json:"container"`
	Service   string `json:"service,omitempty"`
	Stack     string `json:"stack,omitempty"`
	Path      string `json:"path"`
	Size      int64  `json:"size"`
	Volume    string `json:"volume"`

	// Steps are what will happen, in order, in sentences.
	Steps []MigrationStep `json:"steps"`
	// Commands are the same plan as a shell script the operator can read
	// before running. Kept as text rather than executed: see the type comment.
	Commands []string `json:"commands"`
	// ComposePatch is the fragment to add to the compose file, when this
	// container belongs to a stack.
	ComposePatch string `json:"composePatch,omitempty"`
	// Warnings are the things that make this dangerous for this particular
	// container.
	Warnings []string `json:"warnings"`
}

type MigrationStep struct {
	Title  string `json:"title"`
	Detail string `json:"detail"`
	// Reversible says whether this step can be undone if the next one fails.
	Reversible bool `json:"reversible"`
}

// PlanMigration writes the plan for moving one directory onto a named volume.
func (c *Client) PlanMigration(ctx context.Context, id, path string) (*MigrationPlan, error) {
	detail, err := c.Inspect(ctx, id)
	if err != nil {
		return nil, err
	}
	path = migrationPath(path)
	if path == "/" {
		return nil, errors.New("a directory inside the container is required")
	}
	// The plan is text a person pastes into a shell and a compose file, and a
	// directory name is chosen by whatever runs in the container. A line
	// break would end the comment it is quoted in and start a command, and an
	// invisible formatting character (a right-to-left override) would show
	// the person a different path from the one they paste.
	if strings.ContainsFunc(path, unsafeInPlan) {
		return nil, errors.New("a path with a control character or an invisible formatting character in it cannot be written into a plan safely")
	}
	if dest := coveringMount(detail.keepingMounts(), path); dest != "" {
		return nil, errors.New(path + " is already backed by the mount at " + dest)
	}
	stack := migrationStackOf(detail)
	if stack != nil && stack.unsafe() {
		return nil, errors.New("this container's compose labels hold a control character or an invisible formatting character, so its compose command cannot be written into a plan safely")
	}
	if err := c.planableDirectory(ctx, detail.ID, path); err != nil {
		return nil, err
	}

	plan := &MigrationPlan{
		Container: detail.Name,
		Service:   detail.ComposeSvc,
		Stack:     detail.ComposeStack,
		Path:      path,
		Warnings:  []string{},
	}
	// docker volume create says nothing when the volume is already there, so
	// a name in use would pour this folder into someone else's data.
	volume, known := c.freeVolumeName(ctx, SuggestVolumeName(detail.Name, path))
	plan.Volume = volume
	if !known {
		plan.Warnings = append(plan.Warnings,
			"Docker would not say whether a volume called "+volume+" already exists. If it does, choose another name: creating it again changes nothing, and the copy would land on top of what it holds.")
	}
	if report, err := c.AnalyzeWritableLayer(ctx, id, false); err == nil {
		for _, entry := range report.Entries {
			if entry.Path == path {
				plan.Size = entry.Size
			}
		}
	}

	stopped := "The service is down for the length of the copy."
	if plan.Size > 0 {
		stopped += " " + humanBytes(plan.Size) + " has to be copied, and kept once more as an archive, so budget accordingly."
	}
	plan.Steps = []MigrationStep{
		{
			Title:      "Create the volume",
			Detail:     "A new named volume called " + plan.Volume + ". Nothing uses it yet, so this changes nothing that is running.",
			Reversible: true,
		},
		{
			Title:      "Copy the data out while the container is stopped",
			Detail:     "Stopping first is what makes the copy consistent: copying a database that is being written to produces a corrupt copy that looks fine. The folder is saved as " + migrationArchive(plan.Volume) + " in the folder the commands run from, and the volume is filled from that file; the line stops before either if a file of that name is already there, or if the archive cannot be written whole. " + stopped,
			Reversible: true,
		},
		{
			Title:      "Mount the volume at " + path,
			Detail:     "For a compose stack this is an edit to the compose file, so it survives the next deploy. For a standalone container it means recreating it with the mount added.",
			Reversible: true,
		},
		{
			Title:      "Start it and check",
			Detail:     "The service comes back reading from the volume. Its own logs and health check are what say whether the data arrived intact.",
			Reversible: true,
		},
		{
			Title:      "Keep the archive until you are sure",
			Detail:     "Recreating the container removes its writable layer, and the original folder with it — docker compose up does that as soon as the file has changed. So " + migrationArchive(plan.Volume) + " is the copy to keep: do not delete it until the service has been running correctly for long enough to trust.",
			Reversible: false,
		},
	}

	plan.Commands = migrationCommands(detail.Name, plan.Volume, path, stack)
	if plan.Stack != "" {
		plan.ComposePatch = migrationComposePatch(plan.Service, plan.Volume, path)
	}

	if detail.State == "running" {
		plan.Warnings = append(plan.Warnings,
			"This container is running. The copy is only consistent if it is stopped first, and for a database that is not optional — copying live database files produces a copy that mounts and then fails.")
	}
	if plan.Stack != "" {
		plan.Warnings = append(plan.Warnings,
			"This container belongs to the compose stack "+plan.Stack+". Add the volume to the compose file rather than to the container, or the next deploy will undo it.")
	}
	plan.Warnings = append(plan.Warnings,
		"Nothing here has been carried out. These are the steps and the exact commands; run them yourself so you can stop between any two of them.")
	return plan, nil
}

// migrationPath is the folder a plan is asked for, cleaned. A path is taken
// as it was given, spaces included, since the page asks with the very path
// docker diff listed; one given without its leading slash is read from the
// root, as before.
func migrationPath(raw string) string {
	if !strings.HasPrefix(raw, "/") {
		raw = "/" + strings.TrimSpace(raw)
	}
	return path.Clean(raw)
}

// unsafeInPlan is a character a plan's text cannot carry as it is: a control
// character, a line or paragraph separator, or an invisible format character.
func unsafeInPlan(r rune) bool {
	return unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp)
}

// freeVolumeName is the suggested name, or the first of name-2 … name-20 that
// no volume has. known is false when Docker would not say.
func (c *Client) freeVolumeName(ctx context.Context, name string) (string, bool) {
	for i := 1; i <= 20; i++ {
		candidate := name
		if i > 1 {
			candidate = fmt.Sprintf("%s-%d", name, i)
		}
		taken, err := c.VolumeExists(ctx, candidate)
		if err != nil {
			return name, false
		}
		if !taken {
			return candidate, true
		}
	}
	return name, false
}

// migrationArchive is the file the copy keeps beside the volume.
func migrationArchive(volume string) string {
	return volume + ".tar"
}

// migrationComposePatch is the compose change, in the long syntax: the short
// "VOLUME:PATH" reads anything after a second colon in the path as options,
// so "/srv/a: b" became a mount at /srv/a. The volume is the one the commands
// created, so it is external: compose would otherwise make one of its own,
// named after the project and empty, and remove it on "down -v".
func migrationComposePatch(service, volume, target string) string {
	return "services:\n  " + yamlScalar(service) + ":\n    volumes:\n" +
		"      - type: volume\n        source: " + yamlScalar(volume) + "\n        target: " + yamlScalar(target) +
		"\n\nvolumes:\n  " + yamlScalar(volume) + ":\n    external: true\n"
}

// planableDirectory refuses a path the copy could not move: one that is not
// there, or a file, which a volume cannot be mounted over. The script would
// otherwise stop the service and create the volume before its copy failed. A
// symbolic link is judged by where it leads, as the copy's "PATH/." follows
// it; a stat that fails for any other reason leaves the plan to be written.
func (c *Client) planableDirectory(ctx context.Context, id, path string) error {
	cli, err := c.api()
	if err != nil {
		return nil
	}
	stat, err := cli.ContainerStatPath(ctx, id, path)
	switch {
	case cerrdefs.IsNotFound(err):
		return errors.New("there is nothing at " + path + " inside this container")
	case err != nil:
		return nil
	case stat.Mode.IsDir():
		return nil
	case stat.Mode&os.ModeSymlink == 0:
		return errors.New(path + " is a file, and a volume is mounted over a folder")
	}
	// Docker answers a stat through a link to a file with a bare server
	// error, since its "not a directory" has no status of its own.
	if _, err := cli.ContainerStatPath(ctx, id, path+"/."); err != nil {
		if cerrdefs.IsNotFound(err) {
			return errors.New(path + " is a link to nothing inside this container")
		}
		return errors.New(path + " is a link to a file, and a volume is mounted over a folder")
	}
	return nil
}

// migrationStack is the compose project a container was made by, read from
// the labels compose writes: the project's name, the service, the folder it
// was run from, the files it read and the environment files it was given.
type migrationStack struct {
	project, service, workdir string
	files, envFiles           []string
}

// migrationStackOf is the container's compose project, nil for a container
// compose did not make.
func migrationStackOf(detail *ContainerDetail) *migrationStack {
	if detail.ComposeStack == "" {
		return nil
	}
	stack := &migrationStack{project: detail.ComposeStack, service: detail.ComposeSvc, workdir: detail.Labels[labelWorkingDir]}
	for _, file := range splitConfigFiles(detail.Labels[labelConfigFile]) {
		if file = strings.TrimSpace(file); file != "" {
			stack.files = append(stack.files, file)
		}
	}
	for _, file := range splitConfigFiles(detail.Labels[labelEnvironmentFile]) {
		if file = strings.TrimSpace(file); file != "" {
			stack.envFiles = append(stack.envFiles, file)
		}
	}
	return stack
}

// unsafe says a value the compose line carries could not be pasted as it is
// shown (unsafeInPlan).
func (st *migrationStack) unsafe() bool {
	for _, v := range slices.Concat([]string{st.project, st.service, st.workdir}, st.files, st.envFiles) {
		if strings.ContainsFunc(v, unsafeInPlan) {
			return true
		}
	}
	return false
}

// up is the line that starts the service again from its compose file: the
// project by its name, its files by theirs and the environment files it was
// given (`--env-file`), as compose recorded them, so the line finds the
// project however it was started (`-p`, another file name,
// COMPOSE_PROJECT_NAME) and starts it with the values it had. From the
// folder alone, a project started with -p was not found, and compose started
// a second copy of the service under the folder's name; without the
// environment file, compose read the folder's .env and started the service
// with what that said instead. It runs from the folder too, where compose
// reads .env and the file's relative paths from.
func (st *migrationStack) up() string {
	line := "docker compose -p " + shellQuote(st.project)
	for _, file := range st.files {
		line += " -f " + shellQuote(file)
	}
	for _, file := range st.envFiles {
		line += " --env-file " + shellQuote(file)
	}
	line += " up -d " + shellQuote(st.service)
	if st.workdir != "" {
		line = "cd " + shellQuote(st.workdir) + " && " + line
	}
	return line
}

// migrationCommands is the plan as a script. The copy streams the directory out
// of the stopped container with docker cp rather than reaching it through
// --volumes-from: that shares only the container's volumes, and a path that
// needs moving lives in its writable layer, so the copy found nothing. The
// trailing "/." archives the directory's contents, its own entry included,
// and tar running as root in the throwaway container restores each entry's
// numeric owner (docker cp writes no user names), so the service still owns
// its files, and the volume's root, once they are on the volume; busybox tar
// leaves a symbolic link itself owned by root, which nothing but a sticky
// folder's link rules reads. The archive is written first and whole, and the
// volume filled from it: the archive is the copy the plan says to keep, and
// a tee beside the copy carried on past a file it could not write, with the
// line still succeeding. The subshell's set -C refuses a file already there,
// an earlier plan's archive perhaps, and && stops the line at any failure.
// Every name and path is quoted, the comment's too, so a pasted line is one
// command.
func migrationCommands(container, volume, path string, stack *migrationStack) []string {
	archive := shellQuote(migrationArchive(volume))
	commands := []string{
		"docker volume create " + shellQuote(volume),
		"docker stop " + shellQuote(container),
		"# copy the folder out of the stopped container into " + migrationArchive(volume) + ", then from it into the new volume through a throwaway container",
		"(set -C && docker cp " + shellQuote(container+":"+path+"/.") + " - > " + archive + ") && " +
			"docker run --rm -i -v " + shellQuote(volume) + ":/dest alpine tar -xf - -C /dest < " + archive,
		"# then add the mount and start the service again",
	}
	if stack != nil {
		return append(commands, stack.up())
	}
	return append(commands, "# recreate the container with "+volumeFlag(volume, path))
}

// volumeFlag is the docker run flag that mounts volume at target. -v reads a
// second colon as the start of its options, so a path with one is written as
// --mount, whose value is a CSV row: a field with a comma or a quote in it is
// quoted, its quotes doubled.
func volumeFlag(volume, target string) string {
	if !strings.Contains(target, ":") {
		return "-v " + shellQuote(volume+":"+target)
	}
	field := "target=" + target
	if strings.ContainsAny(field, ",\"") {
		field = `"` + strings.ReplaceAll(field, `"`, `""`) + `"`
	}
	return "--mount " + shellQuote("type=volume,source="+volume+","+field)
}
