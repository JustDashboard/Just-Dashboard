package dockerx

import (
	"context"
	"io"
	"sort"
	"strings"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/filters"
	"github.com/docker/docker/pkg/stdcopy"
)

type Port struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort uint16 `json:"privatePort"`
	PublicPort  uint16 `json:"publicPort,omitempty"`
	Type        string `json:"type"`
}

type Container struct {
	ID           string            `json:"id"`
	Names        []string          `json:"names"`
	Name         string            `json:"name"`
	Image        string            `json:"image"`
	ImageID      string            `json:"imageId"`
	Command      string            `json:"command"`
	State        string            `json:"state"`
	Status       string            `json:"status"`
	Health       string            `json:"health,omitempty"`
	CreatedAt    time.Time         `json:"createdAt,omitzero"`
	StartedAt    *time.Time        `json:"startedAt,omitempty"`
	UptimeSecond int64             `json:"uptimeSeconds"`
	Ports        []Port            `json:"ports"`
	Labels       map[string]string `json:"labels"`
	Networks     []string          `json:"networks"`
	SizeRw       int64             `json:"sizeRw,omitempty"`
	ComposeStack string            `json:"composeStack,omitempty"`
	ComposeSvc   string            `json:"composeService,omitempty"`
	// Mounts comes free with the listing. Carried because the volumes view
	// needs "which containers use this volume" for every volume at once, and
	// the alternative is an inspect per container on every poll — sixty round
	// trips to the socket to draw one table.
	Mounts []MountPoint `json:"mounts,omitempty"`
	// Endpoints is the address on each network, keyed as Networks is. Kept
	// off the wire: the containers socket has never carried addresses, and
	// the network listing that needs them reads them from here.
	Endpoints map[string]NetworkEndpoint `json:"-"`

	// Exposure is the port list with its meaning attached: which of these
	// bindings reach beyond this server and which do not. Computed once here
	// rather than in each of the four components that render a port, all of
	// which previously drew 0.0.0.0:5432 and 127.0.0.1:5432 the same way.
	Exposure []PortExposure `json:"exposure"`

	// What the container was told it may use, and whether anything is watching
	// it. Filled by inspection for running containers only — a stopped
	// container is not consuming anything, and inspecting every container on
	// a host with a hundred of them to draw a table nobody is reading is the
	// cost this listing exists to avoid.
	MemoryLimit   int64   `json:"memoryLimit,omitempty"`
	CPULimit      float64 `json:"cpuLimit,omitempty"`
	HasHealthchk  bool    `json:"hasHealthcheck"`
	RestartPolicy string  `json:"restartPolicy,omitempty"`
	Privileged    bool    `json:"privileged,omitempty"`
	// Inspected says whether the three fields above are an answer or an
	// absence, so the UI never renders "no memory limit" for a container it
	// simply did not look at.
	Inspected bool `json:"inspected"`

	// What the last run left behind, read from the same inspect. Restarts and
	// Exited are not on the wire: ContainerDetail already reports its own, and
	// the listing's consumers have never been promised them. Restarts is the
	// daemon's restart count; Exited is set only for a container that has
	// stopped running, since a running container's exit code describes a
	// previous run.
	Restarts int  `json:"-"`
	Exited   *int `json:"-"`
	// WasOOMKilled is Docker's flag that the kernel killed a process in the
	// stopped container for memory during its last run, its own or a child's,
	// on the wire as `oomKilled`. Every listing asks it of a container that
	// exited 137, the one status `docker stop` and the OOM killer share, once
	// per exit (oom_verdict.go), and carries it for a 137 alone; the last-run
	// listing has it for every stopped container it inspects. The event log
	// says the same until it forgets, and a restart of the dashboard forgets
	// everything.
	WasOOMKilled bool `json:"oomKilled,omitempty"`

	// Own says the container is one of the dashboard's own, as the server
	// decides it (api's dashboardsOwnProjects): a container of a project the
	// stack routes refuse compose verbs on, which the server also knows by
	// the data directory its backend mounts, where nothing else listed says
	// so. Only the containers list and its live feed set it.
	Own bool `json:"own,omitempty"`
}

