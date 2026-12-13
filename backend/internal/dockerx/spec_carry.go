package dockerx

import (
	"context"
	"fmt"
	"maps"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
	"github.com/docker/go-connections/nat"
)

// Replacing a container in place.
//
// SpecOf reads a container back as the settings somebody chose, and every
// caller that makes *another* container from it (a database copy, a
// rehearsal, a pooler beside its server) wants exactly that. Replacing the
// container itself wants more: the names other containers reach it by and its
// fixed addresses, which a copy running beside it must not take; the
// anonymous volumes its data is in; ports it exposes that its image does not;
// and what it was given of the host. ReplacementSpec reads all of that, and
// names in plain words what it still cannot carry, so the operator hears it
// before the old container goes rather than finding out afterwards.

// KeptSettings are what a container was given of the host beyond the spec's
// own fields: security options, shared namespaces, its runtime, extra groups
// and device rules. A replacement keeps them exactly as they were, and they
// have no JSON name, so no request can add one or widen one; a spec read for
// any other purpose has none.
type KeptSettings struct {
	SecurityOpt       []string
	PidMode           string
	IpcMode           string
	UTSMode           string
	UsernsMode        string
	CgroupnsMode      string
	Runtime           string
	CgroupParent      string
	GroupAdd          []string
	DeviceCgroupRules []string
	// DeviceRequests are the ones GPUs does not hold: requests for other
	// devices, and GPU requests past the first.
	DeviceRequests []container.DeviceRequest
	OomScoreAdj    int
	OomKillDisable bool
}

// keptOf reads a container's KeptSettings, nil when it has none. The
// daemon's own defaults (a private IPC and cgroup namespace, the runc
// runtime) are left out, so a plain container keeps nothing and its preview
// says nothing about them.
func keptOf(hc *container.HostConfig) *KeptSettings {
	if hc == nil {
		return nil
	}
	k := KeptSettings{
		SecurityOpt:       slices.Clone(hc.SecurityOpt),
		PidMode:           string(hc.PidMode),
		UTSMode:           string(hc.UTSMode),
		UsernsMode:        string(hc.UsernsMode),
		CgroupParent:      hc.CgroupParent,
		GroupAdd:          slices.Clone(hc.GroupAdd),
		DeviceCgroupRules: slices.Clone(hc.DeviceCgroupRules),
		OomScoreAdj:       hc.OomScoreAdj,
		OomKillDisable:    hc.OomKillDisable != nil && *hc.OomKillDisable,
	}
	if mode := string(hc.IpcMode); mode != "private" {
		k.IpcMode = mode
	}
	if mode := string(hc.CgroupnsMode); mode != "private" {
		k.CgroupnsMode = mode
	}
	if hc.Runtime != "runc" {
		k.Runtime = hc.Runtime
	}
	gpus := false
	for _, request := range hc.DeviceRequests {
		if gpuRequest(request) && !gpus {
			gpus = true // SpecOf reads the first into GPUs
			continue
		}
		k.DeviceRequests = append(k.DeviceRequests, request)
	}
	if len(k.SecurityOpt) == 0 && k.PidMode == "" && k.IpcMode == "" && k.UTSMode == "" &&
		k.UsernsMode == "" && k.CgroupnsMode == "" && k.Runtime == "" && k.CgroupParent == "" &&
		len(k.GroupAdd) == 0 && len(k.DeviceCgroupRules) == 0 && len(k.DeviceRequests) == 0 &&
		k.OomScoreAdj == 0 && !k.OomKillDisable {
		return nil
	}
	return &k
}

// apply writes the kept settings into a create call. A security option the
// spec already set (no-new-privileges, in either spelling) is not repeated.
func (k *KeptSettings) apply(hc *container.HostConfig) {
	if k == nil {
		return
	}
	for _, opt := range k.SecurityOpt {
		if !slices.ContainsFunc(hc.SecurityOpt, func(have string) bool { return sameSecurityOpt(have, opt) }) {
			hc.SecurityOpt = append(hc.SecurityOpt, opt)
		}
	}
	hc.PidMode = container.PidMode(k.PidMode)
	hc.IpcMode = container.IpcMode(k.IpcMode)
	hc.UTSMode = container.UTSMode(k.UTSMode)
	hc.UsernsMode = container.UsernsMode(k.UsernsMode)
	hc.CgroupnsMode = container.CgroupnsMode(k.CgroupnsMode)
	hc.Runtime = k.Runtime
	hc.CgroupParent = k.CgroupParent
	hc.GroupAdd = slices.Clone(k.GroupAdd)
	hc.DeviceCgroupRules = slices.Clone(k.DeviceCgroupRules)
	hc.DeviceRequests = append(hc.DeviceRequests, k.DeviceRequests...)
	hc.OomScoreAdj = k.OomScoreAdj
	if k.OomKillDisable {
		disable := true
		hc.OomKillDisable = &disable
	}
}

