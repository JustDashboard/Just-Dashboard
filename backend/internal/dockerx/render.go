package dockerx

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

// This file turns a ContainerSpec back into the two texts an operator already
// knows how to read: a `docker run` line and a compose service.
//
// Both exist for the same reason. A form that quietly assembles an API call is
// a black box — you cannot check it, paste it into a ticket, or learn anything
// from it — and a dashboard that hides what it did is exactly the reason
// experienced operators refuse to use one. Showing the command is also the
// cheapest documentation there is: someone who has never run a container reads
// their own choices back as the line they would have had to type, and the next
// time they see that line somewhere else they know what it says.
//
// The compose rendering is the more useful half. A container created by hand
// exists only in the daemon's memory; the same container as four lines of YAML
// in a file is something you can commit, diff, back up and redeploy. "Save
// this as a stack" is therefore a first-class action rather than an export
// buried in a menu.

// RunCommand renders the spec as the `docker run` invocation that would
// produce it. Long options are used throughout: `-v` is shorter, `--volume`
// is legible to someone who has not memorised the short forms.
func (s ContainerSpec) RunCommand() string {
	parts := []string{"docker", "run", "--detach"}
	add := func(f ...string) { parts = append(parts, f...) }
	kept := [][]string{}

	if s.Name != "" {
		add("--name", shellQuote(s.Name))
	}
	if s.RestartPolicy != "" && s.RestartPolicy != "no" {
		policy := s.RestartPolicy
		if policy == "on-failure" && s.MaxRetries > 0 {
			policy = fmt.Sprintf("on-failure:%d", s.MaxRetries)
		}
		add("--restart", policy)
	}
	// Rendered so the command on screen is the container that would exist. A
	// spec field the preview omits is one an operator copying the line out of
	// this dashboard loses without being told.
	if s.Logging.Driver != "" {
		add("--log-driver", shellQuote(s.Logging.Driver))
	}
	for _, k := range sortedKeys(s.Logging.Options) {
		add("--log-opt", shellQuote(k+"="+s.Logging.Options[k]))
	}
	for _, p := range s.Ports {
		if p.HostPort == 0 {
			add("--expose", portSpec(p.ContainerPort, p.Protocol))
			continue
		}
		add("--publish", shellQuote(publishSpec(p)))
	}
	for _, m := range s.Mounts {
		add("--mount", shellQuote(mountFlag(m)))
	}
	for _, e := range s.Env {
		add("--env", shellQuote(e.Name+"="+e.Value))
	}
	for _, l := range s.Labels {
		add("--label", shellQuote(l.Name+"="+l.Value))
	}
	for _, n := range s.Networks {
		add("--network", shellQuote(s.networkFlag(n)))
	}
	if s.NetworkMode != "" {
		add("--network", shellQuote(s.NetworkMode))
	}
	if s.Hostname != "" {
		add("--hostname", shellQuote(s.Hostname))
	}
	if s.Domainname != "" {
		add("--domainname", shellQuote(s.Domainname))
	}
	for _, h := range s.ExtraHosts {
		add("--add-host", shellQuote(h))
	}
	for _, d := range s.DNS {
		add("--dns", shellQuote(d))
	}
	for _, d := range s.DNSSearch {
		add("--dns-search", shellQuote(d))
	}
	for _, d := range s.DNSOptions {
		add("--dns-option", shellQuote(d))
	}
	if s.User != "" {
		add("--user", shellQuote(s.User))
	}
	if s.WorkingDir != "" {
		add("--workdir", shellQuote(s.WorkingDir))
	}
	for _, path := range sortedKeys(s.Tmpfs) {
		add("--tmpfs", shellQuote(tmpfsFlag(path, s.Tmpfs[path])))
	}
	if s.Limits.MemoryMB > 0 {
		add("--memory", fmt.Sprintf("%dm", s.Limits.MemoryMB))
	}
	if s.Limits.MemorySwapMB > 0 {
		add("--memory-swap", fmt.Sprintf("%dm", s.Limits.MemorySwapMB))
	} else if s.unlimitedSwap() {
		add("--memory-swap", "-1")
	}
	if s.Limits.MemoryReservationMB > 0 {
		add("--memory-reservation", fmt.Sprintf("%dm", s.Limits.MemoryReservationMB))
	}
	if period, quota := s.Limits.quota(); period > 0 {
		add("--cpu-period", strconv.FormatInt(period, 10), "--cpu-quota", strconv.FormatInt(quota, 10))
	} else if s.Limits.CPUs > 0 {
		add("--cpus", trimFloat(s.Limits.CPUs))
	}
	if s.Limits.CPUShares > 0 {
		add("--cpu-shares", strconv.FormatInt(s.Limits.CPUShares, 10))
	}
	if s.Limits.CpusetCPUs != "" {
		add("--cpuset-cpus", shellQuote(s.Limits.CpusetCPUs))
	}
	if s.Limits.CpusetMems != "" {
		add("--cpuset-mems", shellQuote(s.Limits.CpusetMems))
	}
	if s.Limits.PidsLimit > 0 {
		add("--pids-limit", strconv.FormatInt(s.Limits.PidsLimit, 10))
	}
	if s.Limits.ShmSizeMB > 0 {
		add("--shm-size", fmt.Sprintf("%dm", s.Limits.ShmSizeMB))
	}
	for _, u := range s.Ulimits {
		add("--ulimit", shellQuote(fmt.Sprintf("%s=%d:%d", u.Name, u.Soft, u.Hard)))
	}
	for _, k := range sortedKeys(s.Sysctls) {
		add("--sysctl", shellQuote(k+"="+s.Sysctls[k]))
	}
	if s.GPUs != nil {
		add("--gpus", shellQuote(gpusFlag(*s.GPUs)))
	}
	for _, d := range s.Devices {
		add("--device", shellQuote(deviceFlag(d)))
	}
	for _, c := range s.CapAdd {
		add("--cap-add", c)
	}
	for _, c := range s.CapDrop {
		add("--cap-drop", c)
	}
	if s.Privileged {
		add("--privileged")
	}
	// What a replacement keeps of the host (spec_carry.go). A CDI device is a
	// --device; another driver's device request has no flag, and is kept all
	// the same.
	if k := s.Kept; k != nil {
		for _, opt := range k.SecurityOpt {
			add("--security-opt", shellQuote(opt))
		}
		for flag, value := range map[string]string{
			"--pid": k.PidMode, "--ipc": k.IpcMode, "--uts": k.UTSMode, "--userns": k.UsernsMode,
			"--cgroupns": k.CgroupnsMode, "--runtime": k.Runtime, "--cgroup-parent": k.CgroupParent,
		} {
			if value != "" {
				kept = append(kept, []string{flag, shellQuote(value)})
			}
		}
		sort.Slice(kept, func(i, j int) bool { return kept[i][0] < kept[j][0] })
		for _, pair := range kept {
			add(pair...)
		}
		for _, g := range k.GroupAdd {
			add("--group-add", shellQuote(g))
		}
		for _, rule := range k.DeviceCgroupRules {
			add("--device-cgroup-rule", shellQuote(rule))
		}
		for _, id := range k.cdiDevices() {
			add("--device", shellQuote(id))
		}
		if k.OomScoreAdj != 0 {
			add("--oom-score-adj", strconv.Itoa(k.OomScoreAdj))
		}
		if k.OomKillDisable {
			add("--oom-kill-disable")
		}
	}
	if s.Init {
		add("--init")
	}
	if s.ReadOnly {
		add("--read-only")
	}
	if s.AutoRemove {
		add("--rm")
	}
	if s.TTY {
		add("--tty")
	}
	if s.OpenStdin {
		add("--interactive")
	}
	if s.StopSignal != "" {
		add("--stop-signal", shellQuote(s.StopSignal))
	}
	if s.StopTimeoutSec != nil {
		add("--stop-timeout", strconv.Itoa(*s.StopTimeoutSec))
	}
	// --entrypoint is one word, the program, which the CLI does not split:
	// the entrypoint's other words go ahead of the command (after the image),
	// and the Engine runs the same line.
	if len(s.Entrypoint) > 0 {
		add("--entrypoint", shellQuote(s.Entrypoint[0]))
	}
	if s.Health != nil && s.Health.Disable {
		add("--no-healthcheck")
	} else if s.Health != nil && len(s.Health.Test) > 0 {
		add("--health-cmd", shellQuote(healthCommand(s.Health.Test)))
		for _, d := range []struct {
			flag    string
			seconds int
		}{
			{"--health-interval", s.Health.IntervalSec},
			{"--health-timeout", s.Health.TimeoutSec},
			{"--health-start-period", s.Health.StartPeriodSec},
			{"--health-start-interval", s.Health.StartIntervalSec},
		} {
			if d.seconds > 0 {
				add(d.flag, fmt.Sprintf("%ds", d.seconds))
			}
		}
		if s.Health.Retries > 0 {
			add("--health-retries", strconv.Itoa(s.Health.Retries))
		}
	}

	// The image is passed separately rather than appended to `parts`: it is a
	// positional argument, and wrapCommand keeps a flag's value on the flag's
	// line — which put the image on the end of `--memory 256m` and made the
	// most important token in the command the easiest one to miss.
	image := []string{shellQuote(s.Image)}
	if len(s.Entrypoint) > 1 {
		for _, word := range s.Entrypoint[1:] {
			image = append(image, shellQuote(word))
		}
	}
	for _, c := range s.Command {
		image = append(image, shellQuote(c))
	}
	return wrapCommand(parts) + " \\\n  " + strings.Join(image, " ")
}

