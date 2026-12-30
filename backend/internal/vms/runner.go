package vms

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// Use the same paths at discovery and at execution. The server's virtual
// machine managers must never inherit the dashboard's keys, proxy settings
// or an environment variable pointing at another server.
const hostPath = "/usr/local/sbin:/usr/local/bin:/snap/bin:/usr/sbin:/usr/bin:/sbin:/bin"

type hostRunner struct{}

func (hostRunner) available(ctx context.Context, tool string) bool {
	return executable(ctx, tool) != ""
}

func executable(ctx context.Context, tool string) string {
	if ctx.Err() != nil || tool == "" || filepath.Base(tool) != tool {
		return ""
	}
	var path string
	// A host symlink can have an absolute target (snap clients, for
	// example). Resolve it in the same namespace that will execute it.
	if err := hostexec.InHostMounts(func() {
		for dir := range strings.SplitSeq(hostPath, ":") {
			p := filepath.Join(dir, tool)
			if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && info.Mode().Perm()&0111 != 0 {
				path = p
				return
			}
		}
	}); err != nil {
		return ""
	}
	return path
}

func (hostRunner) socket(path string) bool {
	info, err := os.Stat(hostexec.HostPath(path))
	return err == nil && info.Mode()&os.ModeSocket != 0
}

// A cold VBoxManage invocation, even a list, can start VBoxSVC. Guests
// launched by that daemon or by Workstation must belong to the host,
// not die when an upgrade replaces the dashboard container. A transient
// scope inherits our clean environment and survives until the last child.
func vmHostScope(path string, args []string) []string {
	scope := []string{"--quiet", "--scope", "--collect"}
	for _, arg := range args {
		if strings.Contains(arg, "$") {
			// New systemd expands variables even in an argv. Older versions that
			// lack this flag must refuse the command rather than reinterpret it.
			scope = append(scope, "--expand-environment=no")
			break
		}
	}
	return append(append(scope, "--", path), args...)
}

func hostCommand(ctx context.Context, tool string, args ...string) (*exec.Cmd, error) {
	path := executable(ctx, tool)
	if path == "" {
		return nil, errUnavailable
	}
	if tool == vbox || tool == "vmrun" {
		scope := executable(ctx, "systemd-run")
		if scope == "" || !(hostRunner{}).socket("/run/systemd/private") {
			return nil, fail("This manager needs systemd-run on the server so its virtual machines can stay running through dashboard updates.")
		}
		args = vmHostScope(path, args)
		path = scope
	}
	cmd := hostexec.CommandOnHost(ctx, path, args...)
	cmd.Env = []string{
		"PATH=" + hostPath, "HOME=/root", "USER=root", "LOGNAME=root",
		"LC_ALL=C", "LANG=C", "TZ=UTC", "TERM=xterm-256color",
	}
	cmd.Env = append(cmd.Env, incusClientEnv(tool)...)
	return cmd, nil
}

const maxOutput = 8 << 20

type limitedOutput struct {
	buffer   bytes.Buffer
	cancel   context.CancelFunc
	exceeded bool
}

func (w *limitedOutput) Write(p []byte) (int, error) {
	if len(p) > maxOutput-w.buffer.Len() {
		w.exceeded = true
		w.cancel()
		return 0, errOutput
	}
	return w.buffer.Write(p)
}

func (hostRunner) run(ctx context.Context, tool string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd, err := hostCommand(ctx, tool, args...)
	if err != nil {
		return nil, err
	}
	out := &limitedOutput{cancel: cancel}
	cmd.Stdout = out
	_, err = hostexec.RunGroup(ctx, cmd, time.Second)
	if out.exceeded {
		return nil, errOutput
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, errCommand
	}
	return out.buffer.Bytes(), nil
}
