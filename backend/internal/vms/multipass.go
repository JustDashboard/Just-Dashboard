package vms

import (
	"context"
	"encoding/json"
	"net/netip"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type multipassDriver struct {
	readIdentity func(string) string
}

var (
	// A dot separates instance and snapshot names in Multipass. Accepting
	// one in the wrong place can turn an instance action into a snapshot one.
	multipassName  = regexp.MustCompile(`^[a-zA-Z]([a-zA-Z0-9-]{0,251}[a-zA-Z0-9])?$`)
	multipassImage = regexp.MustCompile(`^(lts|[0-9]{2}\.(04|10))$`)
)

func (multipassDriver) info() Provider {
	return Provider{ID: "multipass", Name: "Multipass", Tool: "multipass", Scope: "Instances managed by the local Multipass service", Create: "image"}
}

func (multipassDriver) list(ctx context.Context, r runner) ([]Machine, error) {
	data, err := r.run(ctx, "multipass", "list", "--format", "json")
	if err != nil {
		return nil, err
	}
	var result struct {
		List []struct {
			Name, State, Release string
			IPv4                 []string
		}
	}
	if json.Unmarshal(data, &result) != nil || result.List == nil {
		return nil, errUnavailable
	}
	var list []Machine
	for _, item := range result.List {
		if !multipassName.MatchString(item.Name) {
			return nil, fail("Multipass returned an invalid instance name.")
		}
		m := Machine{ID: item.Name, Name: item.Name, State: multipassState(item.State), OS: item.Release}
		if m.OS == "Not Available" {
			m.OS = ""
		}
		if m.State == "running" {
			m.Addresses = multipassAddresses(item.IPv4)
		}
		if strings.EqualFold(item.State, "deleted") {
			m.Note = "Marked as deleted. Use Multipass to recover or permanently remove this instance."
		}
		list = append(list, m)
	}
	return list, nil
}

func multipassState(value string) string {
	switch strings.ToLower(value) {
	case "running", "stopped", "suspended":
		return strings.ToLower(value)
	default:
		return "unknown"
	}
}

func multipassAddresses(addresses []string) []string {
	var valid []string
	for _, value := range addresses {
		if len(valid) >= 256 {
			break
		}
		addr, err := netip.ParseAddr(value)
		if err == nil && addr.Is4() && addr.IsGlobalUnicast() && !slices.Contains(valid, value) {
			valid = append(valid, value)
		}
	}
	return valid
}

func (multipassDriver) validImage(source string) bool {
	// A custom URL can read a host file. Older releases also accept
	// blueprints here, which can request host mounts and command aliases.
	return multipassImage.MatchString(source)
}

// Launching the primary instance shares the client's home with the guest.
// Even start can implicitly launch a primary that no longer exists.
func multipassPrimary(ctx context.Context, r runner, name string) (bool, error) {
	out, err := r.run(ctx, "multipass", "get", "--raw", "client.primary-name")
	if err != nil {
		return false, err
	}
	primary := strings.TrimSpace(string(out))
	if primary != "" && !multipassName.MatchString(primary) {
		return false, errUnavailable
	}
	return name == primary, nil
}

func (d multipassDriver) create(ctx context.Context, r runner, req CreateRequest) error {
	if !d.validImage(req.Source) || validateCreate(d.info(), req) != nil {
		return errInvalid
	}
	primary, err := multipassPrimary(ctx, r, req.Name)
	if err != nil {
		return err
	}
	if primary {
		return fail("Choose another name. Multipass shares the host home directory with its primary instance.")
	}
	_, err = r.run(ctx, "multipass", "launch", req.Source, "--name", req.Name, "--cpus", strconv.Itoa(req.CPUs),
		"--memory", strconv.Itoa(req.MemoryMiB)+"M", "--disk", strconv.Itoa(req.DiskGiB)+"G")
	return err
}

func (d multipassDriver) change(ctx context.Context, r runner, m Machine, c Change) error {
	if !multipassName.MatchString(m.Name) {
		return errInvalid
	}
	if m.identity == "" {
		return errConflict
	}
	var args []string
	switch c.Action {
	case "start", "resume":
		args = []string{"start", m.Name}
	case "shutdown":
		args = []string{"stop", m.Name}
	case "force-stop":
		args = []string{"stop", m.Name, "--force"}
	case "pause":
		args = []string{"suspend", m.Name}
	case "restart":
		args = []string{"restart", m.Name}
	case "resize":
		return d.resize(ctx, r, m, c)
	case "snapshot", "restore", "delete-snapshot":
		if !multipassName.MatchString(c.Snapshot) {
			return errInvalid
		}
		if c.Action == "snapshot" {
			args = []string{"snapshot", m.Name, "--name", c.Snapshot}
		} else if c.Action == "restore" {
			if err := d.checkTarget(ctx, r, m, c); err != nil {
				return err
			}
			args = []string{"restore", m.Name + "." + c.Snapshot, "--destructive"}
		} else {
			return d.delete(ctx, r, m, c)
		}
	case "delete":
		return d.delete(ctx, r, m, c)
	default:
		return errUnsupported
	}
	return d.runChange(ctx, r, m, args...)
}

func (d multipassDriver) runChange(ctx context.Context, r runner, m Machine, args ...string) error {
	// Name-based commands have no conditional write. Recheck after any
	// capability probe and between the two independent resize commands.
	if !d.sameInstance(m) {
		return errConflict
	}
	_, err := r.run(ctx, "multipass", args...)
	return err
}

func (d multipassDriver) delete(ctx context.Context, r runner, m Machine, c Change) error {
	// Older clients have a trash bin. Newer ones delete permanently and
	// ask for --force. Check first and never retry a destructive command.
	out, err := r.run(ctx, "multipass", "help", "delete")
	if err != nil {
		return err
	}
	fields := strings.Fields(string(out))
	for _, flag := range []string{"--purge", "--force"} {
		if slices.Contains(fields, flag) {
			if err := d.checkTarget(ctx, r, m, c); err != nil {
				return err
			}
			target := m.Name
			if c.Action == "delete-snapshot" {
				target += "." + c.Snapshot
			}
			return d.runChange(ctx, r, m, "delete", target, flag)
		}
	}
	return errUnsupported
}

// The instance directory identity stays the same when snapshots are
// replaced. Recheck the power state, allocations and snapshot dates after
// any capability probe, leaving the final identity check to runChange.
func (d multipassDriver) checkTarget(ctx context.Context, r runner, m Machine, c Change) error {
	if !d.sameInstance(m) || validateChange(m, c) != nil {
		return errConflict
	}
	current, err := d.detail(ctx, r, Machine{ID: m.ID, Name: m.Name, State: m.State})
	if err != nil {
		return err
	}
	if targetToken(d.info().ID, "", current) != targetToken(d.info().ID, "", m) {
		return errConflict
	}
	return validateChange(current, c)
}

func (d multipassDriver) resize(ctx context.Context, r runner, m Machine, c Change) error {
	if !validResources(c.CPUs, c.MemoryMiB) {
		return errInvalid
	}
	prefix := "local." + m.Name + "."
	// Multipass accepts one setting per command. Never report an atomic
	// failure or try to undo a change whose outcome is uncertain.
	if c.CPUs != m.CPUs {
		if err := d.runChange(ctx, r, m, "set", prefix+"cpus="+strconv.Itoa(c.CPUs)); err != nil {
			return err
		}
	}
	if c.MemoryMiB != m.MemoryMiB {
		if err := d.runChange(ctx, r, m, "set", prefix+"memory="+strconv.Itoa(c.MemoryMiB)+"M"); err != nil {
			if c.CPUs != m.CPUs {
				return fail("Multipass accepted the CPU count but did not confirm the memory change. Refresh the settings before retrying.")
			}
			return err
		}
	}
	return nil
}

func (multipassDriver) console(m Machine) ([]string, error) {
	if !multipassName.MatchString(m.Name) || m.identity == "" || m.State != "running" || m.Console != "shell" {
		return nil, errUnsupported
	}
	// exec can start a guest which stopped since the lookup. The console
	// route requires permission and explicit consent for that side effect.
	return []string{"multipass", "exec", "--no-map-working-directory", m.Name, "--", "/bin/sh", "-l"}, nil
}
