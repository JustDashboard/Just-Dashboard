package dockerx

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/portalloc"
	"gopkg.in/yaml.v3"
)

const composePortsHeader = "# Just Dashboard automatic published ports\n"

type composePortConfiguration struct {
	Services map[string]struct {
		NetworkMode string           `json:"network_mode"`
		Ports       []map[string]any `json:"ports"`
	} `json:"services"`
}

func composePortFingerprint(raw []byte) (string, error) {
	var config composePortConfiguration
	if err := json.Unmarshal(raw, &config); err != nil {
		return "", errors.New("could not read Compose port configuration")
	}
	source, err := json.Marshal(config)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("# source-ports: %x", sha256.Sum256(source)), nil
}

// composePortOverride contains only port bindings, never interpolated environment
// values or credentials from `compose config`. Source files remain untouched.
func composePortOverride(raw []byte) ([]byte, error) {
	var config composePortConfiguration
	if err := json.Unmarshal(raw, &config); err != nil {
		return nil, errors.New("could not read Compose port configuration")
	}
	fingerprint, _ := composePortFingerprint(raw)
	services := map[string]any{}
	names := make([]string, 0, len(config.Services))
	for name := range config.Services {
		names = append(names, name)
	}
	sort.Strings(names)
	reserved := map[int]bool{}
	for _, name := range names {
		service := config.Services[name]
		if service.NetworkMode == "host" || len(service.Ports) == 0 {
			continue
		}
		changed := false
		groups := map[string][]map[string]any{}
		for _, port := range service.Ports {
			if published, ok := port["published"]; ok && fmt.Sprint(published) != "0" && fmt.Sprint(published) != "" {
				groups[fmt.Sprint(published)] = append(groups[fmt.Sprint(published)], port)
			}
		}
		keys := make([]string, 0, len(groups))
		for key := range groups {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		for _, key := range keys {
			preferred, err := strconv.Atoi(key)
			// A published range is a preference for allocation too. The actual
			// chosen binding is always one stable number.
			if err != nil {
				first, _, _ := strings.Cut(key, "-")
				preferred, _ = strconv.Atoi(first)
			}
			preferred = max(1024, preferred)
			selected, err := portalloc.Select(preferred, 1024, reserved, func(candidate int) error {
				for _, port := range groups[key] {
					address, _ := port["host_ip"].(string)
					protocol, _ := port["protocol"].(string)
					if err := portalloc.Available(address, protocol, candidate); err != nil {
						return err
					}
				}
				return nil
			})
			if err != nil {
				return nil, err
			}
			reserved[selected] = true
			for _, port := range groups[key] {
				port["published"] = strconv.Itoa(selected)
			}
			changed = true
		}
		if changed {
			var ports yaml.Node
			if err := ports.Encode(service.Ports); err != nil {
				return nil, err
			}
			ports.Tag = "!override"
			services[name] = map[string]any{"ports": &ports}
		}
	}
	if len(services) == 0 {
		return nil, errors.New("the conflicting Compose ports cannot be remapped")
	}
	raw, err := yaml.Marshal(map[string]any{"services": services})
	if err != nil {
		return nil, err
	}
	return append([]byte(composePortsHeader+fingerprint+"\n"), raw...), nil
}

// currentPortOverride says whether the next compose run in dir reads the
// dashboard's port override: it is there, it is the dashboard's, and it was
// made for the ports the stack's files publish now. runComposePorts drops
// one that is not before it runs, so a command that only reads, as
// ServiceHashes does, adds the override exactly when a run would. It changes
// nothing.
func currentPortOverride(ctx context.Context, dir string, base, environment []string, override string) bool {
	if stat, err := os.Lstat(override); err != nil || !stat.Mode().IsRegular() {
		return false
	}
	raw, err := ReadComposeFile(override)
	if err != nil || !strings.HasPrefix(raw, composePortsHeader) {
		return false
	}
	command := hostexec.CommandInDir(ctx, dir, "docker", append(append([]string{}, base...), "config", "--format", "json")...)
	command.Env = environment
	output := &boundedComposeBuffer{limit: 8 << 20}
	command.Stdout = output
	if command.Run() != nil {
		return false
	}
	current, err := composePortFingerprint(output.Bytes())
	if err != nil {
		return false
	}
	lines := strings.SplitN(raw, "\n", 3)
	return len(lines) >= 2 && lines[1] == current
}

// runComposePorts retries only failed starts caused by host port allocation.
// The generated override is retained so subsequent stops, starts and recovery
// refer to the same configuration. Docker's inspection remains the address source.
func runComposePorts(ctx context.Context, dir string, base, action, environment []string, override string, emit func(LogLine) error) (int, error) {
	return runComposePortsWith(ctx, dir, base, action, environment, override, emit, streamCommand, (*exec.Cmd).Run)
}

// Dashboard jobs stop the whole process group. Deployment releases and
// removal plans retain their own command lifetime through runComposePorts.
func runComposePortsWith(ctx context.Context, dir string, base, action, environment []string, override string, emit func(LogLine) error, stream func(context.Context, *exec.Cmd, chan<- LogLine) (int, error), config func(*exec.Cmd) error) (int, error) {
	args := append([]string{}, base...)
	if stat, err := os.Lstat(override); err == nil {
		if !stat.Mode().IsRegular() {
			return -1, errors.New("automatic Compose port file is not a regular file")
		}
		raw, err := os.ReadFile(override)
		if err != nil {
			return -1, err
		}
		if !strings.HasPrefix(string(raw), composePortsHeader) {
			return -1, errors.New("automatic Compose port filename is occupied by an operator file")
		}
		// An edited source port list invalidates previous automatic choices.
		command := hostexec.CommandInDir(ctx, dir, "docker", append(append([]string{}, base...), "config", "--format", "json")...)
		command.Env = environment
		output := &boundedComposeBuffer{limit: 8 << 20}
		command.Stdout = output
		if err := config(command); err != nil {
			return -1, fmt.Errorf("read current Compose ports: %w", err)
		}
		current, err := composePortFingerprint(output.Bytes())
		if err != nil {
			return -1, err
		}
		oldLines := strings.SplitN(string(raw), "\n", 3)
		if len(oldLines) < 2 || oldLines[1] != current {
			if err := os.Remove(override); err != nil {
				return -1, err
			}
		} else {
			args = append(args, "-f", override)
		}
	} else if !os.IsNotExist(err) {
		return -1, err
	}
	for attempt := 0; attempt < 3; attempt++ {
		command := hostexec.CommandInDir(ctx, dir, "docker", append(append([]string{}, args...), action...)...)
		command.Env = environment
		lines := make(chan LogLine, 64)
		done := make(chan struct{})
		conflict := false
		var emitErr error
		go func() {
			defer close(done)
			for line := range lines {
				if portalloc.IsConflict(errors.New(line.Text)) {
					conflict = true
				}
				if emit != nil && emitErr == nil {
					emitErr = emit(line)
				}
			}
		}()
		code, err := stream(ctx, command, lines)
		close(lines)
		<-done
		if emitErr != nil {
			return code, emitErr
		}
		if code == 0 && err == nil {
			return 0, nil
		}
		if attempt >= 2 || !conflict || len(action) == 0 || (action[0] != "up" && action[0] != "start" && action[0] != "restart") {
			return code, err
		}
		configCommand := hostexec.CommandInDir(ctx, dir, "docker", append(append([]string{}, base...), "config", "--format", "json")...)
		configCommand.Env = environment
		output := &boundedComposeBuffer{limit: 8 << 20}
		configCommand.Stdout = output
		if configErr := config(configCommand); configErr != nil {
			return code, fmt.Errorf("read Compose ports after bind conflict: %w", configErr)
		}
		raw, configErr := composePortOverride(output.Bytes())
		if configErr != nil {
			return code, configErr
		}
		temp, writeErr := os.CreateTemp(filepath.Dir(override), ".jd-port-*")
		if writeErr != nil {
			return code, writeErr
		}
		_, writeErr = temp.Write(raw)
		closeErr := temp.Close()
		if writeErr == nil {
			writeErr = closeErr
		}
		if writeErr == nil {
			writeErr = os.Rename(temp.Name(), override)
		}
		os.Remove(temp.Name())
		if writeErr != nil {
			return code, writeErr
		}
		args = append(append([]string{}, base...), "-f", override)
		if action[0] != "up" {
			action = append([]string{"up", "-d", "--no-build"}, action[1:]...)
		}
		if emit != nil {
			if err := emit(LogLine{Stream: "status", Text: "A host port is occupied. Retrying with available, persistent ports; the existing port owner remains running."}); err != nil {
				return code, err
			}
		}
	}
	return -1, errors.New("Compose ports remained unavailable")
}