// cdiDevices are the kept device requests a CDI name made (--device
// vendor.com/class=name), the only ones a flag can say.
func (k *KeptSettings) cdiDevices() []string {
	if k == nil {
		return nil
	}
	var ids []string
	for _, request := range k.DeviceRequests {
		if request.Driver == "cdi" {
			ids = append(ids, request.DeviceIDs...)
		}
	}
	return ids
}

// WidensHostAccess says the kept settings give the container more of the
// host than a plain one has, which is the API's to gate as it gates a
// privileged spec. No-new-privileges narrows, and a shareable IPC namespace
// only lets other containers join this one's.
func (k *KeptSettings) WidensHostAccess() bool {
	if k == nil {
		return false
	}
	for _, opt := range k.SecurityOpt {
		if !noNewPrivileges(opt) {
			return true
		}
	}
	return k.PidMode != "" || k.UTSMode != "" || k.UsernsMode != "" || k.Runtime != "" ||
		k.CgroupParent != "" || k.CgroupnsMode == "host" ||
		k.IpcMode == "host" || strings.HasPrefix(k.IpcMode, "container:") ||
		len(k.GroupAdd) > 0 || len(k.DeviceCgroupRules) > 0 || len(k.DeviceRequests) > 0 ||
		k.OomScoreAdj < 0 || k.OomKillDisable
}

func sameSecurityOpt(a, b string) bool {
	return a == b || (noNewPrivileges(a) && noNewPrivileges(b))
}

func noNewPrivileges(opt string) bool {
	switch opt {
	case "no-new-privileges", "no-new-privileges:true", "no-new-privileges=true":
		return true
	}
	return false
}

// KeepHostSettings gives an edited spec what its container had and no
// request can carry: ulimits, sysctls, GPUs and the kept settings, exactly as
// they were. The Docker page's editor speaks only the spec's JSON names, so a
// spec it sends back has none of them, and replacing the container from it
// would otherwise drop them without a word.
func (s *ContainerSpec) KeepHostSettings(current *ContainerSpec) {
	if current == nil {
		return
	}
	s.Ulimits = slices.Clone(current.Ulimits)
	s.Sysctls = maps.Clone(current.Sysctls)
	s.GPUs = nil
	if current.GPUs != nil {
		gpus := *current.GPUs
		gpus.DeviceIDs = slices.Clone(gpus.DeviceIDs)
		s.GPUs = &gpus
	}
	s.Kept = current.Kept
}

