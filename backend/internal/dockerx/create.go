package dockerx

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"math"
	"net"
	"net/netip"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/Wayy01/Just-Dashboard/backend/internal/portalloc"

	cerrdefs "github.com/containerd/errdefs"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/go-connections/nat"
)

// ContainerSpec is the dashboard's description of a container to run.
//
// It is deliberately *not* container.Config plus container.HostConfig. Those
// two are the Engine's shape — ninety fields split across the pair on the
// historical accident of which ones the daemon could change after creation —
// and asking an operator to fill them in is how Portainer's create form ended
// up as twelve accordions that assume you already know Docker. This is the
// twenty-odd decisions someone actually makes when running something, in the
// words they would use to describe them, and `toEngine` does the translation.
//
// Everything optional has a working default, so the minimum viable spec is an
// image and a name.
type ContainerSpec struct {
	Name  string `json:"name"`
	Image string `json:"image"`

	// Command and Entrypoint override what the image does on start. Empty
	// means "whatever the image says", which is what you want almost always
	// and what the UI shows as a placeholder rather than a blank box.
	Command    []string `json:"command,omitempty"`
	Entrypoint []string `json:"entrypoint,omitempty"`

	Env     []EnvVar       `json:"env,omitempty"`
	Ports   []PortMapping  `json:"ports,omitempty"`
	Mounts  []MountSpec    `json:"mounts,omitempty"`
	Devices []DeviceSpec   `json:"devices,omitempty"`
	Labels  []LabelSpec    `json:"labels,omitempty"`
	Health  *HealthSpec    `json:"health,omitempty"`
	Limits  ResourceLimits `json:"limits"`

	// Networks the container joins. The first is set at creation; the rest are
	// attached immediately after, because the Engine only takes one in the
	// create call and silently ignores the others.
	Networks []string `json:"networks,omitempty"`
	// NetworkAliases are further names the container answers by on the
	// first of Networks.
	NetworkAliases []string `json:"networkAliases,omitempty"`
	// NetworkEndpoints are the container's own settings on each network it
	// joins, by the network's name: the further names it answers by there
	// and a fixed address. A container read back for replacing carries them
	// (ReplacementSpec), so a replacement keeps the names other containers
	// reach it by. A network that is not in Networks is refused.
	NetworkEndpoints map[string]EndpointSpec `json:"networkEndpoints,omitempty"`
	// NetworkMode is "bridge", "host", "none" or a container:<id>. It is
	// mutually exclusive with Networks; the UI presents it as a choice of
	// "its own network" / "the host's network" rather than as a mode string.
	NetworkMode string `json:"networkMode,omitempty"`
	Hostname    string `json:"hostname,omitempty"`
	Domainname  string `json:"domainname,omitempty"`
	// ExtraHosts are "name:ip" entries added to /etc/hosts. The common use is
	// host.docker.internal, which is how a container reaches a service on the
	// server itself.
	ExtraHosts []string `json:"extraHosts,omitempty"`
	DNS        []string `json:"dns,omitempty"`
	DNSSearch  []string `json:"dnsSearch,omitempty"`
	DNSOptions []string `json:"dnsOptions,omitempty"`

	// RestartPolicy is "no", "on-failure", "unless-stopped" or "always".
	// Empty means "no", matching the Engine; the UI defaults it to
	// unless-stopped, which is what someone running a service on a server
	// means even when they do not know the option exists.
	RestartPolicy string `json:"restartPolicy,omitempty"`
	MaxRetries    int    `json:"maxRetries,omitempty"`
	// Logging is how much of what this container prints is kept.
	//
	// It is on the spec because it has to survive a round trip: reading a
	// container back and recreating it is how "edit" works here, and a field
	// the spec cannot represent is a setting silently dropped on the way
	// through. Docker's default keeps every line ever printed in one file
	// that is never rotated, so a container whose logging *was* capped and
	// came back out of an edit uncapped is a disk filling up in slow motion
	// with nothing on screen having changed.
	Logging LogConfig `json:"logging,omitempty"`

	WorkingDir string `json:"workingDir,omitempty"`
	User       string `json:"user,omitempty"`
	StopSignal string `json:"stopSignal,omitempty"`
	// StopTimeoutSec is how long a stop waits for the process before killing
	// it; nil is Docker's ten seconds, and -1 waits for as long as it takes.
	StopTimeoutSec *int `json:"stopTimeoutSeconds,omitempty"`
	// Tmpfs are memory mounts given as --tmpfs gives them, by path, with
	// their mount options ("rw,size=16m,mode=1777"). Docker keeps these apart
	// from Mounts and reads them back apart, so the spec does too.
	Tmpfs map[string]string `json:"tmpfs,omitempty"`

	// Privileged and CapAdd hand the container the host. They are here
	// because some workloads genuinely need them and refusing outright would
	// send the operator to a shell; the API gates them behind system.admin
	// and the UI says plainly what they mean.
	Privileged bool     `json:"privileged,omitempty"`
	CapAdd     []string `json:"capAdd,omitempty"`
	CapDrop    []string `json:"capDrop,omitempty"`
	// Init runs tini as PID 1 so a process that never learned to reap
	// children does not leave zombies. Cheap, and almost always right.
	Init       bool `json:"init,omitempty"`
	AutoRemove bool `json:"autoRemove,omitempty"`
	TTY        bool `json:"tty,omitempty"`
	OpenStdin  bool `json:"openStdin,omitempty"`
	ReadOnly   bool `json:"readOnlyRootfs,omitempty"`
	// NoNewPrivileges stops a process gaining privileges through a setuid
	// binary. It is the dashboard's own, for helper containers it runs with
	// nothing of the host's — never a request's, so it has no JSON name and a
	// container read back has none.
	NoNewPrivileges bool `json:"-"`
	// Ulimits, Sysctls and GPUs are a deployment's process flags
	// (deploy/runtime_flags.go). The Docker page's form does not offer them,
	// so they have no JSON name and a request cannot carry one; SpecOf reads
	// them back all the same, so a container recreated from its own spec
	// keeps them.
	Ulimits []Ulimit          `json:"-"`
	Sysctls map[string]string `json:"-"`
	GPUs    *GPURequest       `json:"-"`
	// Kept is what a replacement keeps of its container's access to the host
	// exactly as it was (spec_carry.go). No request can set it.
	Kept *KeptSettings `json:"-"`

	// Pull is "missing" (default) or "always". Always is what an operator
	// means by "update it" and is the difference between redeploying and
	// re-running the image from six months ago.
	Pull string `json:"pull,omitempty"`
	// Start controls whether the container is started after creation. A spec
	// created but not started is the equivalent of `docker create`.
	Start bool `json:"start"`

	// Files are written into the container once it exists and before it
	// starts: what an image reads on its first boot, such as the scripts the
	// official PostgreSQL image runs when it initialises its data directory.
	// They are the dashboard's own and never a request's, so the field has no
	// JSON name — a spec decoded from the Docker page cannot carry one into a
	// container — and a spec read back from a container has none.
	Files []ContainerFile `json:"-"`
}

// ContainerFile is one regular file a container is created with.
type ContainerFile struct {
	Path    string
	Content []byte
	// Mode is the file's permission bits; zero is 0644.
	Mode int64
}

// EndpointSpec is a container's own settings on one network.
type EndpointSpec struct {
	Aliases     []string `json:"aliases,omitempty"`
	IPv4Address string   `json:"ipv4Address,omitempty"`
	IPv6Address string   `json:"ipv6Address,omitempty"`
	// MacAddress is one the container was given rather than one Docker
	// chose, which a replacement keeps.
	MacAddress string `json:"macAddress,omitempty"`
}

type EnvVar struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

type LabelSpec struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}

// PortMapping publishes a container port on the host.
//
// HostIP is the field that decides whether a service is on the internet. It
// defaults to empty, which Docker reads as every interface — and Docker's
// published ports bypass most firewall rules because they are DNAT rules
// inserted ahead of the INPUT chain. `Create` therefore returns a warning for
// every mapping left on 0.0.0.0, rather than letting the dashboard be the
// thing that quietly exposed a database.
type PortMapping struct {
	HostIP        string `json:"hostIp,omitempty"`
	HostPort      int    `json:"hostPort"`
	ContainerPort int    `json:"containerPort"`
	Protocol      string `json:"protocol,omitempty"`
}

