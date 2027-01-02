package procs

import (
	"context"
	"encoding/json"
	"fmt"
	"hash/maphash"
	"maps"
	"path/filepath"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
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

// unitFilesRun is one reading of the states, for everyone waiting on it.
type unitFilesRun struct {
	done   chan struct{}
	states map[string]string
	err    error
}

// enabledStates is the state of every unit file of the services and the timers
// (enabled, disabled, static, masked, alias and the rest), or none where
// systemd did not say. Each caller gets its own copy.
//
// The Services and the Scheduled page want the same reading, so one is out at
// a time and whoever asks meanwhile waits for it, for as long as its own page
// does. It may have begun before a change the caller has come to see, so the
// caller then looks for itself, which is quick where nothing changed. One that
// failed is their answer too: a systemd that hangs is not asked by each of
// them in turn.
func (s *Systemd) enabledStates(ctx context.Context) map[string]string {
	for joined := false; ; {
		s.state.mu.Lock()
		out := s.state.filesRun
		own := out == nil
		if own {
			out = &unitFilesRun{done: make(chan struct{})}
			s.state.filesRun = out
			// Detached: a closed tab does not end the others' reading.
			go s.readUnitFiles(context.WithoutCancel(ctx), out, s.state.filesGen)
		}
		s.state.mu.Unlock()
		select {
		case <-out.done:
		case <-ctx.Done():
			return map[string]string{}
		}
		if own || joined || out.err != nil {
			return maps.Clone(out.states)
		}
		joined = true
	}
}

// readUnitFiles answers everyone waiting on out, from what is kept where
// systemd's folders say the same as they did. gen is the changes made here
// until it began.
func (s *Systemd) readUnitFiles(ctx context.Context, out *unitFilesRun, gen uint64) {
	defer close(out.done)
	out.states = map[string]string{}
	out.err = safego.Try(nil, "unit file states", func() error {
		folders := s.unitFolders(ctx)
		state := unitFilesState(folders, hostexec.HostRoot())
		s.state.mu.Lock()
		age := time.Since(s.state.filesAt)
		stands := s.state.files != nil && state == s.state.filesState &&
			(state != "" && age < unitFilesLongest || age < unitFilesFor)
		kept := s.state.files
		s.state.mu.Unlock()
		if stands {
			out.states = kept
			return nil
		}
		began := time.Now()
		states, err := listUnitFiles(ctx)
		if err != nil {
			return err
		}
		out.states = states
		s.state.mu.Lock()
		defer s.state.mu.Unlock()
		// Kept under what the folders said before it ran: a unit enabled
		// meanwhile leaves states no later look agrees with. One enabled here
		// is known of, where the folders cannot say.
		if gen == s.state.filesGen {
			s.state.files, s.state.filesAt, s.state.filesState = states, began, state
		}
		return nil
	})
	s.state.mu.Lock()
	if s.state.filesRun == out {
		s.state.filesRun = nil
	}
	s.state.mu.Unlock()
}

// listUnitFiles has systemd list them.
func listUnitFiles(ctx context.Context) (map[string]string, error) {
	res, err := run(ctx, 30*time.Second, "systemctl",
		"list-unit-files", "--type=service,timer", "--no-pager", "--no-legend", "--output=json")
	if err != nil {
		return nil, err
	}
	var raw []struct {
		UnitFile string `json:"unit_file"`
		State    string `json:"state"`
	}
	if err := json.Unmarshal([]byte(res.Stdout), &raw); err != nil {
		return nil, err
	}
	states := make(map[string]string, len(raw))
	for _, r := range raw {
		states[r.UnitFile] = r.State
	}
	return states, nil
}

// forgetUnitFiles drops the kept unit-file states after a command that changes
// them, and lets a reading begun before it be neither joined nor kept.
func (s *Systemd) forgetUnitFiles() {
	s.state.mu.Lock()
	s.state.files, s.state.filesRun = nil, nil
	s.state.filesGen++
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
// link itself. Editing an existing drop-in leaves its directory unchanged,
// though its [Install] section can change a unit from static to disabled.
// "" is not known, which one folder that cannot be read is enough for.
func unitFilesState(folders []string, root string) string {
	var h maphash.Hash
	h.SetSeed(unitFilesSeed)
	read := 0
	for _, folder := range folders {
		entries, there, err := hostexec.Marks(root, folder)
		if err != nil {
			return ""
		}
		fmt.Fprintf(&h, "%s %t\n", folder, there)
		if there {
			read++
		}
		for _, entry := range entries {
			fmt.Fprintf(&h, "%s %s\n", entry.Name, entry.FileMark)
			if strings.HasSuffix(entry.Name, ".d") && !markDropIns(&h, root, filepath.Join(folder, entry.Name)) {
				return ""
			}
		}
	}
	if read == 0 {
		return ""
	}
	return fmt.Sprintf("%016x", h.Sum64())
}

// A drop-in directory or a .conf file can itself be a link. Resolve both
// under the host's root, including links with absolute targets.
func markDropIns(h *maphash.Hash, root, dir string) bool {
	entries, there, err := hostexec.Marks(root, dir)
	if err != nil || !there {
		return false
	}
	for _, entry := range entries {
		if !strings.HasSuffix(entry.Name, ".conf") {
			continue
		}
		if entry.IsLink() {
			entry.FileMark, err = hostexec.Mark(root, filepath.Join(dir, entry.Name))
		}
		if err != nil || !entry.There() {
			return false
		}
		fmt.Fprintf(h, "%s %s\n", entry.Name, entry.FileMark)
	}
	return true
}
