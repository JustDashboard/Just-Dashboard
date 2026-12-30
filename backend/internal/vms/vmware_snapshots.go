package vms

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"path/filepath"
	"strconv"
	"strings"
)

// vmrun identifies recovery points by name alone. Workstation's sibling
// snapshot database also records each entry's UID and creation time. Never
// follow an alternate working directory or a filename from inside a VMX.
func (d vmwareDriver) snapshotRevision(m Machine, config map[string]string) string {
	if !vmwareConfigPath(m.vmxPath) || len(m.Snapshots) == 0 {
		return ""
	}
	for _, key := range []string{"workingdir", "snapshotdirectory", "snapshot.directory"} {
		if dir := config[key]; dir != "" && dir != "." && dir != filepath.Dir(m.vmxPath) {
			return ""
		}
	}
	path := strings.TrimSuffix(m.vmxPath, filepath.Ext(m.vmxPath)) + ".vmsd"
	raw, err := d.file(path)
	if err != nil {
		return ""
	}
	fields := vmwareFields(raw)
	if fields["snapshot.numsnapshots"] != strconv.Itoa(len(m.Snapshots)) {
		return ""
	}
	names := make(map[string]bool, len(m.Snapshots))
	for _, s := range m.Snapshots {
		names[s.Name] = true
	}
	seen := make(map[uint64]bool)
	for i := range m.Snapshots {
		key := "snapshot" + strconv.Itoa(i) + "."
		name := fields[key+"displayname"]
		uid, err := strconv.ParseUint(fields[key+"uid"], 10, 32)
		if err != nil || uid == 0 || seen[uid] || !names[name] {
			return ""
		}
		seen[uid] = true
		delete(names, name)
		// Workstation can write the low 32 bits as a signed decimal.
		high, highErr := strconv.ParseUint(fields[key+"createtimehigh"], 10, 32)
		low, lowErr := strconv.ParseInt(fields[key+"createtimelow"], 10, 64)
		if highErr != nil || high == 0 || lowErr != nil || low < math.MinInt32 || low > math.MaxUint32 {
			return ""
		}
	}
	// Keep file paths and other private metadata out of the public ledger.
	digest := sha256.Sum256(raw)
	return hex.EncodeToString(digest[:])
}