// MountSpec is one thing the container can see from outside itself.
//
// Type is "volume" for Docker-managed storage, "bind" for a path on the
// server, or "tmpfs" for memory. The distinction is the single most confusing
// thing about Docker for a newcomer, so the UI names them "managed volume",
// "folder on this server" and "temporary memory" and this field carries the
// answer rather than making them pick the word.
type MountSpec struct {
	Type     string `json:"type"`
	Source   string `json:"source,omitempty"`
	Target   string `json:"target"`
	ReadOnly bool   `json:"readOnly,omitempty"`
	// SizeMB applies to tmpfs only.
	SizeMB int64 `json:"sizeMb,omitempty"`
	// Exec lets a tmpfs hold programs that run: Docker mounts one noexec.
	// It is the dashboard's own, for a helper that downloads its tool into
	// scratch memory (the Railpack planner's mise), so it has no JSON name
	// and a request cannot ask for it.
	Exec bool `json:"-"`
}

// Ulimit is one --ulimit: the soft and hard values, -1 for unlimited.
type Ulimit struct {
	Name string
	Soft int64
	Hard int64
}

// GPURequest is --gpus: Count GPUs (-1 for every one) or the DeviceIDs
// named, from Driver's devices with the gpu capability.
type GPURequest struct {
	Driver    string
	Count     int
	DeviceIDs []string
}

type DeviceSpec struct {
	Host      string `json:"host"`
	Container string `json:"container,omitempty"`
	// Permissions is some subset of "rwm"; empty means all three.
	Permissions string `json:"permissions,omitempty"`
}

// HealthSpec is how the container reports whether it is actually working.
//
// Worth offering in a create form even though most images ship one: a
// container that is "running" while the process inside it is wedged is the
// failure operators find hardest to see, and it is the difference between
// the dashboard saying "up" and saying "up but not answering".
type HealthSpec struct {
	// Test is the command, as an argv. A single element is run through the
	// image's shell, matching CMD-SHELL.
	Test           []string `json:"test"`
	IntervalSec    int      `json:"intervalSeconds,omitempty"`
	TimeoutSec     int      `json:"timeoutSeconds,omitempty"`
	StartPeriodSec int      `json:"startPeriodSeconds,omitempty"`
	// StartIntervalSec is how often the check runs during the start period.
	StartIntervalSec int `json:"startIntervalSeconds,omitempty"`
	Retries          int `json:"retries,omitempty"`
	// Disable turns off a healthcheck the image defined.
	Disable bool `json:"disable,omitempty"`
}

// LogConfig is the container's log driver and its options.
//
// An empty Driver means Docker's default, which on every normal install is
// json-file with no rotation — the single most common way a server runs out of
// disk without anything appearing to be wrong.
type LogConfig struct {
	Driver  string            `json:"driver,omitempty"`
	Options map[string]string `json:"options,omitempty"`
}

// Capped is the logging this dashboard offers as the remedy: ten megabytes a
// file, three files, so a container keeps a useful amount of recent output and
// cannot grow past thirty megabytes. Named rather than written inline so the
// finding, the button and the rendered compose all quote the same numbers.
func CappedLogging() LogConfig {
	return LogConfig{
		Driver:  "json-file",
		Options: map[string]string{"max-size": "10m", "max-file": "3"},
	}
}

// ResourceLimits are the ceilings. Zero means "no limit", which is Docker's
// default and is also how a single container takes a server down.
type ResourceLimits struct {
	MemoryMB int64 `json:"memoryMb,omitempty"`
	// MemorySwapMB is memory and swap together, as --memory-swap says it.
	// Beside a memory limit at creation, NoLimit is unlimited swap (-1); a
	// limits update in place takes only a figure.
	MemorySwapMB int64   `json:"memorySwapMb,omitempty"`
	CPUs         float64 `json:"cpus,omitempty"`
	PidsLimit    int64   `json:"pidsLimit,omitempty"`
	ShmSizeMB    int64   `json:"shmSizeMb,omitempty"`

	// The rest are set when a container is made and read back so a
	// replacement keeps them; a limits update in place refuses them.

	// MemoryReservationMB is the soft limit the kernel reclaims the container
	// down to when the server runs short.
	MemoryReservationMB int64 `json:"memoryReservationMb,omitempty"`
	// CPUShares is the container's weight against the others when the
	// processors are contended; 1024 is an even share.
	CPUShares int64 `json:"cpuShares,omitempty"`
	// CpusetCPUs and CpusetMems pin the container to processors and memory
	// nodes, as "0-3" or "0,2".
	CpusetCPUs string `json:"cpusetCpus,omitempty"`
	CpusetMems string `json:"cpusetMems,omitempty"`
	// CPUPeriodUs keeps CPUs in the quota form (--cpu-period and
	// --cpu-quota) over this period in microseconds, as a container made
	// that way had it, rather than as --cpus. It applies only beside CPUs.
	CPUPeriodUs int64 `json:"cpuPeriodUs,omitempty"`
}

// createOnly says a limits update names a figure only creation sets.
func (l ResourceLimits) createOnly() bool {
	return l.MemoryReservationMB != 0 || l.CPUShares != 0 || l.CpusetCPUs != "" ||
		l.CpusetMems != "" || l.CPUPeriodUs != 0
}

// CreateResult is what the caller needs to show the operator afterwards: the
// container that now exists, and everything about the request that was
// accepted but is probably not what they meant.
type CreateResult struct {
	ID       string        `json:"id"`
	Name     string        `json:"name"`
	Warnings []string      `json:"warnings"`
	Started  bool          `json:"started"`
	Ports    []PortMapping `json:"ports"`
}

var (
	// ErrNameTaken is returned before anything is created, so the operator
	// fixes a name rather than reading a 409 from the Engine.
	ErrNameTaken = errors.New("a container with that name already exists")
	// ErrComposeManaged marks a container that compose owns. Recreating one
	// behind compose's back leaves the stack describing a container that no
	// longer exists, so the caller is pointed at the stack instead.
	ErrComposeManaged = errors.New("this container belongs to a compose stack")
)

// validNameRe-equivalent: Docker accepts [a-zA-Z0-9][a-zA-Z0-9_.-]*.
func validContainerName(name string) bool {
	if name == "" {
		return false
	}
	for i, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case i > 0 && (r == '_' || r == '.' || r == '-'):
		default:
			return false
		}
	}
	return true
}

// Create runs a container from a spec.
//
// Pulling happens here rather than being left to the Engine's implicit pull,
// because an image that is not present locally otherwise turns a create into a
// silent multi-minute wait with no progress anywhere. `progress` may be nil
// when the caller has nowhere to show it.
func (c *Client) Create(ctx context.Context, spec ContainerSpec, progress chan<- PullProgress) (*CreateResult, error) {
	return c.create(ctx, spec, progress, nil)
}

// BeforeStart runs once a container exists and has not been started, with its
// id. A file written to it now is there when the process begins, which is the
// only way to hand a server a certificate it reads at startup without a first
// start that fails for want of it. An error leaves the container created and
// unstarted, as a start that fails does.
type BeforeStart func(ctx context.Context, id string) error