// wrapCommand breaks the line at each flag so the result is readable rather
// than a 400-character single line that a terminal soft-wraps mid-token.
func wrapCommand(parts []string) string {
	var b strings.Builder
	line := ""
	flush := func() {
		if line != "" {
			b.WriteString(line)
			line = ""
		}
	}
	for i := 0; i < len(parts); i++ {
		token := parts[i]
		if strings.HasPrefix(token, "--") && i > 0 {
			flush()
			b.WriteString(" \\\n  ")
			line = token
			// A flag with a value keeps it on the same line.
			if i+1 < len(parts) && !strings.HasPrefix(parts[i+1], "--") {
				line += " " + parts[i+1]
				i++
			}
			continue
		}
		if line == "" {
			line = token
		} else {
			line += " " + token
		}
	}
	flush()
	return b.String()
}

func publishSpec(p PortMapping) string {
	spec := strconv.Itoa(p.HostPort) + ":" + strconv.Itoa(p.ContainerPort)
	if p.HostIP != "" {
		spec = p.HostIP + ":" + spec
	}
	if strings.EqualFold(p.Protocol, "udp") {
		spec += "/udp"
	}
	return spec
}

func portSpec(port int, proto string) string {
	if strings.EqualFold(proto, "udp") {
		return strconv.Itoa(port) + "/udp"
	}
	return strconv.Itoa(port)
}