// ReplacementSpec is SpecOf for replacing the container in place, with what
// it still cannot carry in plain words (empty when nothing).
func (c *Client) ReplacementSpec(ctx context.Context, id string) (*ContainerSpec, []string, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return nil, nil, err
	}
	insp, err := cli.ContainerInspect(ctx, id)
	if err != nil {
		return nil, nil, err
	}
	spec := c.specFrom(ctx, insp)
	// A replacement keeps whether the container runs (KeepRunState), and the
	// spec the editor reads says so rather than "start" for a stopped one.
	spec.Start = insp.State != nil && insp.State.Running
	dropped := []string{}

	if insp.HostConfig != nil {
		spec.Kept = keptOf(insp.HostConfig)
		dropped = append(dropped, uncarriedHostSettings(insp.HostConfig)...)
	}

	// Its own settings on each network: the names it answers by and a fixed
	// address. The Engine of API 1.44 and older adds the short id to the
	// aliases itself, so that one is not read as chosen.
	if spec.NetworkMode == "" && insp.NetworkSettings != nil {
		for _, name := range spec.Networks {
			ep := insp.NetworkSettings.Networks[name]
			if ep == nil {
				continue
			}
			own := EndpointSpec{}
			for _, alias := range ep.Aliases {
				if len(insp.ID) >= 12 && alias == insp.ID[:12] {
					continue
				}
				own.Aliases = append(own.Aliases, alias)
			}
			if ep.IPAMConfig != nil {
				own.IPv4Address, own.IPv6Address = ep.IPAMConfig.IPv4Address, ep.IPAMConfig.IPv6Address
				if len(ep.IPAMConfig.LinkLocalIPs) > 0 {
					dropped = append(dropped, "the link-local addresses on the network "+name)
				}
			}
			if len(own.Aliases) > 0 || own.IPv4Address != "" || own.IPv6Address != "" {
				if spec.NetworkEndpoints == nil {
					spec.NetworkEndpoints = map[string]EndpointSpec{}
				}
				spec.NetworkEndpoints[name] = own
			}
			if len(ep.DriverOpts) > 0 {
				dropped = append(dropped, "the driver options on the network "+name)
			}
			if len(ep.Links) > 0 {
				dropped = append(dropped, "the links on the network "+name)
			}
			if ep.GwPriority != 0 {
				dropped = append(dropped, "the gateway priority on the network "+name)
			}
		}
	}

	// A MAC address it was given. API 1.51, the newest this client speaks,
	// reports the one asked for at creation as Config.MacAddress, for the
	// network it was created on, and nothing when Docker chose one; 1.52
	// dropped the field. One chosen for a network joined later reads the
	// same as one Docker chose, so only this one can be kept.
	if mac := configMAC(insp.Config); mac != "" && insp.HostConfig != nil {
		primary := string(insp.HostConfig.NetworkMode)
		if primary == "default" {
			primary = "bridge"
		}
		if spec.NetworkMode == "" && slices.Contains(spec.Networks, primary) {
			if spec.NetworkEndpoints == nil {
				spec.NetworkEndpoints = map[string]EndpointSpec{}
			}
			own := spec.NetworkEndpoints[primary]
			own.MacAddress = mac
			spec.NetworkEndpoints[primary] = own
		} else {
			dropped = append(dropped, "the MAC address "+mac)
		}
	}

	// Every mount it has, not only the ones it was made with as --mount: a
	// -v beside them, and the anonymous volumes its image declares, which a
	// replacement would otherwise get new and empty while the data stays in
	// the old ones.
	covered := map[string]bool{}
	for _, m := range spec.Mounts {
		covered[m.Target] = true
	}
	for target := range spec.Tmpfs {
		covered[target] = true
	}
	for _, m := range insp.Mounts {
		if covered[m.Destination] {
			continue
		}
		covered[m.Destination] = true
		spec.Mounts = append(spec.Mounts, MountSpec{
			Type: string(m.Type), Source: mountSource(m.Type, m.Name, m.Source),
			Target: m.Destination, ReadOnly: !m.RW,
		})
	}
	sort.Slice(spec.Mounts, func(i, j int) bool { return spec.Mounts[i].Target < spec.Mounts[j].Target })
	dropped = append(dropped, uncarriedMountOptions(insp.HostConfig, insp.Mounts)...)

	// Ports it exposes and does not publish, past the ones its image exposes
	// (which a replacement gets from the image).
	if insp.Config != nil && len(insp.Config.ExposedPorts) > 0 {
		fromImage := map[string]bool{}
		if img, err := cli.ImageInspect(ctx, insp.Image); err == nil && img.Config != nil {
			for port := range img.Config.ExposedPorts {
				fromImage[port] = true
			}
		}
		for port := range insp.Config.ExposedPorts {
			if fromImage[string(port)] || hasPort(spec.Ports, port) {
				continue
			}
			spec.Ports = append(spec.Ports, PortMapping{ContainerPort: port.Int(), Protocol: port.Proto()})
		}
		sort.Slice(spec.Ports, func(i, j int) bool { return spec.Ports[i].ContainerPort < spec.Ports[j].ContainerPort })
	}
	if insp.HostConfig != nil {
		dropped = append(dropped, unpinnedPublications(insp.HostConfig.PortBindings)...)
	}
	return spec, dropped, nil
}

// unpinnedPublications names the ports published on a host port Docker
// picks (`-p 8080`, `-p 127.0.0.1::8080`) or on a range of them: the spec's
// host port is one number, and zero is "exposed, not published", so a
// replacement exposes such a port and publishes it nowhere.
func unpinnedPublications(bindings nat.PortMap) []string {
	out := []string{}
	for port, list := range bindings {
		for _, b := range list {
			if n, err := strconv.Atoi(b.HostPort); err == nil && n > 0 {
				continue
			}
			where := "a host port Docker picks"
			if b.HostPort != "" && b.HostPort != "0" {
				where = "one of the host ports " + b.HostPort
			}
			out = append(out, fmt.Sprintf("publishing port %s on %s", port, where))
		}
	}
	// One line for one port published on two addresses Docker picks for.
	sort.Strings(out)
	return slices.Compact(out)
}

