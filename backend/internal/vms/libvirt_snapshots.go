package vms

import (
	"context"
	"regexp"
	"strings"
	"time"
)

// virsh formats the name column for display. Match its rows against the
// raw names instead of trimming a name that will later be passed to virsh.
var libvirtSnapshotRow = regexp.MustCompile("^(.+?)[ \t]+([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2} [+-][0-9]{4})[ \t]+([a-z-]+)$")

func libvirtOfflineSnapshot(state string) bool {
	return state == "shutoff" || state == "disk-snapshot"
}

func libvirtSnapshots(ctx context.Context, r runner, id string) ([]Snapshot, error) {
	all, err := virsh(ctx, r, "snapshot-list", id, "--name")
	if err != nil {
		return nil, err
	}
	var names []Snapshot
	for name := range strings.SplitSeq(string(all), "\n") {
		if name != "" {
			names = append(names, Snapshot{ID: name, Name: name, NoRestore: true})
		}
	}
	if len(names) == 0 {
		return nil, nil
	}
	// Get all creation times in a single call. If the two lists disagree,
	// keep the names visible without allowing a name-only delete or restore.
	table, err := virsh(ctx, r, "snapshot-list", id)
	if err != nil {
		return names, nil
	}
	rows := make(map[string]Snapshot, len(names))
	for line := range strings.SplitSeq(string(table), "\n") {
		line = strings.TrimSpace(line)
		if strings.Trim(line, "-") == "" || strings.Join(strings.Fields(line), " ") == "Name Creation Time State" {
			continue
		}
		match := libvirtSnapshotRow.FindStringSubmatch(line)
		if match == nil {
			return names, nil
		}
		name := match[1]
		created, err := time.Parse("2006-01-02 15:04:05 -0700", match[2])
		if err != nil || created.Unix() <= 0 || rows[name].ID != "" {
			return names, nil
		}
		rows[name] = Snapshot{ID: name, Name: name, Created: created.UTC().Format(time.RFC3339), NoRestore: !libvirtOfflineSnapshot(match[3])}
	}
	if len(rows) != len(names) {
		return names, nil
	}
	verified := make([]Snapshot, len(names))
	for i, snap := range names {
		item, ok := rows[snap.ID]
		if !ok {
			return names, nil
		}
		verified[i] = item
		delete(rows, snap.ID)
	}
	return verified, nil
}
