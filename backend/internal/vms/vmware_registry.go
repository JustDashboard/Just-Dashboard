package vms

import (
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

const (
	vmwareInventory = "/root/.vmware/inventory.vmls"
	vmwareMaxFile   = 1 << 20
)

var (
	vmwareEntry = regexp.MustCompile(`^vmlist[0-9]+\.config$`)
	vmwareNIC   = regexp.MustCompile(`^ethernet[0-9]+$`)
	vmwareDisk  = regexp.MustCompile(`^(?:ide|scsi|sata|nvme)[0-9]+:[0-9]+$`)
)

func vmwareConfigPath(name string) bool {
	return vmwareFilePath(name, ".vmx")
}

func vmwareFilePath(name, extension string) bool {
	return name != "" && len(name) <= 4096 && filepath.IsAbs(name) && filepath.Clean(name) == name &&
		strings.EqualFold(filepath.Ext(name), extension) && !strings.ContainsAny(name, "\x00\r\n")
}

// Workstation's CLI operates on a VMX path. Read only files it enumerates
// or its own inventory registers, never a request path. A VMX can configure
// arbitrary host resources, so a non-root account must not control it or be
// able to replace any path component.
func readVMwareFile(name string) ([]byte, error) {
	var data []byte
	var err error
	if enter := hostexec.InHostMounts(func() {
		data, err = readVMwareOwned("/", name, 0)
	}); enter != nil {
		return nil, errUnavailable
	}
	return data, err
}

func readVMwareOwned(root, name string, uid uint32) ([]byte, error) {
	if name != vmwareInventory && !vmwareConfigPath(name) && !vmwareFilePath(name, ".vmsd") {
		return nil, errInvalid
	}
	dir, err := trustedVMDirectory(root, filepath.Dir(name), uid)
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, filepath.Base(name))
	original, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	st, ok := original.Sys().(*syscall.Stat_t)
	if !ok || !original.Mode().IsRegular() || st.Uid != uid || original.Mode().Perm()&0022 != 0 || st.Nlink != 1 || original.Size() > vmwareMaxFile {
		return nil, errUnavailable
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if actual, err := f.Stat(); err != nil || !os.SameFile(original, actual) {
		return nil, errConflict
	}
	data, err := io.ReadAll(io.LimitReader(f, vmwareMaxFile+1))
	if len(data) > vmwareMaxFile {
		return nil, errOutput
	}
	return data, err
}

// VMX and inventory files are line-oriented. Never evaluate an escape as
// a second filename. A path not represented literally stays unavailable.
func vmwareFields(data []byte) map[string]string {
	fields := make(map[string]string)
	for line := range strings.SplitSeq(string(data), "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.ToLower(strings.TrimSpace(key))
		value = strings.TrimSpace(value)
		if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
			fields[key] = value[1 : len(value)-1]
		}
	}
	return fields
}

func vmwareID(path string, data map[string]string) string {
	// Avoid disclosing host paths in browser URLs, audit targets or the API.
	// Replacing a VM at the same path with a different guest changes its ID.
	digest := sha256.Sum256([]byte(path + "\x00" + data["uuid.bios"]))
	return "vmx-" + hex.EncodeToString(digest[:16])
}

// A replacement VMDK can keep the same slot, VM UUID and snapshot ledger.
// Include disk and removable media settings without returning their paths.
func vmwareStorageRevision(data map[string]string) string {
	storage := make(map[string]string)
	for key, value := range data {
		device, _, _ := strings.Cut(key, ".")
		if vmwareDisk.MatchString(device) || key == "checkpoint.vmstate" || key == "workingdir" || key == "nvram" {
			storage[key] = value
		}
	}
	return cloudDependencyRevision(storage)
}

func vmwareMachine(path string, data map[string]string, running bool) Machine {
	m := Machine{ID: vmwareID(path, data), Name: data["displayname"], State: "stopped"}
	if m.Name == "" {
		m.Name = strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	}
	if running {
		m.State = "running"
	} else if strings.HasSuffix(strings.ToLower(data["checkpoint.vmstate"]), ".vmss") {
		m.State = "suspended"
	}
	if data["config.version"] == "" || data["virtualhw.version"] == "" || data["encryption.keysafe"] != "" {
		m.Note = "Controls require an unencrypted VMX file owned by root, with no symbolic links or directories writable by other accounts."
		return m
	}
	m.vmxPath = path
	m.vmxStorage = vmwareStorageRevision(data)
	m.identity = data["uuid.bios"]
	m.CPUs, _ = strconv.Atoi(data["numvcpus"])
	m.MemoryMiB, _ = strconv.Atoi(data["memsize"])
	m.OS = data["guestos"]
	return m
}