func (c *Client) ListContainers(ctx context.Context, all bool) ([]Container, error) {
	if snapshot := c.snapshot(ctx); snapshot != nil {
		index := 0
		if all {
			index = 1
		}
		return snapshot.lists[index].get(ctx, snapshot.ctx, func(ctx context.Context) ([]Container, error) {
			if all && snapshot.shareInventory {
				return c.sharedInventory(ctx)
			}
			return c.listContainers(ctx, container.ListOptions{All: all}, false)
		})
	}
	return c.listContainers(ctx, container.ListOptions{All: all}, false)
}

// ListContainerSummaries skips the uptime, limits and health inspections for
// readers that need only names, products or Compose membership. A tag that
// moved still needs the original image name from the container's own config.
func (c *Client) ListContainerSummaries(ctx context.Context, all bool) ([]Container, error) {
	list, err := c.listContainerSummaries(ctx, container.ListOptions{All: all})
	if err != nil {
		return nil, err
	}
	for i := range list {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if !IsImageID(list[i].Image) {
			continue
		}
		if insp, err := c.inspectListed(ctx, &list[i], time.Now()); err == nil && insp.Config != nil && Pullable(insp.Config.Image) {
			list[i].Image = insp.Config.Image
		}
	}
	return list, nil
}

// ListContainersWithLabels filters at the daemon before uptime/health inspection,
// so observing one deployment does not inspect every running container on the host.
func (c *Client) ListContainersWithLabels(ctx context.Context, labels map[string]string) ([]Container, error) {
	return c.listContainers(ctx, container.ListOptions{All: true, Filters: labelFilters(labels)}, false)
}

// ListContainersWithLastRun is ListContainersWithLabels that also inspects the
// matching containers that have stopped, for their exit code, OOM verdict and
// restart count. Only the runtime services read asks for it: the set is one
// environment's, and the cleanup and recovery paths that share the labelled
// listing have no use for a stopped container's last run.
func (c *Client) ListContainersWithLastRun(ctx context.Context, labels map[string]string) ([]Container, error) {
	return c.listContainers(ctx, container.ListOptions{All: true, Filters: labelFilters(labels)}, true)
}

func labelFilters(labels map[string]string) filters.Args {
	args := filters.NewArgs()
	for key, value := range labels {
		args.Add("label", key+"="+value)
	}
	return args
}

func (c *Client) listContainers(ctx context.Context, options container.ListOptions, inspectStopped bool) ([]Container, error) {
	list, err := c.listContainerSummaries(ctx, options)
	if err != nil {
		return nil, err
	}
	c.enrichUptime(ctx, list, inspectStopped)
	if options.All && options.Filters.Len() == 0 {
		c.keepOOMVerdicts(list)
		c.inspections.keepListed(list)
	}
	return list, nil
}