func (c *Client) create(ctx context.Context, spec ContainerSpec, progress chan<- PullProgress, before BeforeStart) (*CreateResult, error) {
	defer c.forgetDiskUsage()
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(spec.Image) == "" {
		return nil, errors.New("an image is required")
	}
	spec.Image = ImageRef(spec.Image)
	spec.Name = strings.TrimSpace(strings.TrimPrefix(spec.Name, "/"))
	if spec.Name != "" && !validContainerName(spec.Name) {
		return nil, errors.New("a container name may contain letters, digits, and _ . - after the first character")
	}
	if spec.Name != "" {
		if _, err := cli.ContainerInspect(ctx, spec.Name); err == nil {
			return nil, ErrNameTaken
		}
	}

	if err := c.ensureImage(ctx, spec.Image, spec.Pull == "always", progress); err != nil {
		return nil, err
	}

	cfg, hostCfg, netCfg, warnings, err := spec.toEngine()
	if err != nil {
		return nil, err
	}

	for attempt := 0; attempt < 4; attempt++ {
		created, err := cli.ContainerCreate(ctx, cfg, hostCfg, netCfg, nil, spec.Name)
		if err != nil {
			return nil, err
		}
		warnings = append(warnings, created.Warnings...)

		// Networks beyond the first: the create call takes exactly one, and
		// passing more is accepted and ignored, which is worse than an error.
		for _, extra := range extraNetworks(spec) {
			if err := cli.NetworkConnect(ctx, extra, created.ID, spec.endpoint(extra)); err != nil {
				warnings = append(warnings, fmt.Sprintf("created, but could not attach network %s: %v", extra, err))
			}
		}

		for _, file := range spec.Files {
			if err := c.WriteContainerFile(ctx, created.ID, file.Path, file.Content, file.Mode); err != nil {
				// Started without what its first boot reads, it would
				// initialise as some other server, and a container left
				// created can be started by anyone who finds it.
				_ = cli.ContainerRemove(ctx, created.ID, container.RemoveOptions{})
				return nil, fmt.Errorf("could not write %s into the container: %w", file.Path, err)
			}
		}

		res := &CreateResult{ID: created.ID, Name: spec.Name, Warnings: warnings}
		if before != nil {
			if err := before(ctx, created.ID); err != nil {
				return res, fmt.Errorf("created %s but could not prepare it: %w", ShortID(created.ID), err)
			}
		}
		if spec.Start {
			if err := cli.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
				if portalloc.IsConflict(err) && len(hostCfg.PortBindings) > 0 && attempt < 3 {
					// Only the new, unstarted container is removed. Its volumes and
					// the process already holding the preferred port remain intact.
					if removeErr := cli.ContainerRemove(ctx, created.ID, container.RemoveOptions{}); removeErr != nil {
						return res, fmt.Errorf("port conflict: %v; could not remove unstarted candidate: %w", err, removeErr)
					}
					if err := relocateBindings(hostCfg.PortBindings); err != nil {
						return res, err
					}
					warnings = append(warnings, "A requested host port was occupied; available host ports were selected and saved. See the published ports for the addresses to use.")
					continue
				}
				// The container exists and is inspectable, which is what the
				// operator needs in order to find out why it would not start.
				return res, fmt.Errorf("created %s but it would not start: %w", ShortID(created.ID), err)
			}
			res.Started = true
		}
		res.Ports = append([]PortMapping{}, spec.Ports...)
		if res.Name == "" || (res.Started && len(hostCfg.PortBindings) > 0) {
			if insp, err := cli.ContainerInspect(ctx, created.ID); err == nil {
				res.Name = strings.TrimPrefix(insp.Name, "/")
				if res.Started && insp.NetworkSettings != nil {
					res.Ports = publishedMappings(insp.NetworkSettings.Ports)
				}
				if res.Started && len(hostCfg.PortBindings) > 0 && (insp.NetworkSettings == nil || len(res.Ports) == 0) {
					return res, errors.New("container started but Docker reported no published ports")
				}
			} else {
				return res, fmt.Errorf("container started but its published ports could not be read: %w", err)
			}
		}
		return res, nil
	}
	return nil, errors.New("could not publish container ports after repeated conflicts")
}

func publishedMappings(ports nat.PortMap) []PortMapping {
	result := []PortMapping{}
	for port, bindings := range ports {
		for _, binding := range bindings {
			hostPort, _ := strconv.Atoi(binding.HostPort)
			result = append(result, PortMapping{HostIP: binding.HostIP, HostPort: hostPort, ContainerPort: port.Int(), Protocol: port.Proto()})
		}
	}
	sort.Slice(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if a.ContainerPort != b.ContainerPort {
			return a.ContainerPort < b.ContainerPort
		}
		if a.Protocol != b.Protocol {
			return a.Protocol < b.Protocol
		}
		if a.HostIP != b.HostIP {
			return a.HostIP < b.HostIP
		}
		return a.HostPort < b.HostPort
	})
	return result
}

func extraNetworks(spec ContainerSpec) []string {
	if spec.NetworkMode != "" || len(spec.Networks) < 2 {
		return nil
	}
	return spec.Networks[1:]
}

// ImagePresent reports whether an image is already on this machine, for a
// caller that pulls it itself so the pull can be shown.
func (c *Client) ImagePresent(ctx context.Context, ref string) bool {
	return c.imagePresent(ctx, ImageRef(ref))
}

// ensureImage pulls ref when asked to (always), or when the server does not
// have it. Recreate calls it before it touches the container, so a pull that
// is slow lengthens no outage and one that fails leaves the container running.
func (c *Client) ensureImage(ctx context.Context, ref string, always bool, progress chan<- PullProgress) error {
	if !always && c.imagePresent(ctx, ref) {
		return nil
	}
	if progress != nil {
		if err := c.PullImage(ctx, ref, progress); err != nil {
			return fmt.Errorf("pull %s: %w", ref, err)
		}
		return nil
	}
	// The daemon says some failures (a rate limit, a layer that would not
	// download) in the stream rather than as the call's error. Read with
	// nobody watching, the first of them is the pull's answer: a container
	// is not to be replaced from the copy that was there before.
	sink, read, said := make(chan PullProgress, 16), make(chan struct{}), ""
	go func() {
		defer close(read)
		for p := range sink {
			if said == "" && p.Error != "" {
				said = p.Error
			}
		}
	}()
	err := c.PullImage(ctx, ref, sink)
	close(sink)
	<-read
	switch {
	case err != nil:
		return fmt.Errorf("pull %s: %w", ref, err)
	case said != "":
		return fmt.Errorf("pull %s: %s", ref, said)
	}
	return nil
}

func (c *Client) imagePresent(ctx context.Context, ref string) bool {
	cli, err := c.api(ctx)
	if err != nil {
		return false
	}
	_, err = cli.ImageInspect(ctx, ref)
	return err == nil
}

