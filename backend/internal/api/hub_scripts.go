package api

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"golang.org/x/sys/unix"
)

// A script is installed locally by root. No Dashboard or Hub request
// supplies a path, program, parameter, interpreter or environment variable.
// The revision covers this exact launch policy as well as the file's bytes.
var scriptPolicy = []string{
	"/usr/bin/systemd-run", "--quiet", "--collect", "--wait", "--pipe", "--service-type=exec",
	"--property=DynamicUser=yes", "--property=NoNewPrivileges=yes",
	"--property=CapabilityBoundingSet=", "--property=ProtectSystem=strict",
	"--property=ProtectHome=yes", "--property=PrivateTmp=yes",
	"--property=PrivateNetwork=yes", "--property=PrivateDevices=yes",
	"--property=ProtectKernelTunables=yes", "--property=ProtectKernelModules=yes",
	"--property=ProtectControlGroups=yes", "--property=RestrictNamespaces=yes",
	"--property=RestrictSUIDSGID=yes", "--property=LockPersonality=yes",
	"--property=InaccessiblePaths=-/var/lib/just-dashboard -/etc/just-dashboard",
	"--property=TemporaryFileSystem=/run:ro",
	"--property=TasksMax=32", "--property=MemoryMax=256M", "--property=CPUQuota=50%",
	"--property=RuntimeMaxSec=1500s", "--property=TimeoutStopSec=5s",
	"--property=KillMode=control-group", "--property=UMask=0077",
	"--", "/usr/bin/env", "-i", "PATH=/usr/bin:/bin", "/bin/sh", "-s",
}

func (s *Server) hubScripts() *hublink.ScriptHost {
	return &hublink.ScriptHost{
		Identity: "A temporary, unprivileged systemd account running /bin/sh with an empty environment except PATH=/usr/bin:/bin.",
		Limits:   "One run at a time, up to 25 minutes, 32 tasks, 256 MiB and half a CPU. Private network and temporary files, read-only system files, no home directories. Output is discarded.",
		Policy:   scriptPolicy,
		Files:    func() ([]hublink.ScriptFile, error) { return readHubScripts("/etc", 0) },
		Spend:    s.hubSpend,
		Launch:   launchHubScript,
		Stop:     stopHubScript,
	}
}

// Open every component from the parent descriptor, without following links.
// Only names from the directory listing are opened, never the ID in a call.
func readHubScripts(etc string, uid uint32) ([]hublink.ScriptFile, error) {
	parent := unix.AT_FDCWD
	for _, part := range []string{etc, "just-dashboard", "hub-scripts"} {
		fd, err := unix.Openat(parent, part, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW|unix.O_DIRECTORY, 0)
		if errors.Is(err, unix.ENOENT) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		dir := os.NewFile(uintptr(fd), part)
		defer dir.Close()
		var st unix.Stat_t
		if unix.Fstat(fd, &st) != nil || st.Uid != uid || st.Mode&0022 != 0 {
			return nil, hublink.ErrScriptFiles
		}
		parent = fd
		if part != "hub-scripts" {
			continue
		}
		names, err := dir.Readdirnames(129)
		if err != nil && !errors.Is(err, io.EOF) {
			return nil, err
		}
		if len(names) > 128 {
			return nil, hublink.ErrScriptFiles
		}
		var out []hublink.ScriptFile
		for _, name := range names {
			id, ok := strings.CutSuffix(name, ".sh")
			if !ok {
				continue
			}
			if !hublink.ValidScriptID(id) || len(out) >= hublink.MaxScripts {
				return nil, hublink.ErrScriptFiles
			}
			file, err := readHubScript(fd, name, uid)
			if err != nil {
				return nil, err
			}
			file.ID = id
			out = append(out, file)
		}
		return out, nil
	}
	return nil, hublink.ErrScriptFiles
}

func readHubScript(dir int, name string, uid uint32) (hublink.ScriptFile, error) {
	const max = 64 << 10
	var st, after unix.Stat_t
	if unix.Fstatat(dir, name, &st, unix.AT_SYMLINK_NOFOLLOW) != nil || st.Mode&unix.S_IFMT != unix.S_IFREG || st.Nlink != 1 ||
		st.Mode&0022 != 0 || st.Uid != uid || st.Size < 1 || st.Size > max {
		return hublink.ScriptFile{}, hublink.ErrScriptFiles
	}
	fd, err := unix.Openat(dir, name, unix.O_RDONLY|unix.O_NONBLOCK|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return hublink.ScriptFile{}, err
	}
	f := os.NewFile(uintptr(fd), name)
	defer f.Close()
	stable := func() bool {
		return unix.Fstat(fd, &after) == nil && st.Dev == after.Dev && st.Ino == after.Ino &&
			st.Ctim == after.Ctim && st.Size == after.Size && after.Mode == st.Mode && after.Uid == uid && after.Nlink == 1
	}
	if !stable() {
		return hublink.ScriptFile{}, hublink.ErrScriptFiles
	}
	b, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil || int64(len(b)) != st.Size || !stable() || !utf8.Valid(b) {
		return hublink.ScriptFile{}, hublink.ErrScriptFiles
	}
	src := string(b)
	for _, r := range src {
		if r != '\n' && r != '\t' && unicode.In(r, unicode.Cc, unicode.Cf, unicode.Zl, unicode.Zp) {
			return hublink.ScriptFile{}, hublink.ErrScriptFiles
		}
	}
	stamp := fmt.Sprintf("%d/%d/%d/%d", st.Dev, st.Ino, st.Ctim.Sec, st.Ctim.Nsec)
	return hublink.ScriptFile{Source: src, Stamp: stamp}, nil
}

func scriptUnitName(unit hublink.ScriptUnit) string {
	return "jd-run-" + hex.EncodeToString(unit[:]) + ".service"
}

func stopHubScript(unit hublink.ScriptUnit) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	name := scriptUnitName(unit)
	if hostexec.CommandOnHost(ctx, "/usr/bin/systemctl", "stop", name).Run() == nil {
		return true
	}
	// --collect removes the unit as soon as it exits, including on failure.
	state, err := hostexec.CommandOnHost(ctx, "/usr/bin/systemctl", "show", "--property=LoadState", "--value", name).Output()
	return err == nil && strings.TrimSpace(string(state)) == "not-found"
}

func launchHubScript(ctx context.Context, id hublink.ScriptUnit, source string) (func() error, error) {
	// systemd-run can start as a process even on a host without a manager.
	// Refuse before launch there, as no manager can confirm cleanup.
	if dir, err := os.Stat("/run/systemd/system"); err != nil || !dir.IsDir() {
		return nil, errors.New("the host is not running systemd")
	}
	unit := scriptUnitName(id)
	args := append([]string{"--unit=" + unit}, scriptPolicy[1:]...)
	cmd := hostexec.CommandOnHost(ctx, scriptPolicy[0], args...)
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	// Only the verified local bytes go into the unit. No second pathname
	// lookup, inherited Dashboard credentials, shell interpolation or output.
	cmd.Stdin = strings.NewReader(source)
	cmd.WaitDelay = 2 * time.Second
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	return func() error {
		err := cmd.Wait()
		if ctx.Err() != nil {
			// Stopping systemd-run alone does not stop the service. Its own
			// RuntimeMaxSec is the backstop even after an abrupt restart.
			stopHubScript(id)
			return ctx.Err()
		}
		return err
	}, nil
}