func mountFlag(m MountSpec) string {
	fields := []string{"type=" + mountType(m.Type)}
	if m.Source != "" {
		fields = append(fields, "source="+m.Source)
	}
	fields = append(fields, "target="+m.Target)
	if m.ReadOnly {
		fields = append(fields, "readonly")
	}
	if m.Type == "tmpfs" && m.SizeMB > 0 {
		fields = append(fields, fmt.Sprintf("tmpfs-size=%dm", m.SizeMB))
	}
	return csvLine(fields)
}

// csvLine joins the fields of a flag the CLI reads as one line of CSV
// (--mount, the long form of --network): a field holding a comma or a quote
// is quoted, its quotes doubled, so a folder or a name with a comma in it is
// still one field.
func csvLine(fields []string) string {
	out := make([]string, len(fields))
	for i, field := range fields {
		out[i] = field
		if strings.ContainsAny(field, ",\"\r\n") || strings.TrimSpace(field) != field {
			out[i] = `"` + strings.ReplaceAll(field, `"`, `""`) + `"`
		}
	}
	return strings.Join(out, ",")
}

// networkFlag is one --network: the bare name, or the form that carries the
// container's own settings there (Docker 25 and later).
func (s ContainerSpec) networkFlag(name string) string {
	ep := s.endpoint(name)
	if !endpointSet(ep) {
		return name
	}
	fields := []string{"name=" + name}
	for _, a := range ep.Aliases {
		fields = append(fields, "alias="+a)
	}
	if ep.IPAMConfig != nil && ep.IPAMConfig.IPv4Address != "" {
		fields = append(fields, "ip="+ep.IPAMConfig.IPv4Address)
	}
	if ep.IPAMConfig != nil && ep.IPAMConfig.IPv6Address != "" {
		fields = append(fields, "ip6="+ep.IPAMConfig.IPv6Address)
	}
	if ep.MacAddress != "" {
		fields = append(fields, "mac-address="+ep.MacAddress)
	}
	return csvLine(fields)
}

func (s ContainerSpec) hasEndpointSettings() bool {
	for _, n := range s.Networks {
		if endpointSet(s.endpoint(n)) {
			return true
		}
	}
	return false
}