// toEngine translates the spec into the three structures the Engine wants,
// collecting warnings about choices that are legal and probably unintended.
func (s ContainerSpec) toEngine() (*container.Config, *container.HostConfig, *network.NetworkingConfig, []string, error) {
	warnings := []string{}

	cfg := &container.Config{
		Image:        s.Image,
		Hostname:     s.Hostname,
		Domainname:   s.Domainname,
		User:         s.User,
		WorkingDir:   s.WorkingDir,
		Tty:          s.TTY,
		OpenStdin:    s.OpenStdin,
		StopSignal:   s.StopSignal,
		Env:          make([]string, 0, len(s.Env)),
		Labels:       map[string]string{},
		ExposedPorts: nat.PortSet{},
	}
	for _, e := range s.Env {
		name := strings.TrimSpace(e.Name)
		if name == "" {
			continue
		}
		cfg.Env = append(cfg.Env, name+"="+e.Value)
	}
	for _, l := range s.Labels {
		if name := strings.TrimSpace(l.Name); name != "" {
			cfg.Labels[name] = l.Value
		}
	}
	if len(s.Command) > 0 {
		cfg.Cmd = s.Command
	}
	if len(s.Entrypoint) > 0 {
		cfg.Entrypoint = s.Entrypoint
	}
	if s.Health != nil {
		cfg.Healthcheck = s.Health.toEngine()
	}
	if s.StopTimeoutSec != nil {
		if *s.StopTimeoutSec < -1 {
			return nil, nil, nil, nil, errors.New("a stop timeout is a number of seconds, or -1 to wait for as long as it takes")
		}
		timeout := *s.StopTimeoutSec
		cfg.StopTimeout = &timeout
	}

	hostCfg := &container.HostConfig{
		Privileged:     s.Privileged,
		CapAdd:         s.CapAdd,
		CapDrop:        s.CapDrop,
		AutoRemove:     s.AutoRemove,
		ReadonlyRootfs: s.ReadOnly,
		ExtraHosts:     s.ExtraHosts,
		DNS:            s.DNS,
		DNSSearch:      s.DNSSearch,
		DNSOptions:     s.DNSOptions,
		PortBindings:   nat.PortMap{},
		Mounts:         []mount.Mount{},
		Resources:      container.Resources{},
	}
	if s.Init {
		init := true
		hostCfg.Init = &init
	}
	if s.NoNewPrivileges {
		hostCfg.SecurityOpt = append(hostCfg.SecurityOpt, "no-new-privileges:true")
	}
	if s.Logging.Driver != "" || len(s.Logging.Options) != 0 {
		hostCfg.LogConfig = container.LogConfig{
			Type: s.Logging.Driver, Config: s.Logging.Options,
		}
	}

	policy, err := restartPolicy(s.RestartPolicy, s.MaxRetries)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	hostCfg.RestartPolicy = policy
	if s.AutoRemove && policy.Name != container.RestartPolicyDisabled {
		return nil, nil, nil, nil, errors.New("a container cannot both restart automatically and remove itself when it exits")
	}

	for _, p := range s.Ports {
		if p.ContainerPort <= 0 || p.ContainerPort > 65535 {
			return nil, nil, nil, nil, fmt.Errorf("container port %d is not a port number", p.ContainerPort)
		}
		proto := strings.ToLower(p.Protocol)
		if proto != "udp" {
			proto = "tcp"
		}
		port, err := nat.NewPort(proto, strconv.Itoa(p.ContainerPort))
		if err != nil {
			return nil, nil, nil, nil, err
		}
		cfg.ExposedPorts[port] = struct{}{}
		if p.HostPort == 0 {
			// Exposed but not published: reachable from other containers on
			// the same network and from nowhere else. A legitimate choice,
			// and the one a database should be making.
			continue
		}
		if p.HostPort < 0 || p.HostPort > 65535 {
			return nil, nil, nil, nil, fmt.Errorf("host port %d is not a port number", p.HostPort)
		}
		hostIP := strings.TrimSpace(p.HostIP)
		hostCfg.PortBindings[port] = append(hostCfg.PortBindings[port], nat.PortBinding{
			HostIP:   hostIP,
			HostPort: strconv.Itoa(p.HostPort),
		})
		if hostIP == "" || hostIP == "0.0.0.0" || hostIP == "::" {
			warnings = append(warnings, fmt.Sprintf(
				"port %d is published on every interface. Docker's published ports are NAT rules that sit in front of the firewall, so this is reachable from anywhere that can route to this server. Bind it to 127.0.0.1 if only this machine should reach it.",
				p.HostPort))
		}
	}

	for _, m := range s.Mounts {
		mnt, warn, err := m.toEngine()
		if err != nil {
			return nil, nil, nil, nil, err
		}
		if warn != "" {
			warnings = append(warnings, warn)
		}
		hostCfg.Mounts = append(hostCfg.Mounts, mnt)
	}

	for path, options := range s.Tmpfs {
		if !strings.HasPrefix(path, "/") || strings.ContainsAny(path, ":,") ||
			strings.ContainsFunc(path+options, unicode.IsControl) {
			return nil, nil, nil, nil, fmt.Errorf("memory mount %q must be an absolute path inside the container, with its options on one line", path)
		}
		// The Engine passes these to the runtime as mount flags, and a
		// memory mount made a bind or a remount is a mount of something
		// else: none of them is a memory mount's option.
		for _, option := range strings.Split(options, ",") {
			switch strings.TrimSpace(option) {
			case "bind", "rbind", "remount":
				return nil, nil, nil, nil, fmt.Errorf("memory mount %q cannot take the option %s", path, strings.TrimSpace(option))
			}
		}
		if hostCfg.Tmpfs == nil {
			hostCfg.Tmpfs = map[string]string{}
		}
		hostCfg.Tmpfs[path] = options
	}

	for _, d := range s.Devices {
		perms := d.Permissions
		if perms == "" {
			perms = "rwm"
		}
		target := d.Container
		if target == "" {
			target = d.Host
		}
		hostCfg.Devices = append(hostCfg.Devices, container.DeviceMapping{
			PathOnHost:        d.Host,
			PathInContainer:   target,
			CgroupPermissions: perms,
		})
	}

	for _, limit := range s.Ulimits {
		hostCfg.Ulimits = append(hostCfg.Ulimits, &container.Ulimit{Name: limit.Name, Soft: limit.Soft, Hard: limit.Hard})
	}
	if len(s.Sysctls) > 0 {
		hostCfg.Sysctls = maps.Clone(s.Sysctls)
	}
	if s.GPUs != nil {
		hostCfg.DeviceRequests = append(hostCfg.DeviceRequests, container.DeviceRequest{
			Driver: s.GPUs.Driver, Count: s.GPUs.Count, DeviceIDs: slices.Clone(s.GPUs.DeviceIDs),
			Capabilities: [][]string{{"gpu"}},
		})
	}

	if s.Limits.MemoryMB > 0 {
		hostCfg.Memory = s.Limits.MemoryMB * 1024 * 1024
	}
	switch {
	case s.Limits.MemorySwapMB > 0:
		hostCfg.MemorySwap = s.Limits.MemorySwapMB * 1024 * 1024
	case s.Limits.MemorySwapMB == NoLimit && s.Limits.MemoryMB > 0:
		// --memory-swap -1: the memory is limited and the swap beside it is
		// not. With no memory limit there is no swap limit to lift.
		hostCfg.MemorySwap = -1
	}
	if err := s.Limits.applyCPU(&hostCfg.Resources); err != nil {
		return nil, nil, nil, nil, err
	}
	if err := s.Limits.applyCreateOnly(&hostCfg.Resources); err != nil {
		return nil, nil, nil, nil, err
	}
	if s.Limits.PidsLimit > 0 {
		limit := s.Limits.PidsLimit
		hostCfg.PidsLimit = &limit
	}
	if s.Limits.ShmSizeMB > 0 {
		hostCfg.ShmSize = s.Limits.ShmSizeMB * 1024 * 1024
	}
	if s.Limits.MemoryMB == 0 {
		warnings = append(warnings, "no memory limit is set, so this container can use every byte on the server and the kernel will pick which process to kill when it runs out.")
	}

	netCfg := &network.NetworkingConfig{EndpointsConfig: map[string]*network.EndpointSettings{}}
	switch {
	case s.NetworkMode != "":
		hostCfg.NetworkMode = container.NetworkMode(s.NetworkMode)
		if s.NetworkMode == "host" {
			warnings = append(warnings, "on the host's network the container shares every port on the server directly, and published ports are ignored.")
		}
	case len(s.Networks) > 0:
		hostCfg.NetworkMode = container.NetworkMode(s.Networks[0])
		netCfg.EndpointsConfig[s.Networks[0]] = s.endpoint(s.Networks[0])
	}
	if err := s.validateEndpoints(); err != nil {
		return nil, nil, nil, nil, err
	}
	s.Kept.apply(hostCfg)

	if s.Privileged {
		warnings = append(warnings, "privileged containers can reach every device on the server and are equivalent to root on the host.")
	}
	for _, cap := range s.CapAdd {
		if strings.EqualFold(cap, "SYS_ADMIN") || strings.EqualFold(cap, "ALL") {
			warnings = append(warnings, "adding "+cap+" is close to running privileged.")
		}
	}

	sort.Strings(warnings)
	return cfg, hostCfg, netCfg, warnings, nil
}

func (h *HealthSpec) toEngine() *container.HealthConfig {
	if h.Disable {
		return &container.HealthConfig{Test: []string{"NONE"}}
	}
	test := h.Test
	if len(test) == 1 {
		test = []string{"CMD-SHELL", test[0]}
	} else if len(test) > 1 && test[0] != "CMD" && test[0] != "CMD-SHELL" && test[0] != "NONE" {
		test = append([]string{"CMD"}, test...)
	}
	cfg := &container.HealthConfig{
		Test:    test,
		Retries: h.Retries,
	}
	if h.IntervalSec > 0 {
		cfg.Interval = time.Duration(h.IntervalSec) * time.Second
	}
	if h.TimeoutSec > 0 {
		cfg.Timeout = time.Duration(h.TimeoutSec) * time.Second
	}
	if h.StartPeriodSec > 0 {
		cfg.StartPeriod = time.Duration(h.StartPeriodSec) * time.Second
	}
	if h.StartIntervalSec > 0 {
		cfg.StartInterval = time.Duration(h.StartIntervalSec) * time.Second
	}
	return cfg
}

// applyCPU sets the CPU limit in the form the spec holds it: --cpus, or a
// quota over CPUPeriodUs. Docker refuses the two together.
func (l ResourceLimits) applyCPU(res *container.Resources) error {
	if l.CPUs <= 0 {
		return nil
	}
	period, quota := l.quota()
	if period == 0 {
		// NanoCPUs is the modern quota: 1.5 means one and a half cores, which
		// is the unit `docker run --cpus` takes and the only one an operator
		// should have to think in.
		res.NanoCPUs = int64(l.CPUs * 1e9)
		return nil
	}
	if period < 1000 || period > 1000000 || quota < 1000 {
		return errors.New("a CPU period is between 1000 and 1000000 microseconds, and the CPU limit has to come to at least 1000 of them")
	}
	res.CPUPeriod, res.CPUQuota = period, quota
	return nil
}

