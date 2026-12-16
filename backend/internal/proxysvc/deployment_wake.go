package proxysvc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
)

var (
	wakeSocketPath = regexp.MustCompile(`^/[a-zA-Z0-9._/-]+/wake\.sock$`)
	wakeRouteName  = regexp.MustCompile(`^just-dashboard-env-[1-9][0-9]*\.conf$`)
)

// ValidateNginxWakeSocket checks the literal address embedded in an unquoted
// nginx directive. Keep a bad override from taking down unrelated sites, or
// displacing the previous listener during an upgrade.
func ValidateNginxWakeSocket(path string) error {
	if len(path) > maxSocketPath || !wakeSocketPath.MatchString(path) || filepath.Clean(path) != path {
		return fmt.Errorf("JD_WAKE_SOCKET_DIR must give an absolute nginx socket path of at most %d bytes using letters, digits, /, _, . and -", maxSocketPath)
	}
	return nil
}

const wakeLocation = "    location = " + wakeURI + " {\n        internal;\n        proxy_pass http://unix:"

// nginxRouteWake recognises only the generated location for this deployment.
// There can be several copies, one for each group of domains on the route.
func nginxRouteWake(name, content string) (string, error) {
	if !strings.Contains("\n"+content, "\n"+managedMarker+"\n# Site: "+name+"\n") ||
		!strings.Contains(content, wakeURI) {
		return "", nil
	}
	_, rest, ok := strings.Cut(content, wakeLocation)
	path, _, found := strings.Cut(rest, ":/wake/"+name+";\n")
	count := strings.Count(content, wakeLocation+path+":/wake/"+name+";\n")
	if !ok || !found || ValidateNginxWakeSocket(path) != nil || count == 0 ||
		count != strings.Count(content, ":/wake/"+name+";") || count != strings.Count(content, "auth_request "+wakeURI+";") {
		return "", fmt.Errorf("cannot identify the wake socket in %s", name)
	}
	return path, nil
}

func (s *Service) wakeRouteLocked(name string) (DeploymentRouteSnapshot, string, error) {
	if !wakeRouteName.MatchString(name) {
		return DeploymentRouteSnapshot{}, "", ErrUnsafePath
	}
	path, link, err := s.deploymentRoutePaths(name)
	if err != nil {
		return DeploymentRouteSnapshot{}, "", err
	}
	expected := s.confdPath(name)
	if link != "" {
		expected = filepath.Join(s.nginxDir, "sites-available", name)
		if dir, err := filepath.EvalSymlinks(filepath.Dir(link)); err != nil || dir != filepath.Dir(link) {
			return DeploymentRouteSnapshot{}, "", ErrUnsafePath
		}
	}
	// allowedPath resolves links inside nginx's tree. A link to a different
	// site must never make that other site a migration target.
	if path != expected {
		return DeploymentRouteSnapshot{}, "", ErrUnsafePath
	}
	if info, err := os.Lstat(path); errors.Is(err, os.ErrNotExist) {
		return DeploymentRouteSnapshot{}, "", nil
	} else if err != nil || !info.Mode().IsRegular() {
		return DeploymentRouteSnapshot{}, "", ErrUnsafePath
	}
	snapshot, err := s.snapshotDeploymentRouteLocked(name)
	if err != nil {
		return snapshot, "", err
	}
	if link != "" {
		if snapshot.LinkExisted {
			if resolved, err := filepath.EvalSymlinks(link); err != nil || resolved != path {
				return snapshot, "", ErrUnsafePath
			}
		} else if enablingLink(link, path) == "" {
			return snapshot, "", nil
		}
	}
	socket, err := nginxRouteWake(name, snapshot.Content)
	if err == nil && socket == "" && strings.Contains(snapshot.Content, ":/wake/"+name+";") {
		err = fmt.Errorf("cannot identify the managed wake location in %s", name)
	}
	return snapshot, socket, err
}

// A successful stat as root says nothing about an nginx worker's ability
// to traverse the host path. Never change modes on an operator's directory.
func (s *Service) nginxCanReachWake(hostPath string) bool {
	if !filepath.IsAbs(hostPath) {
		return false
	}
	gid, known := s.nginxWorkerGID()
	for dir := filepath.Dir(hostPath); ; dir = filepath.Dir(dir) {
		info, err := os.Lstat(dir)
		if err != nil || !info.IsDir() {
			return false
		}
		search := os.FileMode(0o001)
		if known && int(info.Sys().(*syscall.Stat_t).Gid) == gid {
			search = 0o010
		}
		if info.Mode()&search == 0 {
			return false
		}
		if dir == "/" {
			return true
		}
	}
}

// NginxRouteWake reports the wake address of an enabled deployment route.
// It is evidence of a route to update, never permission to bind that path.
func (s *Service) NginxRouteWake(name string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, socket, err := s.wakeRouteLocked(name)
	return socket, err
}

// MigrateNginxWake shares ApplyDeploymentRoute's snapshot, validation, reload
// and recovery boundary. Re-read under the cutover lock and change only the
// wake: the live file can carry newer certificates, gates and operator edits
// than the release snapshot. After an interrupted write it may already name
// the new socket on disk while nginx still serves the old configuration.
func (s *Service) MigrateNginxWake(ctx context.Context, name string) error {
	next := s.nginxWakeSocket()
	if err := ValidateNginxWakeSocket(next); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	snapshot, old, err := s.wakeRouteLocked(name)
	if err != nil || old == "" {
		return err
	}
	content := strings.ReplaceAll(snapshot.Content, wakeLocation+old+":/wake/"+name+";\n", wakeLocation+next+":/wake/"+name+";\n")
	_, err = s.applyNginxRouteLocked(ctx, snapshot, &SiteSpec{Name: name}, content, true)
	return err
}