func tmpfsFlag(path, options string) string {
	if options == "" {
		return path
	}
	return path + ":" + options
}

// gpusFlag is --gpus: all, a count, or the devices named.
func gpusFlag(g GPURequest) string {
	switch {
	case len(g.DeviceIDs) > 0:
		return `"device=` + strings.Join(g.DeviceIDs, ",") + `"`
	case g.Count < 0:
		return "all"
	default:
		return strconv.Itoa(g.Count)
	}
}

// quota is the CPU limit as a period and quota when the spec keeps that form
// (applyCPU), and zeros when it does not.
func (l ResourceLimits) quota() (period, quota int64) {
	if l.CPUs <= 0 || l.CPUPeriodUs <= 0 {
		return 0, 0
	}
	return l.CPUPeriodUs, int64(math.Round(l.CPUs * float64(l.CPUPeriodUs)))
}

func mountType(t string) string {
	if t == "" {
		return "volume"
	}
	return t
}

func deviceFlag(d DeviceSpec) string {
	spec := d.Host
	if d.Container != "" && d.Container != d.Host {
		spec += ":" + d.Container
	}
	if d.Permissions != "" && d.Permissions != "rwm" {
		spec += ":" + d.Permissions
	}
	return spec
}

// healthCommand is the test as --health-cmd takes it, one line a shell
// runs: CMD-SHELL's line as it is, and each word of an exec form (CMD, or
// several words with no marker, as HealthSpec.toEngine reads them) quoted, so
// a word with a space is still one word.
func healthCommand(test []string) string {
	if len(test) == 0 {
		return ""
	}
	words := test
	switch {
	case test[0] == "CMD-SHELL":
		return strings.Join(test[1:], " ")
	case len(test) == 1:
		return test[0]
	case test[0] == "CMD":
		words = test[1:]
	}
	quoted := make([]string, 0, len(words))
	for _, word := range words {
		quoted = append(quoted, shellQuote(word))
	}
	return strings.Join(quoted, " ")
}