// applyCreateOnly sets the reservation, weight and pinning, which Docker
// takes in the same units the spec gives them.
func (l ResourceLimits) applyCreateOnly(res *container.Resources) error {
	if l.MemoryReservationMB < 0 || l.CPUShares < 0 || l.CPUPeriodUs < 0 {
		return errors.New("a memory reservation, CPU weight or CPU period cannot be negative")
	}
	if l.MemoryReservationMB > 0 {
		if l.MemoryReservationMB < 6 || l.MemoryReservationMB > math.MaxInt64/(1024*1024) {
			return errors.New("a memory reservation is at least 6 MiB")
		}
		if l.MemoryMB > 0 && l.MemoryReservationMB > l.MemoryMB {
			return errors.New("a memory reservation cannot be above the memory limit")
		}
		res.MemoryReservation = l.MemoryReservationMB * 1024 * 1024
	}
	res.CPUShares = l.CPUShares
	for _, set := range []string{l.CpusetCPUs, l.CpusetMems} {
		if set != "" && !cpusetRe.MatchString(set) {
			return fmt.Errorf("%q is not a list of processors or memory nodes, such as 0-3 or 0,2", set)
		}
	}
	res.CpusetCpus, res.CpusetMems = l.CpusetCPUs, l.CpusetMems
	return nil
}

var cpusetRe = regexp.MustCompile(`^[0-9]+(-[0-9]+)?(,[0-9]+(-[0-9]+)?)*$`)

// endpoint is the create call's settings for one network the spec joins:
// its aliases (NetworkAliases too, on the first) and its fixed addresses.
func (s ContainerSpec) endpoint(name string) *network.EndpointSettings {
	own := s.NetworkEndpoints[name]
	settings := &network.EndpointSettings{}
	if len(s.Networks) > 0 && name == s.Networks[0] {
		settings.Aliases = append(settings.Aliases, s.NetworkAliases...)
	}
	for _, alias := range own.Aliases {
		if !slices.Contains(settings.Aliases, alias) {
			settings.Aliases = append(settings.Aliases, alias)
		}
	}
	if own.IPv4Address != "" || own.IPv6Address != "" {
		settings.IPAMConfig = &network.EndpointIPAMConfig{IPv4Address: own.IPv4Address, IPv6Address: own.IPv6Address}
	}
	settings.MacAddress = own.MacAddress
	return settings
}

// endpointSet says an endpoint has settings of its own, which only the long
// form of --network and the map form of compose's networks can say.
func endpointSet(ep *network.EndpointSettings) bool {
	return len(ep.Aliases) > 0 || ep.IPAMConfig != nil || ep.MacAddress != ""
}

// validateEndpoints refuses settings for a network the container does not
// join, an address that is not one of its family, and a MAC address that is
// not one an Ethernet interface takes.
func (s ContainerSpec) validateEndpoints() error {
	for name, own := range s.NetworkEndpoints {
		if s.NetworkMode != "" || !slices.Contains(s.Networks, name) {
			return fmt.Errorf("there are settings for the network %s, which the container does not join", name)
		}
		for _, alias := range own.Aliases {
			if strings.TrimSpace(alias) == "" || strings.ContainsFunc(alias, unicode.IsSpace) {
				return fmt.Errorf("a name on the network %s has to be one word", name)
			}
		}
		if own.IPv4Address != "" {
			if addr, err := netip.ParseAddr(own.IPv4Address); err != nil || !addr.Is4() {
				return fmt.Errorf("%q is not an IPv4 address", own.IPv4Address)
			}
		}
		if own.IPv6Address != "" {
			if addr, err := netip.ParseAddr(own.IPv6Address); err != nil || !addr.Is6() || addr.Is4In6() {
				return fmt.Errorf("%q is not an IPv6 address", own.IPv6Address)
			}
		}
		if own.MacAddress != "" {
			if hw, err := net.ParseMAC(own.MacAddress); err != nil || len(hw) != 6 {
				return fmt.Errorf("%q is not a MAC address", own.MacAddress)
			}
		}
	}
	return nil
}

func (m MountSpec) toEngine() (mount.Mount, string, error) {
	target := strings.TrimSpace(m.Target)
	if target == "" || !strings.HasPrefix(target, "/") {
		return mount.Mount{}, "", fmt.Errorf("mount target %q must be an absolute path inside the container", m.Target)
	}
	switch m.Type {
	case "volume", "":
		name := strings.TrimSpace(m.Source)
		if name == "" {
			// An anonymous volume: Docker names it a 64-hex string nobody can
			// recognise later, which is how orphaned volumes accumulate.
			return mount.Mount{Type: mount.TypeVolume, Target: target, ReadOnly: m.ReadOnly},
				"an unnamed volume was created for " + target + ". It survives the container but is named as a random hash, so it is hard to identify later — give it a name if the data matters.", nil
		}
		return mount.Mount{Type: mount.TypeVolume, Source: name, Target: target, ReadOnly: m.ReadOnly}, "", nil
	case "bind":
		src := strings.TrimSpace(m.Source)
		if !strings.HasPrefix(src, "/") {
			return mount.Mount{}, "", fmt.Errorf("folder %q must be an absolute path on the server", m.Source)
		}
		warn := ""
		if !m.ReadOnly && isSensitiveHostPath(src) {
			warn = src + " is mounted writable. A container that can write there can take over the server."
		}
		return mount.Mount{
			Type:   mount.TypeBind,
			Source: src, Target: target, ReadOnly: m.ReadOnly,
			// CreateMountpoint matches what `docker run -v` does: a source
			// that does not exist yet is created rather than refused.
			BindOptions: &mount.BindOptions{CreateMountpoint: true},
		}, warn, nil
	case "tmpfs":
		mnt := mount.Mount{Type: mount.TypeTmpfs, Target: target}
		if m.SizeMB > 0 || m.Exec {
			mnt.TmpfsOptions = &mount.TmpfsOptions{SizeBytes: m.SizeMB * 1024 * 1024}
		}
		if m.Exec {
			mnt.TmpfsOptions.Options = [][]string{{"exec"}}
		}
		return mnt, "", nil
	default:
		return mount.Mount{}, "", fmt.Errorf("unknown mount type %q", m.Type)
	}
}

// isSensitiveHostPath marks the paths whose exposure to a container is the
// documented way to escape one. Advisory only — the API's capability check is
// what actually gates them.
func isSensitiveHostPath(p string) bool {
	clean := strings.TrimSuffix(p, "/")
	if clean == "" {
		return true // "/" itself
	}
	for _, s := range []string{
		"/", "/etc", "/root", "/boot", "/dev", "/proc", "/sys",
		"/var/run/docker.sock", "/run/docker.sock", "/var/lib/docker",
	} {
		if clean == strings.TrimSuffix(s, "/") {
			return true
		}
	}
	return false
}

func restartPolicy(name string, retries int) (container.RestartPolicy, error) {
	switch name {
	case "", "no", "none":
		return container.RestartPolicy{Name: container.RestartPolicyDisabled}, nil
	case "always":
		return container.RestartPolicy{Name: container.RestartPolicyAlways}, nil
	case "unless-stopped":
		return container.RestartPolicy{Name: container.RestartPolicyUnlessStopped}, nil
	case "on-failure":
		return container.RestartPolicy{Name: container.RestartPolicyOnFailure, MaximumRetryCount: retries}, nil
	default:
		return container.RestartPolicy{}, fmt.Errorf("unknown restart policy %q", name)
	}
}

// SpecOf reconstructs a spec from a container that already exists.
//
// This is what makes "duplicate", "edit and recreate" and "turn this into a
// compose file" possible at all: the Engine only stores the resolved config,
// so every one of those features starts by reading a container back into the
// shape the create form speaks.
func (c *Client) SpecOf(ctx context.Context, id string) (*ContainerSpec, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	insp, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return nil, err
	}
	return c.specFrom(ctx, insp), nil
}

