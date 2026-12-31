package vms

import (
	"context"
	"regexp"
	"strconv"
	"strings"
)

var pveAuxiliaryDisk = regexp.MustCompile(`^(efidisk|tpmstate|unused)[0-9]+$`)

// The guest UUID survives disk replacement. Keep the raw volume reference
// and its slot in the review even for unused, EFI and TPM volumes omitted
// from the disk capacity total. These values never enter the public API.
func pveStorageRevision(config map[string]string) string {
	storage := make(map[string]string)
	for key, value := range config {
		if pveDisk.MatchString(key) || pveAuxiliaryDisk.MatchString(key) || key == "scsihw" || key == "vmstate" || key == "vmstatestorage" {
			storage[key] = value
		}
	}
	return cloudDependencyRevision(storage)
}

func pveConfig(ctx context.Context, r runner, id string) (map[string]string, error) {
	if !pveVMID.MatchString(id) {
		return nil, errInvalid
	}
	out, err := r.run(ctx, "qm", "config", id, "--current", "1")
	if err != nil {
		return nil, err
	}
	config := make(map[string]string)
	for line := range strings.SplitSeq(string(out), "\n") {
		if key, value, ok := strings.Cut(line, ": "); ok {
			if _, duplicate := config[key]; duplicate {
				return nil, errConflict
			}
			config[key] = value
		}
	}
	if len(config) == 0 {
		return nil, errConflict
	}
	return config, nil
}

// A VMID is a reusable slot. An SMBIOS UUID identifies the installed guest,
// while a generation UUID changes on clones and some restores. Creation time
// helps distinguish imported copies but is not unique enough on its own.
func pveIdentity(config map[string]string) string {
	var bios, created string
	for field := range strings.SplitSeq(config["smbios1"], ",") {
		if value, ok := strings.CutPrefix(field, "uuid="); ok {
			bios = pveUUID(value)
		}
	}
	generation := pveUUID(config["vmgenid"])
	if bios == "" && generation == "" {
		return ""
	}
	for field := range strings.SplitSeq(config["meta"], ",") {
		if value, ok := strings.CutPrefix(field, "ctime="); ok {
			if _, err := strconv.ParseUint(value, 10, 64); err == nil {
				created = value
			}
		}
	}
	return bios + "|" + generation + "|" + created
}

func pveUUID(value string) string {
	value = strings.ToLower(value)
	if !vmUUID.MatchString(value) || value == "00000000-0000-0000-0000-000000000000" || value == "ffffffff-ffff-ffff-ffff-ffffffffffff" {
		return ""
	}
	return value
}

// qm selects by number only. Recheck the guest and provider locks after
// any guest agent or snapshot reads, immediately before invoking qm.
func pveCheckTarget(ctx context.Context, r runner, id, identity, storage, action string) error {
	if identity == "" || storage == "" {
		return errConflict
	}
	config, err := pveConfig(ctx, r, id)
	if err != nil {
		return err
	}
	if pveIdentity(config) != identity || pveStorageRevision(config) != storage || (config["template"] == "1" && action != "clone") ||
		(config["protection"] == "1" && action == "delete") {
		return errConflict
	}
	if lock := config["lock"]; lock != "" && !(lock == "suspended" && action == "resume") {
		return errConflict
	}
	return nil
}