// Membership joins and samplers need only the Engine summary. Keeping those
// reads separate avoids inspecting every running container for unused fields.
func (c *Client) listContainerSummaries(ctx context.Context, options container.ListOptions) ([]Container, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	items, err := cli.ContainerList(ctx, options)
	if err != nil {
		return nil, err
	}
	out := make([]Container, 0, len(items))
	for _, it := range items {
		cn := Container{
			ID:        it.ID,
			Names:     trimNames(it.Names),
			Image:     it.Image,
			ImageID:   it.ImageID,
			Command:   it.Command,
			State:     it.State,
			Status:    it.Status,
			CreatedAt: time.Unix(it.Created, 0).UTC(),
			Labels:    it.Labels,
			SizeRw:    it.SizeRw,
			Ports:     make([]Port, 0, len(it.Ports)),
			Networks:  []string{},
		}
		if len(cn.Names) > 0 {
			cn.Name = cn.Names[0]
		}
		if cn.Labels == nil {
			cn.Labels = map[string]string{}
		}
		for _, p := range it.Ports {
			cn.Ports = append(cn.Ports, Port{IP: p.IP, PrivatePort: p.PrivatePort, PublicPort: p.PublicPort, Type: p.Type})
		}
		for _, m := range it.Mounts {
			cn.Mounts = append(cn.Mounts, MountPoint{
				Type: string(m.Type), Name: m.Name, Source: m.Source,
				Destination: m.Destination, Mode: m.Mode, RW: m.RW,
			})
		}
		if it.NetworkSettings != nil {
			cn.Endpoints = make(map[string]NetworkEndpoint, len(it.NetworkSettings.Networks))
			for name, ep := range it.NetworkSettings.Networks {
				cn.Networks = append(cn.Networks, name)
				if ep != nil {
					cn.Endpoints[name] = endpointOf(ep)
				}
			}
			sort.Strings(cn.Networks)
		}
		cn.ComposeStack = it.Labels["com.docker.compose.project"]
		cn.ComposeSvc = it.Labels["com.docker.compose.service"]
		cn.Exposure = DescribePorts(cn.Ports)
		out = append(out, cn)
	}
	// Running first, then by name — the same ordering Portainer uses, and the
	// one that puts the containers an operator is likely to act on at the top.
	sort.Slice(out, func(i, j int) bool {
		if (out[i].State == "running") != (out[j].State == "running") {
			return out[i].State == "running"
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// enrichUptime fills in what the listing endpoint cannot say.
//
// The list reports uptime as a human string ("Up 3 days"), which is useless
// for sorting or charts, and says nothing at all about limits, health checks
// or restart policy. All of it comes from one inspect per running container —
// the same call that was already being made for the timestamp, so the extra
// facts are free.
//
// Only running containers are inspected. A stopped one is consuming nothing,
// and inspecting a hundred of them to draw a table would make the page slower
// for information nobody is reading; `Inspected` marks the difference so the
// UI never renders an absence as an answer.
//
// The exception is a container the listing names by image id. The Engine
// reports `sha256:…` in place of the reference the container was created from
// once that tag has moved to a newer pull — a `postgres:16-alpine` database
// started before the last `docker pull` — and an id says nothing about what
// the container is: every page drew it as a generic Docker image, and
// database discovery, which reads the product off the name, skipped it. The
// name survives in the container's own config, which is what `Inspect`
// already reports, so the listing takes it from there and the two agree.
func (c *Client) enrichUptime(ctx context.Context, list []Container, inspectStopped bool) {
	now := time.Now()
	for i := range list {
		unnamed := IsImageID(list[i].Image)
		if list[i].State != "exited" {
			c.forgetOOMVerdict(list[i].ID)
		}
		if list[i].State != "running" && !unnamed && !inspectStopped {
			// A 137 alone is asked for Docker's verdict, from the cache once it
			// has been: no other stopped container is inspected here.
			if code, ok := exitStatusCode(list[i].Status); ok && code == 137 && list[i].State == "exited" {
				list[i].WasOOMKilled = c.oomKilled(ctx, &list[i], now)
			}
			continue
		}
		insp, err := c.inspectListed(ctx, &list[i], now)
		if err != nil {
			continue
		}
		if unnamed && insp.Config != nil && Pullable(insp.Config.Image) {
			list[i].Image = insp.Config.Image
		}
		recordLastRun(&list[i], insp)
		if !inspectStopped && (list[i].Exited == nil || *list[i].Exited != 137) {
			// The listing's verdict is a 137's alone, as for every other stopped
			// container (oom_verdict.go): beside a finish or a crash, Docker's
			// flag is a child the kernel killed, not why it stopped.
			list[i].WasOOMKilled = false
		}
		if list[i].State != "running" || insp.State == nil {
			continue
		}
		enrichContainer(&list[i], insp, c.cpuLimit(ctx, insp.HostConfig))
	}
}

// recordLastRun copies the restart count, and for a container that is not
// running its exit code and OOM verdict. "created" is left out: it has never
// run, and the 0 Docker reports there is not an exit.
func recordLastRun(ct *Container, insp container.InspectResponse) {
	ct.Restarts = insp.RestartCount
	if insp.State == nil {
		return
	}
	switch ct.State {
	case "exited", "dead", "restarting":
		code := insp.State.ExitCode
		ct.Exited = &code
		ct.WasOOMKilled = insp.State.OOMKilled
	}
}

// enrichContainer fills in what inspect adds to a listing; cpus is the
// container's processor limit (Client.cpuLimit).
func enrichContainer(ct *Container, insp container.InspectResponse, cpus float64) {
	if insp.State == nil {
		return
	}
	ct.Inspected = true
	if started, err := time.Parse(time.RFC3339Nano, insp.State.StartedAt); err == nil {
		s := started.UTC()
		ct.StartedAt = &s
		ct.UptimeSecond = int64(time.Since(started).Seconds())
	}
	if insp.State.Health != nil {
		ct.Health = insp.State.Health.Status
	}
	ct.HasHealthchk = healthFactsOf(insp).hasCheck
	if insp.HostConfig != nil {
		ct.MemoryLimit = memoryLimitOf(insp.HostConfig)
		ct.RestartPolicy = string(insp.HostConfig.RestartPolicy.Name)
		ct.Privileged = insp.HostConfig.Privileged
		ct.CPULimit = cpus
	}
}

func trimNames(names []string) []string {
	out := make([]string, 0, len(names))
	for _, n := range names {
		out = append(out, strings.TrimPrefix(n, "/"))
	}
	return out
}

type ContainerDetail struct {
	Container
	Env         []string          `json:"env"`
	Mounts      []MountPoint      `json:"mounts"`
	NetworkMode string            `json:"networkMode"`
	NetworkList []NetworkBinding  `json:"networkDetails"`
	RestartPol  string            `json:"restartPolicy"`
	Privileged  bool              `json:"privileged"`
	CapAdd      []string          `json:"capAdd"`
	LogPath     string            `json:"logPath"`
	Platform    string            `json:"platform"`
	ExitCode    int               `json:"exitCode"`
	OOMKilled   bool              `json:"oomKilled,omitempty"`
	Error       string            `json:"error,omitempty"`
	RestartNum  int               `json:"restartCount"`
	Args        []string          `json:"args"`
	Entrypoint  []string          `json:"entrypoint"`
	WorkingDir  string            `json:"workingDir"`
	User        string            `json:"user"`
	Annotations map[string]string `json:"annotations,omitempty"`
	// cmd is the command as words, which Command joins: WithholdDetail reads
	// it with the entrypoint as the one argv they run as.
	cmd []string

	// ImageEnv names the variables in Env that the image already sets to the
	// same value, so a reader sees what the container was given apart from
	// the image's defaults. Filled by the inspect handler, not by Inspect.
	ImageEnv []string `json:"imageEnv,omitempty"`

	// Tmpfs is where the memory mounts given as `--tmpfs` (compose's
	// `tmpfs:`) sit, sorted. Docker keeps them in HostConfig, not in Mounts,
	// yet `docker diff` lists each one's mount point as written, so what the
	// container wrote is read against these as against Mounts
	// (keepingMounts). Mounts stays Docker's list, which every other reader
	// recreates a container from.
	Tmpfs []string `json:"tmpfs,omitempty"`
}

// keepingMounts is every mount that keeps a path out of the container's
// writable layer: Docker's list and the --tmpfs folders it leaves out of it.
// docker diff lists each of their mount points as added.
func (d *ContainerDetail) keepingMounts() []MountPoint {
	if len(d.Tmpfs) == 0 {
		return d.Mounts
	}
	out := append(make([]MountPoint, 0, len(d.Mounts)+len(d.Tmpfs)), d.Mounts...)
	for _, path := range d.Tmpfs {
		out = append(out, MountPoint{Type: "tmpfs", Destination: path, RW: true})
	}
	return out
}

type MountPoint struct {
	Type        string `json:"type"`
	Name        string `json:"name,omitempty"`
	Source      string `json:"source"`
	Destination string `json:"destination"`
	Mode        string `json:"mode"`
	RW          bool   `json:"rw"`
}

type NetworkBinding struct {
	Name       string   `json:"name"`
	IPAddress  string   `json:"ipAddress"`
	IPv6       string   `json:"ipv6Address,omitempty"`
	Gateway    string   `json:"gateway"`
	MacAddress string   `json:"macAddress"`
	Aliases    []string `json:"aliases"`
	NetworkID  string   `json:"networkId"`
}

// RedactedEnvValue replaces a credential-shaped environment value. It is a
// fixed string rather than a length-preserving mask so the placeholder cannot
// leak how long the original was.
const RedactedEnvValue = "\u2022\u2022\u2022 hidden"

// secretEnvHints are substrings that mark an environment variable as holding a
// credential. Matching is deliberately broad and substring-based: masking a
// value that did not need masking costs an operator one extra click, while the
// reverse hands out a key.
var secretEnvHints = []string{
	"SECRET", "PASSWORD", "PASSWD", "TOKEN", "CREDENTIAL", "PRIVATE",
	"SALT", "SIGNATURE", "CIPHER", "APIKEY", "API_KEY", "AUTH", "DSN",
	"_KEY", "KEY_", "MASTER_KEY", "ACCESS", "SESSION",
	// A connection string carries the password inside it, so the variable
	// name gives no hint that the value is a credential — DATABASE_URL is the
	// single most common way a password ends up on screen.
	"JWT", "DATABASE_URL", "DB_URL", "CONNECTION_STRING", "_URI", "WEBHOOK",
}

// IsSecretEnvKey reports whether an environment variable name conventionally
// carries a credential. A name ending PASS (RABBITMQ_DEFAULT_PASS, DB_PASS) or
// _PWD (MYSQL_PWD, which the mysql client reads) is one too; PWD and OLDPWD,
// the shell's working directory, are not.
func IsSecretEnvKey(name string) bool {
	upper := strings.ToUpper(name)
	if upper == "KEY" || strings.HasSuffix(upper, "PASS") || strings.HasSuffix(upper, "_PWD") {
		return true
	}
	for _, hint := range secretEnvHints {
		if strings.Contains(upper, hint) {
			return true
		}
	}
	return false
}

// RedactEnv masks credential-shaped values in a container's environment: by
// the variable's name, or by a URL's password in its value (IsSecretEnv).
//
// Container inspect output routinely carries the dashboard's own master key,
// database passwords and deploy credentials. Every authenticated role may read
// container detail, so without this a readonly account could lift the key that
// decrypts every other stored secret. Callers hand the unmasked slice only to
// a principal that already holds system.admin.
func RedactEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name, value, found := strings.Cut(entry, "=")
		if found && IsSecretEnv(name, value) {
			out = append(out, name+"="+RedactedEnvValue)
			continue
		}
		out = append(out, entry)
	}
	return out
}

// Inspect returns the full view an operator needs when debugging a container.
// Environment variables are included deliberately — they routinely hold
// secrets, which is why the handler redacts them for anyone below
// system.admin, and why the UI keeps even an admin's copy behind a deliberate
// reveal rather than printing it on screen.
func (c *Client) Inspect(ctx context.Context, id string) (*ContainerDetail, error) {
	insp, err := c.inspectContainer(ctx, id)
	if err != nil {
		return nil, err
	}
	d := &ContainerDetail{
		Container: Container{
			ID:       insp.ID,
			Name:     strings.TrimPrefix(insp.Name, "/"),
			Names:    []string{strings.TrimPrefix(insp.Name, "/")},
			ImageID:  insp.Image,
			Ports:    []Port{},
			Networks: []string{},
		},
		Env:         []string{},
		Mounts:      []MountPoint{},
		NetworkList: []NetworkBinding{},
		Args:        orEmpty(insp.Args),
		Platform:    insp.Platform,
		LogPath:     insp.LogPath,
	}
	if insp.Config != nil {
		d.Image = insp.Config.Image
		// Docker sends no list for a container whose image and run set no
		// variable at all; the page reads an empty one.
		d.Env = orEmpty(insp.Config.Env)
		d.Labels = insp.Config.Labels
		if d.Labels == nil {
			d.Labels = map[string]string{}
		}
		d.Entrypoint = orEmpty(insp.Config.Entrypoint)
		d.WorkingDir = insp.Config.WorkingDir
		d.User = insp.Config.User
		d.Command = strings.Join(insp.Config.Cmd, " ")
		d.cmd = orEmpty(insp.Config.Cmd)
		d.ComposeStack = insp.Config.Labels["com.docker.compose.project"]
		d.ComposeSvc = insp.Config.Labels["com.docker.compose.service"]
	}
	if insp.State != nil {
		d.State = insp.State.Status
		d.Status = insp.State.Status
		d.ExitCode = insp.State.ExitCode
		d.OOMKilled = insp.State.OOMKilled
		d.Error = insp.State.Error
		if insp.State.Health != nil {
			d.Health = insp.State.Health.Status
		}
		if started, err := time.Parse(time.RFC3339Nano, insp.State.StartedAt); err == nil && insp.State.Running {
			s := started.UTC()
			d.StartedAt = &s
			d.UptimeSecond = int64(time.Since(started).Seconds())
		}
	}
	if created, err := time.Parse(time.RFC3339Nano, insp.Created); err == nil {
		d.CreatedAt = created.UTC()
	}
	if insp.HostConfig != nil {
		d.NetworkMode = string(insp.HostConfig.NetworkMode)
		d.RestartPol = string(insp.HostConfig.RestartPolicy.Name)
		d.Privileged = insp.HostConfig.Privileged
		d.CapAdd = orEmpty(insp.HostConfig.CapAdd)
		for path := range insp.HostConfig.Tmpfs {
			d.Tmpfs = append(d.Tmpfs, path)
		}
		sort.Strings(d.Tmpfs)
	}
	d.RestartNum = insp.RestartCount
	for _, m := range insp.Mounts {
		d.Mounts = append(d.Mounts, MountPoint{
			Type: string(m.Type), Name: m.Name, Source: m.Source,
			Destination: m.Destination, Mode: m.Mode, RW: m.RW,
		})
	}
	if insp.NetworkSettings != nil {
		for name, ep := range insp.NetworkSettings.Networks {
			d.Networks = append(d.Networks, name)
			d.NetworkList = append(d.NetworkList, NetworkBinding{
				Name: name, IPAddress: ep.IPAddress, IPv6: ep.GlobalIPv6Address, Gateway: ep.Gateway,
				MacAddress: ep.MacAddress, Aliases: orEmpty(ep.Aliases), NetworkID: ep.NetworkID,
			})
		}
		sort.Strings(d.Networks)
		for portSpec, bindings := range insp.NetworkSettings.Ports {
			if len(bindings) == 0 {
				// An exposed port with no host binding. Docker reports it with
				// an empty binding list, and dropping it here is why a
				// container that publishes nothing looked identical to one
				// whose ports simply were not read.
				d.Ports = append(d.Ports, Port{
					PrivatePort: uint16(portSpec.Int()),
					Type:        portSpec.Proto(),
				})
				continue
			}
			for _, b := range bindings {
				d.Ports = append(d.Ports, Port{
					IP:          b.HostIP,
					PrivatePort: uint16(portSpec.Int()),
					PublicPort:  uint16(atoiSafe(b.HostPort)),
					Type:        portSpec.Proto(),
				})
			}
		}
	}
	d.Exposure = DescribePorts(d.Ports)
	d.Inspected = true
	d.HasHealthchk = healthFactsOf(insp).hasCheck
	if insp.HostConfig != nil {
		d.MemoryLimit = memoryLimitOf(insp.HostConfig)
		d.CPULimit = c.cpuLimit(ctx, insp.HostConfig)
	}
	return d, nil
}

func atoiSafe(s string) int {
	n := 0
	for _, r := range s {
		if r < '0' || r > '9' {
			return 0
		}
		n = n*10 + int(r-'0')
	}
	return n
}

type LifecycleAction string

const (
	ActionStart   LifecycleAction = "start"
	ActionStop    LifecycleAction = "stop"
	ActionRestart LifecycleAction = "restart"
	ActionPause   LifecycleAction = "pause"
	ActionUnpause LifecycleAction = "unpause"
	ActionKill    LifecycleAction = "kill"
)

func (c *Client) Lifecycle(ctx context.Context, id string, action LifecycleAction, timeoutSec *int) error {
	cli, err := c.api(ctx)
	if err != nil {
		return err
	}
	defer c.forgetDiskUsage()
	switch action {
	case ActionStart:
		return cli.ContainerStart(ctx, id, container.StartOptions{})
	case ActionStop:
		return cli.ContainerStop(ctx, id, container.StopOptions{Timeout: timeoutSec})
	case ActionRestart:
		return cli.ContainerRestart(ctx, id, container.StopOptions{Timeout: timeoutSec})
	case ActionPause:
		return cli.ContainerPause(ctx, id)
	case ActionUnpause:
		return cli.ContainerUnpause(ctx, id)
	case ActionKill:
		return cli.ContainerKill(ctx, id, "SIGKILL")
	default:
		return errUnknownAction(action)
	}
}

type unknownActionError string

func (e unknownActionError) Error() string { return "unknown container action: " + string(e) }

func errUnknownAction(a LifecycleAction) error { return unknownActionError(a) }

// Signal sends a signal to a container's main process. A server that rereads
// its configuration on SIGHUP, as PgBouncer does, takes a changed file without
// the restart that would drop every connection through it.
func (c *Client) Signal(ctx context.Context, id, signal string) error {
	cli, err := c.api(ctx)
	if err != nil {
		return err
	}
	return cli.ContainerKill(ctx, id, signal)
}

func (c *Client) RemoveContainer(ctx context.Context, id string, force, removeVolumes bool) error {
	cli, err := c.api(ctx)
	if err != nil {
		return err
	}
	defer c.forgetDiskUsage()
	return cli.ContainerRemove(ctx, id, container.RemoveOptions{
		Force: force, RemoveVolumes: removeVolumes,
	})
}

type LogOptions struct {
	Tail       string
	Since      string
	Until      string
	Timestamps bool
	Follow     bool
	Stdout     bool
	Stderr     bool
}

// LogLine separates the two streams so the frontend can colour stderr without
// re-parsing. Docker multiplexes them in one framed stream unless the
// container has a TTY, in which case the frames are absent.
type LogLine struct {
	Stream string `json:"stream"`
	Text   string `json:"text"`
}

// Logs returns a reader of demultiplexed log lines. The caller must drain it;
// closing the returned closer stops the follow.
func (c *Client) Logs(ctx context.Context, id string, opts LogOptions) (<-chan LogLine, io.Closer, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return nil, nil, err
	}
	insp, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	if !opts.Stdout && !opts.Stderr {
		opts.Stdout, opts.Stderr = true, true
	}
	if opts.Tail == "" {
		opts.Tail = "200"
	}
	rc, err := cli.ContainerLogs(ctx, id, container.LogsOptions{
		ShowStdout: opts.Stdout,
		ShowStderr: opts.Stderr,
		Since:      opts.Since,
		Until:      opts.Until,
		Timestamps: opts.Timestamps,
		Follow:     opts.Follow,
		Tail:       opts.Tail,
	})
	if err != nil {
		return nil, nil, err
	}
	reader := &logReadCloser{ReadCloser: rc}
	ch := make(chan LogLine, 256)
	hasTTY := insp.Config != nil && insp.Config.Tty
	go func() {
		defer close(ch)
		defer rc.Close()
		if hasTTY {
			reader.record(scanLines(ctx, rc, "stdout", ch))
			return
		}
		// stdcopy splits Docker's framed stream; each side is scanned into
		// lines independently through a pipe.
		outR, outW := io.Pipe()
		errR, errW := io.Pipe()
		go func() {
			_, copyErr := stdcopy.StdCopy(outW, errW, &completeLogFrames{Reader: rc})
			reader.record(copyErr)
			outW.CloseWithError(copyErr)
			errW.CloseWithError(copyErr)
		}()
		// A scanner that stops — the context ended, a line too long — closes
		// its side of the pipe. StdCopy would otherwise block for good writing
		// the next frame into it, never close the other side, and hold this
		// goroutine, the channel and the connection open after the reader
		// left.
		done := make(chan struct{}, 2)
		go func() {
			reader.record(scanLines(ctx, outR, "stdout", ch))
			outR.Close()
			done <- struct{}{}
		}()
		go func() {
			reader.record(scanLines(ctx, errR, "stderr", ch))
			errR.Close()
			done <- struct{}{}
		}()
		<-done
		<-done
	}()
	return ch, reader, nil
}

func (c *Client) PruneContainers(ctx context.Context) (uint64, []string, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return 0, nil, err
	}
	defer c.forgetDiskUsage()
	rep, err := cli.ContainersPrune(ctx, filters.NewArgs())
	if err != nil {
		return 0, nil, err
	}
	deleted := rep.ContainersDeleted
	if deleted == nil {
		deleted = []string{}
	}
	return rep.SpaceReclaimed, deleted, nil
}