func (c *Client) specFrom(ctx context.Context, insp container.InspectResponse) *ContainerSpec {
	spec := &ContainerSpec{
		Name:     strings.TrimPrefix(insp.Name, "/"),
		Env:      []EnvVar{},
		Ports:    []PortMapping{},
		Mounts:   []MountSpec{},
		Labels:   []LabelSpec{},
		Networks: []string{},
		Start:    true,
		Pull:     "missing",
	}
	if insp.Config != nil {
		spec.Image = insp.Config.Image
		spec.Hostname = insp.Config.Hostname
		spec.Domainname = insp.Config.Domainname
		if insp.Config.StopTimeout != nil {
			// The Engine takes any negative figure (--stop-timeout -5) and
			// reads each as -1 does, waiting as long as it takes; the spec
			// says that one way, so a replacement is not refused for it.
			timeout := max(*insp.Config.StopTimeout, -1)
			spec.StopTimeoutSec = &timeout
		}
		spec.User = insp.Config.User
		spec.WorkingDir = insp.Config.WorkingDir
		spec.TTY = insp.Config.Tty
		spec.OpenStdin = insp.Config.OpenStdin
		spec.StopSignal = insp.Config.StopSignal
		spec.Command = insp.Config.Cmd
		spec.Entrypoint = insp.Config.Entrypoint
		for _, e := range insp.Config.Env {
			name, value, _ := strings.Cut(e, "=")
			spec.Env = append(spec.Env, EnvVar{Name: name, Value: value})
		}
		for name, value := range insp.Config.Labels {
			// Compose's own labels describe a relationship to a project, not
			// a choice the operator made, and copying them into a new
			// container would make it look like part of a stack it is not in.
			if strings.HasPrefix(name, "com.docker.compose.") {
				continue
			}
			spec.Labels = append(spec.Labels, LabelSpec{Name: name, Value: value})
		}
		sort.Slice(spec.Labels, func(i, j int) bool { return spec.Labels[i].Name < spec.Labels[j].Name })
	}
	if insp.HostConfig != nil {
		hc := insp.HostConfig
		spec.Privileged = hc.Privileged
		spec.CapAdd = hc.CapAdd
		spec.CapDrop = hc.CapDrop
		spec.AutoRemove = hc.AutoRemove
		spec.ReadOnly = hc.ReadonlyRootfs
		spec.ExtraHosts = hc.ExtraHosts
		spec.DNS = hc.DNS
		spec.DNSSearch = hc.DNSSearch
		spec.DNSOptions = hc.DNSOptions
		if len(hc.Tmpfs) > 0 {
			spec.Tmpfs = maps.Clone(hc.Tmpfs)
		}
		spec.RestartPolicy = string(hc.RestartPolicy.Name)
		spec.MaxRetries = hc.RestartPolicy.MaximumRetryCount
		// Read back so an edit-and-recreate keeps it. Without this the round
		// trip quietly reset a capped container to Docker's unbounded default.
		if hc.LogConfig.Type != "" || len(hc.LogConfig.Config) != 0 {
			spec.Logging = LogConfig{Driver: hc.LogConfig.Type, Options: hc.LogConfig.Config}
		}
		if hc.Init != nil {
			spec.Init = *hc.Init
		}
		// Read as every page reads them (limits.go): a lifted limit is none,
		// and a quota set with --cpu-quota is cores like a --cpus.
		memory := memoryLimitOf(hc)
		spec.Limits = ResourceLimits{
			MemoryMB:            memory / (1024 * 1024),
			CPUs:                c.cpuLimit(ctx, hc),
			ShmSizeMB:           hc.ShmSize / (1024 * 1024),
			MemoryReservationMB: hc.MemoryReservation / (1024 * 1024),
			CPUShares:           hc.CPUShares,
			CpusetCPUs:          hc.CpusetCpus,
			CpusetMems:          hc.CpusetMems,
		}
		if spec.Limits.CPUs > 0 && quotaForm(hc) {
			spec.Limits.CPUPeriodUs = cpuPeriodOf(hc)
		}
		if hc.PidsLimit != nil {
			spec.Limits.PidsLimit = *hc.PidsLimit
		}
		spec.Limits.MemorySwapMB = chosenSwapMB(memory, hc.MemorySwap)
		for _, d := range hc.Devices {
			spec.Devices = append(spec.Devices, DeviceSpec{
				Host: d.PathOnHost, Container: d.PathInContainer, Permissions: d.CgroupPermissions,
			})
		}
		for _, limit := range hc.Ulimits {
			if limit != nil {
				spec.Ulimits = append(spec.Ulimits, Ulimit{Name: limit.Name, Soft: limit.Soft, Hard: limit.Hard})
			}
		}
		if len(hc.Sysctls) > 0 {
			spec.Sysctls = maps.Clone(hc.Sysctls)
		}
		for _, request := range hc.DeviceRequests {
			if gpuRequest(request) {
				spec.GPUs = &GPURequest{Driver: request.Driver, Count: request.Count, DeviceIDs: slices.Clone(request.DeviceIDs)}
				break
			}
		}
		mode := string(hc.NetworkMode)
		if mode == "host" || mode == "none" || strings.HasPrefix(mode, "container:") {
			spec.NetworkMode = mode
		}
		for portSpec, bindings := range hc.PortBindings {
			for _, b := range bindings {
				hostPort, _ := strconv.Atoi(b.HostPort)
				spec.Ports = append(spec.Ports, PortMapping{
					HostIP: b.HostIP, HostPort: hostPort,
					ContainerPort: portSpec.Int(), Protocol: portSpec.Proto(),
				})
			}
		}
		for _, m := range hc.Mounts {
			ms := MountSpec{Type: string(m.Type), Source: m.Source, Target: m.Target, ReadOnly: m.ReadOnly}
			if m.TmpfsOptions != nil {
				ms.SizeMB = m.TmpfsOptions.SizeBytes / (1024 * 1024)
			}
			spec.Mounts = append(spec.Mounts, ms)
		}
	}
	// A container created by `docker run -v` carries its mounts in Binds
	// rather than Mounts, and reading only the latter loses every volume on
	// anything not created through this dashboard.
	if len(spec.Mounts) == 0 {
		for _, m := range insp.Mounts {
			spec.Mounts = append(spec.Mounts, MountSpec{
				Type: string(m.Type), Source: mountSource(m.Type, m.Name, m.Source),
				Target: m.Destination, ReadOnly: !m.RW,
			})
		}
	}
	if insp.Config != nil {
		spec.Health = c.chosenHealth(ctx, insp.Image, insp.Config.Healthcheck)
	}
	if insp.NetworkSettings != nil && spec.NetworkMode == "" {
		for name := range insp.NetworkSettings.Networks {
			spec.Networks = append(spec.Networks, name)
		}
		sort.Strings(spec.Networks)
	}
	sort.Slice(spec.Ports, func(i, j int) bool { return spec.Ports[i].ContainerPort < spec.Ports[j].ContainerPort })
	sort.Slice(spec.Mounts, func(i, j int) bool { return spec.Mounts[i].Target < spec.Mounts[j].Target })
	return spec
}

// gpuRequest says a device request asks for GPUs, as --gpus writes one.
func gpuRequest(request container.DeviceRequest) bool {
	for _, set := range request.Capabilities {
		if slices.Contains(set, "gpu") {
			return true
		}
	}
	return false
}

// ContainerRuntimes are the OCI runtimes the daemon offers (`docker info`),
// by name: runc everywhere, nvidia where the NVIDIA Container Toolkit
// registered itself.
func (c *Client) ContainerRuntimes(ctx context.Context) ([]string, error) {
	info, err := c.Info(ctx)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(info.Runtimes))
	for name := range info.Runtimes {
		names = append(names, name)
	}
	sort.Strings(names)
	return names, nil
}

func mountSource(kind mount.Type, name, source string) string {
	if kind == mount.TypeVolume && name != "" {
		return name
	}
	return source
}

