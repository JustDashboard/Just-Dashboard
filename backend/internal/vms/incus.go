package vms

import (
	"context"
	"encoding/json"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// Incus and LXD share the instances API. Their clients differ in how
// snapshots are addressed and which public image catalogue ships with them.
type incusDriver struct{ tool string }

// Both clients expand aliases before parsing --force-local. Incus also
// loads the configured remotes before it sees the flag. Use the clients'
// own alias recursion guards and a directory that cannot hold config.yml.
// Keep --force-local too: the LXD snap wrapper overrides LXD_CONF.
func incusClientEnv(tool string) []string {
	switch tool {
	case "incus":
		// An uncreatable cache directory disables the image catalogue
		// cache, which could otherwise come from root's previous remote.
		return []string{"INCUS_ALIASES=1", "INCUS_CONF=/proc/self", "INCUS_GLOBAL_CONF=/proc/self", "INCUS_CACHE=/proc/self/incus-cache"}
	case "lxc":
		return []string{"LXC_ALIASES=1", "LXD_CONF=/proc/self", "LXD_GLOBAL_CONF=/proc/self"}
	default:
		return nil
	}
}

func (d incusDriver) info() Provider {
	id, name := "incus", "Incus"
	if d.tool == "lxc" {
		id, name = "lxd", "LXD"
	}
	return Provider{ID: id, Name: name, Tool: d.tool, Scope: "Virtual machines in all projects on this server", Create: "image"}
}

// On Ubuntu the lxc executable may be an installer. Never invoke it merely
// because it is on PATH. The server needs a local daemon, not a remote from
// the operator's client configuration.
func (d incusDriver) localSocket(r runner) bool {
	if d.tool == "lxc" {
		return r.socket("/var/snap/lxd/common/lxd/unix.socket") || r.socket("/var/lib/lxd/unix.socket")
	}
	return d.tool == "incus" && r.socket("/var/lib/incus/unix.socket")
}

const incusNoQEMU = "The local service does not report a QEMU driver. Check KVM access, QEMU and UEFI firmware, then restart the service."

type incusServer struct {
	member string
	qemu   bool
}

// The local Unix socket can also be a gateway to a cluster. Limit the
// inventory to this member and pin launches to it instead of letting the
// cluster scheduler choose a different machine.
func (d incusDriver) server(ctx context.Context, r runner) (incusServer, error) {
	if !d.localSocket(r) {
		return incusServer{}, fail("No local daemon socket was found. Check the installation and start the service on this server.")
	}
	data, err := r.run(ctx, d.tool, "--force-local", "query", "local:/1.0")
	if err != nil {
		return incusServer{}, err
	}
	var server struct {
		Environment struct {
			Driver    string
			Clustered *bool  `json:"server_clustered"`
			Name      string `json:"server_name"`
		} `json:"environment"`
	}
	if json.Unmarshal(data, &server) != nil || server.Environment.Clustered == nil {
		return incusServer{}, errUnavailable
	}
	var local incusServer
	if *server.Environment.Clustered {
		if !simpleID.MatchString(server.Environment.Name) {
			return incusServer{}, fail("The local cluster member could not be identified.")
		}
		local.member = server.Environment.Name
	}
	// Both daemons can serve a complete inventory on a container-only
	// host. They report supported drivers separately, e.g. "lxc | qemu".
	for driver := range strings.SplitSeq(server.Environment.Driver, "|") {
		if strings.TrimSpace(driver) == "qemu" {
			local.qemu = true
		}
	}
	return local, nil
}

func (d incusDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	return d.listWithInfo(ctx, r, nil)
}

func (d incusDriver) listWithInfo(ctx context.Context, r runner, info *Provider) ([]Machine, error) {
	server, err := d.server(ctx, r)
	if err != nil {
		return nil, err
	}
	if info != nil && !server.qemu {
		info.Create, info.Message = "", incusNoQEMU
	}
	member := server.member
	// Recursion 2 reads the configuration, state and snapshots in one
	// operation, including when a project has the same VM name as another.
	data, err := r.run(ctx, d.tool, "--force-local", "query", "local:/1.0/instances?instance-type=virtual-machine&all-projects=true&recursion=2")
	if err != nil {
		return nil, err
	}
	var instances []incusInstance
	if json.Unmarshal(data, &instances) != nil || instances == nil {
		return nil, errUnavailable
	}
	var list []Machine
	seen := make(map[[2]string]bool)
	for _, inst := range instances {
		if inst.Type == "container" {
			continue
		}
		if inst.Type != "virtual-machine" || inst.Name == "" || inst.Project == "" || (member != "" && inst.Location == "") {
			return nil, fail("The provider returned an incomplete machine identity. Check project and cluster access.")
		}
		if member != "" && inst.Location != member {
			continue
		}
		// The CLI addresses guests by project and name, even when
		// their UUIDs would produce distinct dashboard links.
		target := [2]string{inst.Project, inst.Name}
		if seen[target] {
			return nil, errConflict
		}
		seen[target] = true
		m := inst.machine()
		if !server.qemu {
			m.Actions = slices.DeleteFunc(m.Actions, func(action string) bool {
				return action == "start" || action == "restart" || action == "enable-autostart" || (action == "resume" && m.State == "suspended")
			})
			m.Note = strings.TrimSpace(m.Note + " " + incusNoQEMU)
		}
		list = append(list, m)
	}
	return list, nil
}

func (incusDriver) detail(_ context.Context, _ runner, m Machine) (Machine, error) {
	// The service already requested a fresh, full inventory for this guest.
	return m, nil
}

var (
	incusImage = regexp.MustCompile(`^[a-z][a-z0-9-]{0,30}/[a-z0-9][a-z0-9.-]{0,30}(/cloud)?$`)
	lxdImage   = regexp.MustCompile(`^([a-z][a-z0-9-]{0,30}|[0-9]{2}\.(04|10))$`)
)

func (d incusDriver) validImage(source string) bool {
	if d.tool == "lxc" {
		return lxdImage.MatchString(source)
	}
	return d.tool == "incus" && incusImage.MatchString(source) && !strings.Contains(source, "..")
}

func (d incusDriver) launchTarget(ctx context.Context, r runner) (string, error) {
	server, err := d.server(ctx, r)
	if err != nil {
		return "", err
	}
	if !server.qemu {
		return "", fail(incusNoQEMU)
	}
	return server.member, nil
}

func (d incusDriver) create(ctx context.Context, r runner, req CreateRequest) error {
	if !d.validImage(req.Source) || validateCreate(d.info(), req) != nil {
		return errInvalid
	}
	member, err := d.launchTarget(ctx, r)
	if err != nil {
		return err
	}
	remote := "images:"
	if d.tool == "lxc" {
		remote = "ubuntu:"
	}
	args := []string{"--force-local", "--project", "default", "launch", remote + req.Source, "local:" + req.Name, "--vm",
		"-c", "limits.cpu=" + strconv.Itoa(req.CPUs),
		"-c", "limits.memory=" + strconv.Itoa(req.MemoryMiB) + "MiB",
		"-d", "root,size=" + strconv.Itoa(req.DiskGiB) + "GiB"}
	if member != "" {
		args = append(args, "--target", member)
	}
	_, err = r.run(ctx, d.tool, args...)
	return err
}

func incusTarget(m Machine) bool {
	return simpleID.MatchString(m.Project) && simpleID.MatchString(m.Name)
}

func (d incusDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !incusTarget(m) || (c.Snapshot != "" && !simpleID.MatchString(c.Snapshot)) {
		return errInvalid
	}
	if m.identity == "" {
		return errConflict
	}
	if !d.localSocket(r) {
		return errUnavailable
	}
	target := "local:" + m.Name
	var args []string
	switch c.Action {
	case "start", "resume":
		// Both clients treat start on a frozen guest as unfreeze.
		args = []string{"start", target}
	case "shutdown":
		args = []string{"stop", target, "--timeout", "45"}
	case "restart":
		args = []string{"restart", target, "--timeout", "45"}
	case "force-stop":
		args = []string{"stop", target, "--force"}
	case "pause", "delete":
		args = []string{c.Action, target}
	case "enable-autostart", "disable-autostart":
		args = []string{"config", "set", target, "boot.autostart=" + strconv.FormatBool(c.Action == "enable-autostart")}
	case "resize":
		if !validResources(c.CPUs, c.MemoryMiB) {
			return errInvalid
		}
		args = []string{"config", "set", target, "limits.cpu=" + strconv.Itoa(c.CPUs), "limits.memory=" + strconv.Itoa(c.MemoryMiB) + "MiB"}
	case "snapshot", "restore", "delete-snapshot":
		if c.Snapshot == "" {
			return errInvalid
		}
		if d.tool == "lxc" {
			if c.Action == "delete-snapshot" {
				args = []string{"delete", target + "/" + c.Snapshot}
			} else {
				args = []string{c.Action, target, c.Snapshot}
			}
		} else {
			verb := map[string]string{"snapshot": "create", "restore": "restore", "delete-snapshot": "delete"}[c.Action]
			args = []string{"snapshot", verb, target, c.Snapshot}
		}
	default:
		return errUnsupported
	}
	switch c.Action {
	case "delete", "restore", "delete-snapshot":
		if err := d.checkTarget(ctx, r, m, c); err != nil {
			return err
		}
	}
	_, err := r.run(ctx, d.tool, append([]string{"--force-local", "--project", m.Project}, args...)...)
	return err
}

// The command accepts only names. Re-read the guest, its disks and the
// snapshots together just before asking the CLI to remove or replace data.
func (d incusDriver) checkTarget(ctx context.Context, r runner, m Machine, c Change) error {
	if err := validateChange(m, c); err != nil {
		return err
	}
	path := "local:/1.0/instances/" + m.Name + "?project=" + m.Project + "&recursion=1"
	out, err := r.run(ctx, d.tool, "--force-local", "query", path)
	if err != nil {
		return err
	}
	var inst incusInstance
	if json.Unmarshal(out, &inst) != nil || inst.Type != "virtual-machine" || inst.Name != m.Name || inst.Project != m.Project {
		return errConflict
	}
	current := inst.machine()
	if targetToken(d.info().ID, "", current) != targetToken(d.info().ID, "", m) {
		return errConflict
	}
	return validateChange(current, c)
}

func (d incusDriver) console(m Machine) ([]string, error) {
	if !incusTarget(m) || m.identity == "" || m.State != "running" || m.Console != "shell" {
		return nil, errUnsupported
	}
	return []string{d.tool, "--force-local", "--project", m.Project, "exec", "--force-interactive", "local:" + m.Name, "--", "/bin/sh", "-l"}, nil
}
