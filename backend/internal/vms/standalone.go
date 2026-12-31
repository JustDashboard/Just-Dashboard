package vms

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// A VMM process may have no guest yet, or it may belong to a manager
// whose registration is not visible here. Keep observations separate from
// managed machines. A PID is never an authority for an operation.
type standaloneDriver struct{}

func (standaloneDriver) info() Provider {
	return Provider{
		ID: "standalone", Name: "Hypervisor processes", Observations: true,
		Scope: "QEMU, Firecracker and Cloud Hypervisor processes visible on this server",
	}
}

func (standaloneDriver) list(ctx context.Context, _ runner) ([]Machine, error) {
	// The shipped backend shares the host PID namespace.
	return standaloneProcesses(ctx, "/proc")
}

func (standaloneDriver) detail(_ context.Context, _ runner, m Machine) (Machine, error) {
	return m, nil
}

func (standaloneDriver) create(context.Context, runner, CreateRequest) error   { return errUnsupported }
func (standaloneDriver) change(context.Context, runner, Machine, Change) error { return errUnsupported }
func (standaloneDriver) console(Machine) ([]string, error)                     { return nil, errUnsupported }

func standaloneProcesses(ctx context.Context, proc string) ([]Machine, error) {
	dir, err := os.Open(proc)
	if err != nil {
		return nil, errUnavailable
	}
	defer dir.Close()
	var list []Machine
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		entries, err := dir.ReadDir(256)
		if err == io.EOF {
			return list, nil
		}
		if err != nil {
			return nil, errUnavailable
		}
		for _, entry := range entries {
			if !entry.IsDir() {
				continue
			}
			pid, err := strconv.ParseUint(entry.Name(), 10, 32)
			if err != nil || pid == 0 {
				continue
			}
			// A process exiting mid-scan is normal. Only open the process
			// directory for a candidate, not every process on the server.
			path := filepath.Join(proc, entry.Name())
			target, err := os.Readlink(filepath.Join(path, "exe"))
			if err != nil {
				continue
			}
			kind := hypervisorExecutable(target)
			if kind == "" {
				continue
			}
			m, ok := observeHypervisor(path, entry.Name(), target, kind)
			if ok {
				list = append(list, m)
			}
		}
	}
}

var (
	qemuExecutable        = regexp.MustCompile(`^qemu-system-[a-z0-9_]{1,32}$`)
	firecrackerExecutable = regexp.MustCompile(`^firecracker(-v[0-9]+\.[0-9]+\.[0-9]+-(x86_64|aarch64))?$`)
)

func hypervisorExecutable(target string) string {
	if !filepath.IsAbs(target) {
		return ""
	}
	name := filepath.Base(strings.TrimSuffix(target, " (deleted)"))
	switch {
	case qemuExecutable.MatchString(name), name == "qemu-kvm":
		return "QEMU"
	case firecrackerExecutable.MatchString(name):
		return "Firecracker"
	case name == "cloud-hypervisor", name == "cloud-hypervisor-static", name == "cloud-hypervisor-static-aarch64":
		return "Cloud Hypervisor"
	default:
		return ""
	}
}

func observeHypervisor(path, pid, target, kind string) (Machine, bool) {
	// Hold one process directory across the readings. A PID reused during
	// the scan must not combine the identity of one process with another.
	task, err := os.OpenRoot(path)
	if err != nil {
		return Machine{}, false
	}
	defer task.Close()
	// A manager's cgroup cannot tell us whether its inventory succeeded
	// or covered this guest. Inventory reconciles exact live UUIDs later.
	data, err := task.ReadFile("stat")
	if err != nil || !bytes.HasPrefix(data, []byte(pid+" (")) {
		return Machine{}, false
	}
	// The process name in parentheses can itself contain spaces and ')'.
	// Fields after it begin with state (3). Start time (22) is in boot ticks.
	end := bytes.LastIndexByte(data, ')')
	if end < 0 {
		return Machine{}, false
	}
	fields := strings.Fields(string(data[end+1:]))
	if len(fields) < 22 || strings.ContainsAny(fields[0], "ZXx") {
		return Machine{}, false
	}
	start, err := strconv.ParseUint(fields[19], 10, 64)
	if err != nil || start == 0 {
		return Machine{}, false
	}
	name := kind
	var uuid string
	if kind == "QEMU" {
		label, id := qemuGuestIdentity(task)
		uuid = id
		if label != "" {
			name += " " + label
		}
	}
	again, err := task.Readlink("exe")
	if err != nil || again != target {
		return Machine{}, false
	}
	note := "Guest state is unknown. A provider may also list this machine."
	threads, e1 := strconv.ParseUint(fields[17], 10, 32)
	pages, e2 := strconv.ParseUint(fields[21], 10, 48)
	if e1 == nil && e2 == nil && threads > 0 && pages > 0 {
		resident := pages * uint64(os.Getpagesize()) >> 20
		usage := fmt.Sprintf("%d MiB of resident memory", resident)
		if threads > 1 {
			usage = fmt.Sprintf("%d threads and %s", threads, usage)
		}
		note = "Host process has " + usage + ". " + note
	}
	return Machine{
		observedUUID: uuid,
		ID:           fmt.Sprintf("process-%s-%d", pid, start),
		Name:         name + " · PID " + pid,
		State:        "unknown", Note: note,
	}, true
}

func qemuGuestIdentity(task *os.Root) (label, uuid string) {
	f, err := task.Open("cmdline")
	if err != nil {
		return
	}
	defer f.Close()
	// QEMU arguments can contain credentials. Keep only a restricted guest
	// label and the UUID used to match registered guests.
	const limit = 16 << 10
	r := bufio.NewReaderSize(io.LimitReader(f, limit), limit)
	if _, err := r.ReadSlice(0); err != nil {
		return
	}
	seenUUID := false
	for {
		arg, err := r.ReadSlice(0)
		if err != nil {
			return
		}
		switch string(arg) {
		case "-name\x00":
			arg, err = r.ReadSlice(0)
			if err != nil {
				return
			}
			field, opts, _ := bytes.Cut(arg[:len(arg)-1], []byte(","))
			name, ok := bytes.CutPrefix(field, []byte("guest="))
			if ok && !bytes.HasPrefix(opts, []byte(",")) && validName(string(name)) {
				label = string(name)
			}
		case "-uuid\x00":
			if seenUUID {
				return label, ""
			}
			seenUUID = true
			arg, err = r.ReadSlice(0)
			if err != nil {
				return
			}
			uuid = guestUUID(string(arg[:len(arg)-1]))
		}
	}
}

// The nil and max UUIDs are sentinels, not unique guest identifiers.
func guestUUID(id string) string {
	if !vmUUID.MatchString(id) {
		return ""
	}
	id = strings.ToLower(id)
	if id == "00000000-0000-0000-0000-000000000000" || id == "ffffffff-ffff-ffff-ffff-ffffffffffff" {
		return ""
	}
	return id
}