// RecreateOptions describes an in-place replacement of a container.
type RecreateOptions struct {
	// PullLatest re-pulls the image tag first, which is the whole point of
	// the operation for anything tracking :latest.
	PullLatest bool `json:"pullLatest"`
	// Spec, when set, replaces the container's configuration instead of
	// reusing it. This is "edit a running container", which Docker does not
	// support and which every operator assumes exists.
	Spec *ContainerSpec `json:"spec,omitempty"`
	// BeforeStart is run on the replacement before it is started.
	BeforeStart BeforeStart `json:"-"`
	// KeepRunState starts the replacement only if the container was running,
	// and leaves the replacement of a stopped one created, as `docker create`
	// would: the Docker page's replace and update, which change a container
	// and not whether it runs. Unset, the replacement is started whatever the
	// container was, which the database paths need of a server they go on to
	// reach. Never a request's to set: the route decides it.
	KeepRunState bool `json:"-"`
}

// ErrBeingReplaced is a second replacement of a container asked for while
// the first is still under way (a long stop, a slow start).
var ErrBeingReplaced = errors.New("this container is being replaced already")

// Recreate replaces a container with a new one from the same (or an edited)
// configuration.
//
// Docker has no notion of editing a container: every field but a handful of
// resource limits is fixed at creation. The universal workaround is to destroy
// and recreate, which is fine right up until the create fails and the
// operator is left with nothing where their service used to be. So the old
// container is renamed aside rather than removed, and is restored if anything
// after that point goes wrong. It is only deleted once the replacement is
// in its place: running, or created and left stopped (KeepRunState).
func (c *Client) Recreate(ctx context.Context, id string, opts RecreateOptions, progress chan<- PullProgress) (*CreateResult, error) {
	defer c.forgetDiskUsage()
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	insp, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return nil, err
	}
	// Pin the inspected identity before renaming; a caller may have supplied
	// the current name, which can refer to a different container afterwards.
	if insp.ID == "" {
		return nil, errors.New("Docker returned no container identity")
	}
	id = insp.ID
	if insp.Config != nil && insp.Config.Labels[labelProject] != "" {
		return nil, fmt.Errorf("%w (%s). Redeploying the stack is what keeps compose and the Engine agreeing about what exists",
			ErrComposeManaged, insp.Config.Labels[labelProject])
	}
	// One replacement of a container at a time. A second, asked for while
	// the first waits on a long stop, would read the container under its
	// parking name and leave two replacements running on the same volumes.
	if _, busy := c.replacing.LoadOrStore(id, struct{}{}); busy {
		// By the name it is known by, not the parking name it has meanwhile.
		known, _, _ := strings.Cut(strings.TrimPrefix(insp.Name, "/"), "_jd_replaced_")
		return nil, fmt.Errorf("%w: %s. Wait for that one to finish", ErrBeingReplaced, known)
	}
	defer c.replacing.Delete(id)
	wasRunning := insp.State != nil && insp.State.Running

	spec := opts.Spec
	if spec == nil {
		spec, _, err = c.ReplacementSpec(ctx, id)
		if err != nil {
			return nil, err
		}
	}
	name := strings.TrimPrefix(insp.Name, "/")
	spec.Name = name
	// A paused or restarting container reads as running, and is started.
	spec.Start = wasRunning || !opts.KeepRunState
	if opts.PullLatest {
		spec.Pull = "always"
	}

	if strings.TrimSpace(spec.Image) == "" {
		return nil, errors.New("an image is required")
	}
	if _, _, _, _, err := spec.toEngine(); err != nil {
		return nil, err
	}

	// A container created with --rm deletes itself the moment it stops, so
	// there is no version of this that can put it back if the replacement
	// fails to build. Refusing is the honest answer; the alternative is
	// destroying something on the operator's behalf and telling them
	// afterwards.
	if insp.HostConfig != nil && insp.HostConfig.AutoRemove {
		return nil, fmt.Errorf(
			"%s is set to remove itself when it stops, so it cannot be replaced in place — there would be nothing to put back if the new one failed to start. Create the replacement under a new name instead", name)
	}

	// The image before anything is touched, while the container still runs
	// in its place: a slow pull lengthens no outage, and one that fails (a
	// tag that does not exist, a registry that is down) leaves the container
	// as it was. create then finds it on the server and pulls nothing.
	spec.Image = ImageRef(spec.Image)
	if err := c.ensureImage(ctx, spec.Image, spec.Pull == "always", progress); err != nil {
		return nil, fmt.Errorf("%w; %s was left as it was", err, name)
	}
	spec.Pull = "missing"

	// From the rename on, the replacement is carried to its end or put back
	// whether or not the caller is still there to hear it: the daemon
	// finishes a stop after the request asking for it gives up, so one cut
	// short at the stop would put back a container that then stops, and say
	// it was restored. The caller's deadline still bounds it (stopWait).
	ctx, cancel := carriedThrough(ctx)
	defer cancel()

	// Docker's rename atomically reserves a fresh parking name. A collision is
	// retried; it never grants permission to remove the container owning it.
	var parked string
	for attempt := 0; attempt < 3; attempt++ {
		var suffix [12]byte
		if _, err := rand.Read(suffix[:]); err != nil {
			return nil, err
		}
		parked = name + "_jd_replaced_" + hex.EncodeToString(suffix[:])
		err = cli.ContainerRename(ctx, id, parked)
		if err == nil {
			break
		}
		if !cerrdefs.IsConflict(err) {
			return nil, fmt.Errorf("could not set %s aside: %w", name, err)
		}
	}
	if err != nil {
		return nil, fmt.Errorf("could not reserve a parking name for %s: %w", name, err)
	}

	restore := func(cause error, candidate *CreateResult) error {
		cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
		defer cancel()
		if candidate != nil && candidate.ID != "" && candidate.ID != id {
			if err := cli.ContainerRemove(cleanupCtx, candidate.ID, container.RemoveOptions{Force: true}); err != nil && !cerrdefs.IsNotFound(err) {
				return fmt.Errorf("replacement failed: %v; original is parked as %s and candidate cleanup failed: %w", cause, parked, err)
			}
		}
		if err := cli.ContainerRename(cleanupCtx, id, name); err != nil {
			return fmt.Errorf("replacement failed: %v; original is parked as %s and its name could not be restored: %w", cause, parked, err)
		}
		if wasRunning {
			if err := cli.ContainerStart(cleanupCtx, id, container.StartOptions{}); err != nil {
				return fmt.Errorf("replacement failed: %v; original name restored but restarting it failed: %w", cause, err)
			}
		}
		return fmt.Errorf("original container restored after replacement failed: %w", cause)
	}
	if wasRunning {
		timeout := stopWait(ctx, insp.Config)
		if err := cli.ContainerStop(ctx, id, container.StopOptions{Timeout: &timeout}); err != nil {
			return nil, restore(fmt.Errorf("could not stop %s: %w", name, err), nil)
		}
	}
	res, err := c.create(ctx, *spec, progress, opts.BeforeStart)
	if err != nil {
		return nil, restore(err, res)
	}

	// Only now is the original expendable. Its anonymous volumes are kept:
	// the replacement is using the named ones, and an anonymous volume that
	// held data is unrecoverable once removed.
	if err := cli.ContainerRemove(ctx, id, container.RemoveOptions{Force: true}); err != nil {
		res.Warnings = append(res.Warnings,
			fmt.Sprintf("the replacement is in its place, but the old container could not be removed and is parked as %s: %v", parked, err))
	}
	return res, nil
}

// carriedThrough is ctx without its cancellation, held to its deadline, or to
// a quarter of an hour (the Docker page's own) when it has none: a stop that
// waits as long as it takes is then never waited on for good.
func carriedThrough(ctx context.Context) (context.Context, context.CancelFunc) {
	deadline, ok := ctx.Deadline()
	if !ok {
		deadline = time.Now().Add(15 * time.Minute)
	}
	return context.WithDeadline(context.WithoutCancel(ctx), deadline)
}

// stopWait is how long a replacement gives the old container to stop, in
// seconds: ten, or longer when the container asked for longer, as long as it
// takes (-1) included, since a database given a minute to flush is not to be
// killed at ten because it is being replaced rather than stopped. Never past
// the caller's deadline less a minute for the replacement itself: the daemon
// carries a stop on after the request gives up, and the container put back
// would go on stopping, and stay stopped, after it was said to be restored.
func stopWait(ctx context.Context, cfg *container.Config) int {
	const least, forReplacement = 10, 60 * time.Second
	wait, forever := least, false
	if cfg != nil && cfg.StopTimeout != nil {
		forever = *cfg.StopTimeout < 0
		wait = max(wait, *cfg.StopTimeout)
	}
	deadline, bounded := ctx.Deadline()
	if !bounded {
		if forever {
			return -1
		}
		return wait
	}
	left := int((time.Until(deadline) - forReplacement) / time.Second)
	if forever || wait > left {
		wait = max(least, left)
	}
	return wait
}