// shellQuote quotes a token for a shell only when it needs it, so the common
// case reads as the plain word it is.
func shellQuote(s string) string {
	if s == "" {
		return `""`
	}
	safe := true
	for _, r := range s {
		switch {
		case r >= 'a' && r <= 'z', r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
		case strings.ContainsRune("_-./:=@+,", r):
		default:
			safe = false
		}
		if !safe {
			break
		}
	}
	if safe {
		return s
	}
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func trimFloat(f float64) string {
	return strings.TrimRight(strings.TrimRight(strconv.FormatFloat(f, 'f', 3, 64), "0"), ".")
}

// ComposeService renders the spec as one service in a compose file, together
// with the top-level `volumes:` and `networks:` blocks it needs.
//
// Hand-written rather than marshalled through a YAML library: the output is
// meant to be read and edited by a person, so key order carries meaning (image
// first, then what it is called, then what it talks to) and a marshaller would
// sort it alphabetically into something correct and unreadable. It also keeps
// the dependency list where it is.
func (s ContainerSpec) ComposeService(serviceName string) string {
	if serviceName == "" {
		serviceName = s.Name
	}
	if serviceName == "" {
		serviceName = "app"
	}
	var b strings.Builder
	w := func(indent int, format string, args ...any) {
		b.WriteString(strings.Repeat(" ", indent))
		fmt.Fprintf(&b, format, args...)
		b.WriteString("\n")
	}

	s.composeHead(w, serviceName)
	s.composePorts(w)
	named := s.composeMounts(w)
	s.composeNetworks(w)
	s.composeLists(w)
	s.composeKept(w)
	s.composeUlimits(w)
	s.composeGPUs(w)
	s.composeSwitches(w)
	s.composeLimits(w)
	if len(named) > 0 {
		names := make([]string, 0, len(named))
		for n := range named {
			names = append(names, n)
		}
		sort.Strings(names)
		b.WriteString("\nvolumes:\n")
		// `external: true` because these are named volumes that already exist,
		// which is the case when this file was rendered from a running
		// container. Without it compose creates a *second* volume with the
		// project name prefixed and the service comes up with none of its
		// data — a silent failure that looks like the application lost
		// everything. With it, a volume that does not exist yet is a loud
		// error at deploy time saying exactly that, which is the better half
		// of the trade. The comment is in the emitted file because that is
		// where somebody hits it.
		b.WriteString("  # These already exist on this server. Drop `external: true`\n")
		b.WriteString("  # from any volume you want compose to create for you.\n")
		for _, n := range names {
			w(2, "%s:", n)
			w(4, "external: true")
		}
	}
	if len(s.Networks) > 0 {
		b.WriteString("\nnetworks:\n")
		for _, n := range s.Networks {
			w(2, "%s:", n)
			w(4, "external: true")
		}
	}
	return b.String()
}

// composeLine writes one line of a compose file at an indent.
type composeLine func(indent int, format string, args ...any)

// composeHead writes what the service is, how it runs and how it stops.
func (s ContainerSpec) composeHead(w composeLine, serviceName string) {
	w(0, "services:")
	w(2, "%s:", serviceName)
	w(4, "image: %s", s.Image)
	if s.Name != "" && s.Name != serviceName {
		w(4, "container_name: %s", s.Name)
	}
	if s.RestartPolicy != "" && s.RestartPolicy != "no" {
		w(4, "restart: %s", s.RestartPolicy)
	}
	if s.Logging.Driver != "" || len(s.Logging.Options) > 0 {
		w(4, "logging:")
		if s.Logging.Driver != "" {
			w(6, "driver: %s", s.Logging.Driver)
		}
		if len(s.Logging.Options) > 0 {
			w(6, "options:")
			for _, k := range sortedKeys(s.Logging.Options) {
				// Quoted: compose reads an unquoted 10m as a string anyway,
				// but max-file: 3 becomes an int and the daemon wants a
				// string, which fails at `up` rather than here.
				w(8, "%s: %q", k, s.Logging.Options[k])
			}
		}
	}
	if len(s.Command) > 0 {
		w(4, "command: %s", yamlList(s.Command))
	}
	if len(s.Entrypoint) > 0 {
		w(4, "entrypoint: %s", yamlList(s.Entrypoint))
	}
	if s.User != "" {
		w(4, "user: %q", s.User)
	}
	if s.WorkingDir != "" {
		// Quoted where YAML would read part of it otherwise: " #" starts a comment.
		w(4, "working_dir: %s", yamlScalar(s.WorkingDir))
	}
	if s.Hostname != "" {
		w(4, "hostname: %s", yamlScalar(s.Hostname))
	}
	if s.Domainname != "" {
		w(4, "domainname: %s", yamlScalar(s.Domainname))
	}
	if s.StopSignal != "" {
		w(4, "stop_signal: %s", yamlScalar(s.StopSignal))
	}
	if s.StopTimeoutSec != nil && *s.StopTimeoutSec >= 0 {
		w(4, "stop_grace_period: %ds", *s.StopTimeoutSec)
	}
}

// composePorts writes the published and exposed ports and the environment.
func (s ContainerSpec) composePorts(w composeLine) {
	if len(s.Ports) > 0 {
		published := false
		for _, p := range s.Ports {
			if p.HostPort != 0 {
				published = true
			}
		}
		if published {
			w(4, "ports:")
			for _, p := range s.Ports {
				if p.HostPort == 0 {
					continue
				}
				w(6, "- %q", publishSpec(p))
			}
		}
		exposed := []string{}
		for _, p := range s.Ports {
			if p.HostPort == 0 {
				exposed = append(exposed, portSpec(p.ContainerPort, p.Protocol))
			}
		}
		if len(exposed) > 0 {
			w(4, "expose:")
			for _, e := range exposed {
				w(6, "- %q", e)
			}
		}
	}
	if len(s.Env) > 0 {
		w(4, "environment:")
		for _, e := range s.Env {
			w(6, "%s: %s", yamlKey(e.Name), yamlScalar(e.Value))
		}
	}
}

// composeMounts writes the volumes and tmpfs mounts, and returns the named
// volumes the file declares at the top level.
func (s ContainerSpec) composeMounts(w composeLine) map[string]bool {
	named := map[string]bool{}
	if len(s.Mounts) > 0 {
		volumes := []string{}
		tmpfs := []string{}
		for _, m := range s.Mounts {
			switch mountType(m.Type) {
			case "tmpfs":
				// Its size as --mount's tmpfs-size says it, in compose's own form.
				target := m.Target
				if m.SizeMB > 0 {
					target = tmpfsFlag(m.Target, fmt.Sprintf("size=%dm", m.SizeMB))
				}
				tmpfs = append(tmpfs, target)
			default:
				line := m.Source + ":" + m.Target
				if m.Source == "" {
					line = m.Target
				}
				if m.ReadOnly {
					line += ":ro"
				}
				volumes = append(volumes, line)
				if mountType(m.Type) == "volume" && m.Source != "" {
					named[m.Source] = true
				}
			}
		}
		if len(volumes) > 0 {
			w(4, "volumes:")
			for _, v := range volumes {
				w(6, "- %q", v)
			}
		}
		for _, path := range sortedKeys(s.Tmpfs) {
			tmpfs = append(tmpfs, tmpfsFlag(path, s.Tmpfs[path]))
		}
		if len(tmpfs) > 0 {
			w(4, "tmpfs:")
			for _, t := range tmpfs {
				w(6, "- %s", yamlScalar(t))
			}
		}
	} else if len(s.Tmpfs) > 0 {
		w(4, "tmpfs:")
		for _, path := range sortedKeys(s.Tmpfs) {
			w(6, "- %s", yamlScalar(tmpfsFlag(path, s.Tmpfs[path])))
		}
	}
	return named
}

// composeNetworks writes the networks the service joins, or its network mode.
func (s ContainerSpec) composeNetworks(w composeLine) {
	if len(s.Networks) > 0 {
		w(4, "networks:")
		if !s.hasEndpointSettings() {
			for _, n := range s.Networks {
				w(6, "- %s", n)
			}
		} else {
			// Compose takes a network's own settings only in the map form,
			// and one form for the whole list.
			for _, n := range s.Networks {
				ep := s.endpoint(n)
				if !endpointSet(ep) {
					w(6, "%s: {}", n)
					continue
				}
				w(6, "%s:", n)
				if len(ep.Aliases) > 0 {
					w(8, "aliases:")
					for _, a := range ep.Aliases {
						w(10, "- %s", yamlScalar(a))
					}
				}
				if ep.IPAMConfig != nil && ep.IPAMConfig.IPv4Address != "" {
					w(8, "ipv4_address: %s", ep.IPAMConfig.IPv4Address)
				}
				if ep.IPAMConfig != nil && ep.IPAMConfig.IPv6Address != "" {
					w(8, "ipv6_address: %q", ep.IPAMConfig.IPv6Address)
				}
				if ep.MacAddress != "" {
					w(8, "mac_address: %q", ep.MacAddress)
				}
			}
		}
	} else if s.NetworkMode != "" {
		w(4, "network_mode: %s", s.NetworkMode)
	}
}

// composeLists writes hosts, DNS, labels, capabilities and devices.
func (s ContainerSpec) composeLists(w composeLine) {
	if len(s.ExtraHosts) > 0 {
		w(4, "extra_hosts:")
		for _, h := range s.ExtraHosts {
			w(6, "- %q", h)
		}
	}
	for _, list := range []struct {
		key   string
		items []string
	}{{"dns", s.DNS}, {"dns_search", s.DNSSearch}, {"dns_opt", s.DNSOptions}} {
		if len(list.items) > 0 {
			w(4, "%s:", list.key)
			for _, item := range list.items {
				w(6, "- %s", yamlScalar(item))
			}
		}
	}
	if len(s.Labels) > 0 {
		w(4, "labels:")
		for _, l := range s.Labels {
			w(6, "%s: %s", yamlKey(l.Name), yamlScalar(l.Value))
		}
	}
	if len(s.CapAdd) > 0 {
		w(4, "cap_add:")
		for _, c := range s.CapAdd {
			w(6, "- %s", c)
		}
	}
	if len(s.CapDrop) > 0 {
		w(4, "cap_drop:")
		for _, c := range s.CapDrop {
			w(6, "- %s", c)
		}
	}
	if s.Privileged {
		w(4, "privileged: true")
	}
	if cdi := s.Kept.cdiDevices(); len(s.Devices) > 0 || len(cdi) > 0 {
		w(4, "devices:")
		for _, d := range s.Devices {
			w(6, "- %q", deviceFlag(d))
		}
		for _, id := range cdi {
			w(6, "- %q", id)
		}
	}
}

// composeKept writes the settings kept from the container the spec was read from.
func (s ContainerSpec) composeKept(w composeLine) {
	if k := s.Kept; k != nil {
		if len(k.SecurityOpt) > 0 {
			w(4, "security_opt:")
			for _, opt := range k.SecurityOpt {
				w(6, "- %s", yamlScalar(opt))
			}
		}
		for _, field := range []struct{ key, value string }{
			{"pid", k.PidMode}, {"ipc", k.IpcMode}, {"uts", k.UTSMode}, {"userns_mode", k.UsernsMode},
			{"cgroup", k.CgroupnsMode}, {"runtime", k.Runtime}, {"cgroup_parent", k.CgroupParent},
		} {
			if field.value != "" {
				w(4, "%s: %s", field.key, yamlScalar(field.value))
			}
		}
		if len(k.GroupAdd) > 0 {
			w(4, "group_add:")
			for _, g := range k.GroupAdd {
				w(6, "- %s", yamlScalar(g))
			}
		}
		if len(k.DeviceCgroupRules) > 0 {
			w(4, "device_cgroup_rules:")
			for _, rule := range k.DeviceCgroupRules {
				w(6, "- %s", yamlScalar(rule))
			}
		}
		if k.OomScoreAdj != 0 {
			w(4, "oom_score_adj: %d", k.OomScoreAdj)
		}
		if k.OomKillDisable {
			w(4, "oom_kill_disable: true")
		}
	}
}

// composeUlimits writes the ulimits and sysctls.
func (s ContainerSpec) composeUlimits(w composeLine) {
	if len(s.Ulimits) > 0 {
		w(4, "ulimits:")
		for _, u := range s.Ulimits {
			w(6, "%s:", u.Name)
			w(8, "soft: %d", u.Soft)
			w(8, "hard: %d", u.Hard)
		}
	}
	if len(s.Sysctls) > 0 {
		w(4, "sysctls:")
		for _, k := range sortedKeys(s.Sysctls) {
			w(6, "%s: %s", k, yamlScalar(s.Sysctls[k]))
		}
	}
}

// composeGPUs writes the GPU request.
func (s ContainerSpec) composeGPUs(w composeLine) {
	if g := s.GPUs; g != nil {
		if g.Count < 0 && len(g.DeviceIDs) == 0 && g.Driver == "" {
			w(4, "gpus: all")
		} else {
			w(4, "gpus:")
			first := "- "
			if g.Driver != "" {
				w(6, "%sdriver: %s", first, yamlScalar(g.Driver))
				first = "  "
			}
			if len(g.DeviceIDs) > 0 {
				w(6, "%sdevice_ids: %s", first, yamlList(g.DeviceIDs))
			} else if g.Count < 0 {
				w(6, "%scount: all", first)
			} else {
				w(6, "%scount: %d", first, g.Count)
			}
		}
	}
}

// composeSwitches writes the on/off settings and the health check.
func (s ContainerSpec) composeSwitches(w composeLine) {
	if s.Init {
		w(4, "init: true")
	}
	if s.ReadOnly {
		w(4, "read_only: true")
	}
	if s.TTY {
		w(4, "tty: true")
	}
	if s.OpenStdin {
		w(4, "stdin_open: true")
	}
	if s.Health != nil && (s.Health.Disable || len(s.Health.Test) > 0) {
		w(4, "healthcheck:")
		if s.Health.Disable {
			w(6, "disable: true")
		} else {
			// The test as the Engine is given it (HealthSpec.toEngine): compose
			// takes a list only behind its CMD or CMD-SHELL marker.
			w(6, "test: %s", yamlList(s.Health.toEngine().Test))
			if s.Health.IntervalSec > 0 {
				w(6, "interval: %ds", s.Health.IntervalSec)
			}
			if s.Health.TimeoutSec > 0 {
				w(6, "timeout: %ds", s.Health.TimeoutSec)
			}
			if s.Health.Retries > 0 {
				w(6, "retries: %d", s.Health.Retries)
			}
			if s.Health.StartPeriodSec > 0 {
				w(6, "start_period: %ds", s.Health.StartPeriodSec)
			}
			if s.Health.StartIntervalSec > 0 {
				w(6, "start_interval: %ds", s.Health.StartIntervalSec)
			}
		}
	}
}

// composeLimits writes the resource limits.
func (s ContainerSpec) composeLimits(w composeLine) {
	// The figures deploy.resources has no word for are the service's own.
	period, quota := s.Limits.quota()
	if period > 0 {
		w(4, "cpu_period: %d", period)
		w(4, "cpu_quota: %d", quota)
	}
	if s.Limits.CPUShares > 0 {
		w(4, "cpu_shares: %d", s.Limits.CPUShares)
	}
	if s.Limits.CpusetCPUs != "" {
		w(4, "cpuset: %q", s.Limits.CpusetCPUs)
	}
	if s.Limits.CpusetMems != "" {
		// Said rather than left out: a stack made from this would not pin.
		w(4, "# compose has no key for --cpuset-mems %s; as a service it may use every memory node", s.Limits.CpusetMems)
	}
	if s.Limits.MemoryReservationMB > 0 {
		w(4, "mem_reservation: %dM", s.Limits.MemoryReservationMB)
	}
	if s.Limits.MemorySwapMB > 0 {
		w(4, "memswap_limit: %dM", s.Limits.MemorySwapMB)
	} else if s.unlimitedSwap() {
		w(4, "memswap_limit: -1")
	}
	if s.Limits.ShmSizeMB > 0 {
		w(4, "shm_size: %dM", s.Limits.ShmSizeMB)
	}
	// Compose expresses limits under deploy.resources on the v2 schema, which
	// the compose plugin honours on a plain Docker host too.
	// A process limit goes beside them when there are any: compose refuses
	// a pids_limit beside a deploy.resources.limits that does not say it too.
	cpus := s.Limits.CPUs > 0 && period == 0
	if s.Limits.MemoryMB > 0 || cpus {
		w(4, "deploy:")
		w(6, "resources:")
		w(8, "limits:")
		if cpus {
			w(10, "cpus: %q", trimFloat(s.Limits.CPUs))
		}
		if s.Limits.MemoryMB > 0 {
			w(10, "memory: %dM", s.Limits.MemoryMB)
		}
		if s.Limits.PidsLimit > 0 {
			w(10, "pids: %d", s.Limits.PidsLimit)
		}
	} else if s.Limits.PidsLimit > 0 {
		w(4, "pids_limit: %d", s.Limits.PidsLimit)
	}
}

// unlimitedSwap is --memory-swap -1 as toEngine takes it: beside a memory
// limit, and nowhere else.
func (s ContainerSpec) unlimitedSwap() bool {
	return s.Limits.MemorySwapMB == NoLimit && s.Limits.MemoryMB > 0
}

func yamlList(items []string) string {
	quoted := make([]string, 0, len(items))
	for _, i := range items {
		quoted = append(quoted, strconv.Quote(composeLiteral(i)))
	}
	return "[" + strings.Join(quoted, ", ") + "]"
}

// composeLiteral doubles each `$`: compose reads `$NAME` and `${NAME}` in any
// value as one of its own variables, so a password `pa$word` or Traefik's
// `$apr1$` hash would reach the container cut short, and `$$` is its dollar.
func composeLiteral(v string) string {
	return strings.ReplaceAll(v, "$", "$$")
}

// yamlScalar is a compose value: its dollars kept as dollars
// (composeLiteral), then quoted as yamlKey does.
func yamlScalar(v string) string {
	return yamlKey(composeLiteral(v))
}

// yamlKey quotes a value unless it is unambiguously a plain string. YAML's
// implicit typing is the classic source of a config that reads "no" as false
// and a version number as a float. Compose does not read its variables in a
// key, so a key's dollars stay as they are.
func yamlKey(v string) string {
	if v == "" {
		return `""`
	}
	lower := strings.ToLower(v)
	switch lower {
	case "y", "n", "yes", "no", "true", "false", "on", "off", "null", "~":
		return strconv.Quote(v)
	}
	if strings.ContainsAny(v, ":#{}[],&*?|<>=!%@`\"'\\\n\t") || strings.TrimSpace(v) != v {
		return strconv.Quote(v)
	}
	// A plain scalar that starts with a digit, a sign or a dot can be read as
	// something other than a string in one of the YAML versions compose has
	// spoken: 0x1F and 0o17 as numbers, 1_000 as a thousand, 2024-01-01 as a
	// date, .inf as infinity.
	if c := v[0]; c >= '0' && c <= '9' || c == '-' || c == '+' || c == '.' {
		return strconv.Quote(v)
	}
	if _, err := strconv.ParseFloat(v, 64); err == nil {
		return strconv.Quote(v)
	}
	return v
}

// ShortID is the twelve-character form of an id, which is what Docker prints
// and what fits in a table cell. The `sha256:` prefix an image id carries is
// dropped: it is the same for every image and tells the reader nothing.
func ShortID(id string) string {
	id = strings.TrimPrefix(id, "sha256:")
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

// sortedKeys keeps rendered output stable. Go randomises map iteration, and a
// preview that reorders its own lines between two identical requests reads as
// the server having changed its mind.
func sortedKeys(m map[string]string) []string {
	if len(m) == 0 {
		return nil
	}
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