func hasPort(ports []PortMapping, port nat.Port) bool {
	for _, p := range ports {
		proto := strings.ToLower(p.Protocol)
		if proto == "" {
			proto = "tcp"
		}
		if p.ContainerPort == port.Int() && proto == port.Proto() {
			return true
		}
	}
	return false
}

// uncarriedHostSettings names what a container has that neither the spec
// nor the kept settings hold.
func uncarriedHostSettings(hc *container.HostConfig) []string {
	out := []string{}
	for _, link := range hc.Links {
		// The Engine stores a link as "/target:/this/alias".
		target, _, _ := strings.Cut(link, ":")
		out = append(out, "the link to the container "+strings.TrimPrefix(target, "/"))
	}
	if hc.PublishAllPorts {
		out = append(out, "publishing every exposed port on a random host port")
	}
	if hc.MemorySwappiness != nil && *hc.MemorySwappiness >= 0 {
		out = append(out, fmt.Sprintf("the memory swappiness of %d", *hc.MemorySwappiness))
	}
	if hc.BlkioWeight != 0 || len(hc.BlkioWeightDevice) > 0 || len(hc.BlkioDeviceReadBps) > 0 ||
		len(hc.BlkioDeviceWriteBps) > 0 || len(hc.BlkioDeviceReadIOps) > 0 || len(hc.BlkioDeviceWriteIOps) > 0 {
		out = append(out, "the disk weight and disk read and write limits")
	}
	if hc.CPURealtimePeriod != 0 || hc.CPURealtimeRuntime != 0 {
		out = append(out, "the real-time CPU allowance")
	}
	if len(hc.StorageOpt) > 0 {
		out = append(out, "the storage driver options")
	}
	if len(hc.Annotations) > 0 {
		out = append(out, "the runtime annotations")
	}
	if hc.VolumeDriver != "" {
		out = append(out, "the volume driver "+hc.VolumeDriver+" for new volumes")
	}
	if hc.Cgroup != "" {
		out = append(out, "the cgroup "+string(hc.Cgroup))
	}
	return out
}

// uncarriedMountOptions names the mount options a MountSpec has no field
// for: propagation and recursion of a folder, a volume's sub-folder, and a
// memory mount's mode and options.
func uncarriedMountOptions(hc *container.HostConfig, points []container.MountPoint) []string {
	out := []string{}
	fromMounts := map[string]bool{}
	if hc != nil {
		for _, m := range hc.Mounts {
			fromMounts[m.Target] = true
			switch {
			case m.Type == mount.TypeBind && m.BindOptions != nil:
				b := m.BindOptions
				if b.Propagation != "" && b.Propagation != mount.PropagationRPrivate {
					out = append(out, fmt.Sprintf("the %s propagation of the folder mounted at %s", b.Propagation, m.Target))
				}
				if b.NonRecursive || b.ReadOnlyNonRecursive || b.ReadOnlyForceRecursive {
					out = append(out, "the recursion setting of the folder mounted at "+m.Target)
				}
			case m.Type == mount.TypeVolume && m.VolumeOptions != nil && m.VolumeOptions.Subpath != "":
				out = append(out, fmt.Sprintf("mounting only %s of the volume at %s", m.VolumeOptions.Subpath, m.Target))
			case m.Type == mount.TypeTmpfs && m.TmpfsOptions != nil &&
				(m.TmpfsOptions.Mode != 0 || len(m.TmpfsOptions.Options) > 0):
				out = append(out, "the mode and options of the memory mount at "+m.Target)
			}
		}
	}
	for _, p := range points {
		if fromMounts[p.Destination] {
			continue
		}
		if p.Type != mount.TypeBind {
			continue // a volume reads "z" whether or not anyone asked
		}
		if p.Propagation != "" && p.Propagation != mount.PropagationRPrivate {
			out = append(out, fmt.Sprintf("the %s propagation of the folder mounted at %s", p.Propagation, p.Destination))
		}
		if strings.ContainsAny(p.Mode, "zZ") {
			out = append(out, "relabelling the folder mounted at "+p.Destination+" for SELinux")
		}
	}
	return out
}

// configMAC is the MAC address a container was created with, which API 1.51
// still reports in its deprecated place.
func configMAC(cfg *container.Config) string {
	if cfg == nil {
		return ""
	}
	//lint:ignore SA1019 the only place API 1.51 reports a container's MAC address
	return cfg.MacAddress
}
