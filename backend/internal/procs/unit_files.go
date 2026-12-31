package procs

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/maphash"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// `systemctl list-unit-files` has systemd itself open and parse every unit
// file installed, with everything else asked of it waiting: more than a second
// of PID 1 on an ordinary server, for a list that changes when somebody
// enables, installs or edits a unit. Its answer is worked out from the folders
// systemd looks in and from nothing it remembers, so it stands until one of
// those says something else.

const (
	// unitFilesFor is how long the states stand where the folders cannot be
	// looked in, for the same change made in a shell.
	unitFilesFor = 30 * time.Second
	// unitFilesLongest is how long they stand on the folders' word, for what
	// that does not show: a unit linked in from elsewhere and edited there.
	unitFilesLongest = 10 * time.Minute
)

// enabledStates is the state of every unit file of the services and the timers
// (enabled, disabled, static, masked, alias and the rest). Each caller gets its
// own copy.
func (s *Systemd) enabledStates(ctx context.Context) map[string]string {
	// One reading at a time: the Services and the Scheduled page want the same
	// one. It waits for another caller's no longer than that one may take.
	s.state.filesTurn.Lock()
	defer s.state.filesTurn.Unlock()
	folders := s.unitFolders(ctx)
	state := unitFilesState(folders, hostexec.HostPath)
	s.state.mu.Lock()
	if age := time.Since(s.state.filesAt); s.state.files != nil && state == s.state.filesState &&
		(state != "" && age < unitFilesLongest || age < unitFilesFor) {
		states := maps.Clone(s.state.files)
		s.state.mu.Unlock()
		return states
	}
	s.state.mu.Unlock()
	states := map[string]string{}
	began := time.Now()
	res, err := run(ctx, 30*time.Second, "systemctl",
		"list-unit-files", "--type=service,timer", "--no-pager", "--no-legend", "--output=json")
	if err != nil {
		return states
	}
	var raw []struct {
		UnitFile string `json:"unit_file"`
		State    string `json:"state"`
	}
	if json.Unmarshal([]byte(res.Stdout), &raw) != nil {
		return states
	}
	for _, r := range raw {
		states[r.UnitFile] = r.State
	}
	s.state.mu.Lock()
	// Kept under what the folders said before it ran: a unit enabled meanwhile
	// leaves states no later look agrees with.
	s.state.files, s.state.filesAt, s.state.filesState = maps.Clone(states), began, state
	s.state.mu.Unlock()
	return states
}

// forgetUnitFiles drops the kept unit-file states after a command that changes
// them.
func (s *Systemd) forgetUnitFiles() {
	s.state.mu.Lock()
	s.state.files = nil
	s.state.mu.Unlock()
}

// ofKind is the unit files of one kind among states.
func ofKind(states map[string]string, suffix string) map[string]string {
	maps.DeleteFunc(states, func(name, _ string) bool { return !strings.HasSuffix(name, suffix) })
	return states
}

// unitFolders are the folders systemd reads units from, which is settled when
// it is built and asked once.
func (s *Systemd) unitFolders(ctx context.Context) []string {
	s.state.mu.Lock()
	folders := s.state.folders
	s.state.mu.Unlock()
	if folders != nil {
		return folders
	}
	res, err := run(ctx, 10*time.Second, "systemctl", "show", "-p", "UnitPath", "--value")
	if err != nil || res.ExitCode != 0 {
		return nil
	}
	for _, dir := range strings.Fields(res.Stdout) {
		if !strings.HasPrefix(dir, "/") {
			return nil
		}
		folders = append(folders, dir)
	}
	s.state.mu.Lock()
	s.state.folders = folders
	s.state.mu.Unlock()
	return folders
}

var unitFilesSeed = maphash.MakeSeed()

// unitFilesState names what is in systemd's folders: every entry with its
// number, size, time and mode. Enabling a unit adds a link to one of the
// .wants folders, which moves that folder's own time; masking one makes it a
// link itself. "" is not known.
func unitFilesState(folders []string, at func(string) string) string {
	var h maphash.Hash
	h.SetSeed(unitFilesSeed)
	read := 0
	for _, folder := range folders {
		entries, err := os.ReadDir(at(folder))
		if err != nil {
			fmt.Fprintf(&h, "%s -\n", folder)
			continue
		}
		read++
		fmt.Fprintf(&h, "%s\n", folder)
		for _, entry := range entries {
			info, err := os.Lstat(at(filepath.Join(folder, entry.Name())))
			if err != nil {
				fmt.Fprintf(&h, "%s -\n", entry.Name())
				continue
			}
			var inode uint64
			if stat, ok := info.Sys().(*syscall.Stat_t); ok {
				inode = stat.Ino
			}
			fmt.Fprintf(&h, "%s %d %d %d %v\n", entry.Name(), inode, info.Size(), info.ModTime().UnixNano(), info.Mode())
		}
	}
	if read == 0 {
		return ""
	}
	return fmt.Sprintf("%016x", h.Sum64())
}