// ValidateResourceUpdate checks a limits update before anything is read: each
// figure is positive, zero for "leave it", or NoLimit for memory and CPU.
func ValidateResourceUpdate(limits ResourceLimits) error {
	memory, cpus := limits.MemoryMB, limits.CPUs
	if memory < NoLimit || (memory > 0 && memory < 6) || memory > math.MaxInt64/(2*1024*1024) ||
		limits.MemorySwapMB < 0 || limits.MemorySwapMB > math.MaxInt64/(1024*1024) ||
		math.IsNaN(cpus) || math.IsInf(cpus, 0) || (cpus < 0 && cpus != NoLimit) || cpus >= float64(math.MaxInt64)/1e9 ||
		limits.PidsLimit < 0 {
		return errors.New("limits must be valid positive values, or -1 to lift a memory or CPU limit; memory must be at least 6 MiB")
	}
	if limits.createOnly() {
		return errors.New("a memory reservation, CPU weight, CPU pinning or CPU period is set when the container is made; edit the container to change one")
	}
	if memory == NoLimit && limits.MemorySwapMB > 0 {
		return errors.New("a swap limit needs a memory limit beside it")
	}
	if memory == 0 && limits.MemorySwapMB == 0 && cpus == 0 && limits.PidsLimit == 0 {
		return errors.New("choose a memory, CPU, swap or process limit")
	}
	return nil
}

// UpdateResources changes the limits on a container that is already running.
//
// Docker can change resources and restart policies in place. Exposing limits
// separately from Recreate means an operator who put a memory limit on
// something and got it wrong should not have to destroy the container to fix
// the number, or to take it off (NoLimit; limits.go says how).
func (c *Client) UpdateResources(ctx context.Context, id string, limits ResourceLimits) ([]string, error) {
	if err := ValidateResourceUpdate(limits); err != nil {
		return nil, err
	}
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	inspected, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return nil, err
	}
	hc := inspected.HostConfig
	if hc == nil {
		hc = &container.HostConfig{}
	}
	res := container.Resources{}
	if err := memoryUpdate(&res, hc, limits); err != nil {
		return nil, err
	}
	if err := c.cpuUpdate(ctx, &res, hc, limits.CPUs); err != nil {
		return nil, err
	}
	if limits.PidsLimit > 0 {
		pids := limits.PidsLimit
		res.PidsLimit = &pids
	}
	out, err := cli.ContainerUpdate(ctx, id, container.UpdateConfig{Resources: res})
	c.inspections.forget(inspected.ID)
	if err != nil {
		return nil, err
	}
	return orEmpty(out.Warnings), nil
}

// memoryUpdate is the memory half of a limits update.
func memoryUpdate(res *container.Resources, hc *container.HostConfig, limits ResourceLimits) error {
	switch {
	case limits.MemoryMB == NoLimit:
		if memoryLimitOf(hc) > 0 {
			res.Memory, res.MemorySwap = liftedMemory, liftedSwap
		}
		return nil
	case limits.MemoryMB > 0:
		res.Memory = limits.MemoryMB * 1024 * 1024
		if limits.MemorySwapMB == 0 {
			// Engine update validates against the old total memory+swap limit.
			// Preserve existing swap headroom, or Docker's twice-the-memory
			// default on a container with no limit (lifted ones included),
			// when only RAM was selected.
			res.MemorySwap = 2 * res.Memory
			switch {
			case hc.MemorySwap == -1:
				res.MemorySwap = -1
			case memoryLimitOf(hc) > 0 && hc.MemorySwap > 0:
				headroom := max(int64(0), hc.MemorySwap-hc.Memory)
				if headroom > math.MaxInt64-res.Memory {
					return errors.New("combined memory and swap limit is too large")
				}
				res.MemorySwap = res.Memory + headroom
			}
		}
	}
	if limits.MemorySwapMB > 0 {
		res.MemorySwap = limits.MemorySwapMB * 1024 * 1024
	}
	return nil
}

// cpuUpdate is the processor half, in the form the container already holds
// its limit in (quotaForm): Docker refuses --cpus on a container with a quota
// and the reverse.
func (c *Client) cpuUpdate(ctx context.Context, res *container.Resources, hc *container.HostConfig, cpus float64) error {
	switch {
	case cpus == NoLimit && hc.NanoCPUs > 0:
		// --cpus cannot go back to zero; every core the machine has is the
		// same as none, and is the most the daemon accepts.
		_, hostCPUs := c.HostCapacity(ctx)
		if hostCPUs <= 0 {
			return errors.New("the server's processor count could not be read, so the CPU limit cannot be lifted")
		}
		if every := int64(hostCPUs) * 1e9; hc.NanoCPUs < every {
			res.NanoCPUs = every
		}
	case cpus == NoLimit:
		if hc.CPUQuota > 0 {
			res.CPUQuota = -1
		}
	case cpus > 0 && quotaForm(hc):
		period := hc.CPUPeriod
		if period <= 0 {
			period = defaultCPUPeriod
			res.CPUPeriod = period
		}
		res.CPUQuota = int64(math.Round(cpus * float64(period)))
	case cpus > 0:
		res.NanoCPUs = int64(cpus * 1e9)
	}
	return nil
}

func ValidateRestartPolicyUpdate(name string, retries int) error {
	if name == "" {
		return errors.New("policy is required")
	}
	if retries < 0 || (name != "on-failure" && retries != 0) {
		return errors.New("retry count applies only to on-failure and cannot be negative")
	}
	_, err := restartPolicy(name, retries)
	return err
}

func (c *Client) UpdateRestartPolicy(ctx context.Context, id, name string, retries int) ([]string, error) {
	if err := ValidateRestartPolicyUpdate(name, retries); err != nil {
		return nil, err
	}
	policy, _ := restartPolicy(name, retries)
	cli, err := c.api(ctx)
	if err != nil {
		return nil, err
	}
	inspected, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return nil, err
	}
	if inspected.Config != nil && inspected.Config.Labels["com.docker.compose.project"] != "" {
		return nil, errors.New("Compose owns this restart policy; edit its service configuration so the change survives deployment")
	}
	if inspected.HostConfig != nil && inspected.HostConfig.AutoRemove && !policy.IsNone() {
		return nil, errors.New("auto-remove containers cannot have a restart policy")
	}
	out, err := cli.ContainerUpdate(ctx, id, container.UpdateConfig{RestartPolicy: policy})
	c.inspections.forget(inspected.ID)
	if err != nil {
		return nil, err
	}
	return orEmpty(out.Warnings), nil
}

func (c *Client) Rename(ctx context.Context, id, name string) error {
	cli, err := c.api(ctx)
	if err != nil {
		return err
	}
	if !validContainerName(name) {
		return errors.New("a container name may contain letters, digits, and _ . - after the first character")
	}
	return cli.ContainerRename(ctx, id, name)
}

// Concrete bindings survive stop/start; Docker's empty published-port setting
// allocates a different number on each start and would invalidate saved routes.
func relocateBindings(ports nat.PortMap) error {
	groups := map[string][]struct {
		port  nat.Port
		index int
	}{}
	for port, bindings := range ports {
		for index, binding := range bindings {
			groups[binding.HostPort] = append(groups[binding.HostPort], struct {
				port  nat.Port
				index int
			}{port, index})
		}
	}
	keys := make([]string, 0, len(groups))
	for key := range groups {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	reserved := map[int]bool{}
	for _, key := range keys {
		preferred, _ := strconv.Atoi(key)
		preferred = max(1024, preferred)
		selected, err := portalloc.Select(preferred, 1024, reserved, func(candidate int) error {
			for _, entry := range groups[key] {
				binding := ports[entry.port][entry.index]
				if err := portalloc.Available(binding.HostIP, entry.port.Proto(), candidate); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		reserved[selected] = true
		for _, entry := range groups[key] {
			bindings := ports[entry.port]
			bindings[entry.index].HostPort = strconv.Itoa(selected)
			ports[entry.port] = bindings
		}
	}
	return nil
}
