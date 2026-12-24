package deploy

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"golang.org/x/sys/unix"
)

// The wake's own listener. The proxy asks the dashboard to wake an
// application over a Unix socket rather than the dashboard's API: the API's
// routes all sit behind the network allowlist and a session, and the wake
// binds no network address. It listens in a runtime directory shared with nginx,
// or inside the volume the Docker Caddy ingress keeps its configuration in.
//
// The socket answers one thing, GET /wake/<route>, and only to a peer whose
// process is the proxy (SO_PEERCRED, then /proc/<pid>/exe): the dashboard
// runs in the host's process namespace, so the ingress container's Caddy is
// a process it can see. What it does — start an application asleep by
// design — is what any visitor's request to the domain does anyway.

var wakePathRe = regexp.MustCompile(`^/wake/(just-dashboard-env-(\d+)\.conf)$`)

type peerKey struct{}

// ServeHTTP is the wake: 200 once the application answers (with its address
// for Caddy), 401 while it is still starting after the hold, 403 when there
// is nothing asleep to wake.
func (s *Sleeper) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if peer, ok := r.Context().Value(peerKey{}).(string); ok && !wakePeerAllowed(peer) {
		s.log.Warn("refused a wake from a process that is not the proxy", "process", peer)
		http.Error(w, "only the proxy wakes an application", http.StatusForbidden)
		return
	}
	match := wakePathRe.FindStringSubmatch(r.URL.Path)
	if r.Method != http.MethodGet || match == nil {
		http.Error(w, "not a wake", http.StatusNotFound)
		return
	}
	environmentID, err := strconv.ParseInt(match[2], 10, 64)
	if err != nil || deploymentRouteName(environmentID) != match[1] {
		http.Error(w, "not a wake", http.StatusNotFound)
		return
	}
	hold := s.HoldFor(r.Context(), environmentID)
	host := r.Header.Get("X-Forwarded-Host")
	if len(host) > 253 || strings.ContainsAny(host, " \r\n\t/") {
		host = ""
	}
	outcome := s.Wake(r.Context(), environmentID, WakeRequest{Trigger: WakeByRequest, Detail: host}, hold)
	if outcome.Status == proxysvc.WakeAwake && validUpstream(outcome.Upstream) {
		w.Header().Set(proxysvc.WakeUpstreamHeader, outcome.Upstream)
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(outcome.Status)
	fmt.Fprintln(w, outcome.Reason)
}

func validUpstream(upstream string) bool {
	host, port, err := net.SplitHostPort(upstream)
	if err != nil || net.ParseIP(host) == nil {
		return false
	}
	number, err := strconv.Atoi(port)
	return err == nil && number > 0 && number < 65536
}

// The peer cannot choose its kernel credentials or substitute a renamed
// binary for the host's installed nginx. Caddy runs as root in its volume.
func wakePeerAllowed(peer string) bool {
	return peer == "nginx" || peer == "caddy"
}

func peerProcess(conn net.Conn, socket proxysvc.WakeSocket) string {
	unixConn, ok := conn.(*net.UnixConn)
	if !ok {
		return ""
	}
	raw, err := unixConn.SyscallConn()
	if err != nil {
		return ""
	}
	var cred *unix.Ucred
	if err := raw.Control(func(fd uintptr) {
		cred, _ = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
	}); err != nil || cred == nil || cred.Pid <= 0 {
		return ""
	}
	exe := filepath.Join("/proc", strconv.Itoa(int(cred.Pid)), "exe")
	switch socket.Proxy {
	case "caddy":
		if path, err := os.Readlink(exe); err == nil && cred.Uid == 0 && filepath.Base(path) == "caddy" {
			return "caddy"
		}
	case "nginx":
		if gid := socket.WorkerGID; gid != nil && cred.Uid != 0 && int(cred.Gid) != *gid {
			return ""
		}
		actual, err := os.Stat(exe)
		if err != nil {
			return ""
		}
		for _, name := range []string{"/usr/sbin/nginx", "/usr/bin/nginx", "/usr/local/sbin/nginx", "/usr/local/nginx/sbin/nginx"} {
			if installed, err := os.Stat(filepath.Join("/proc/1/root", name)); err == nil && os.SameFile(actual, installed) {
				return "nginx"
			}
		}
	}
	return ""
}

// wakeSockets keeps a listener on every socket the proxy reaches the wake
// through, and makes one again when its file goes: a recreated ingress has
// an empty volume.
type wakeSockets struct {
	sleeper *Sleeper
	mu      sync.Mutex
	open    map[string]*wakeListener
	ready   bool
	swept   bool
}

func newWakeSockets(s *Sleeper) *wakeSockets {
	return &wakeSockets{sleeper: s, open: map[string]*wakeListener{}}
}

// serving says whether the wake is listening for this host's proxy.
func (w *wakeSockets) serving() bool {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.ready
}

// ensure is called before the idle decision. A listener retained for an old
// nginx worker must never by itself authorise putting another app to sleep.
func (w *wakeSockets) ensure(ctx context.Context, routes []SleepEnvironment, complete bool) {
	proxy := w.sleeper.proxy()
	if proxy == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.ready = false
	keep := map[string]bool{}
	if len(routes) > 0 {
		wanted, err := proxy.WakeSockets(ctx)
		if err != nil {
			w.sleeper.log.Warn("the wake socket's place could not be found", "error", err)
			return
		}
		for _, socket := range wanted {
			keep[socket.Path] = true
			if socket.Proxy == "nginx" {
				if !w.ensureNginx(ctx, proxy, routes, socket, complete) {
					return
				}
			} else if !w.listen(ctx, proxy, socket, nil) {
				return
			}
		}
		w.ready = len(wanted) > 0 && complete
	}
	if complete && ctx.Err() == nil {
		legacy := proxy.LegacyWakeSocket()
		if !w.swept && len(routes) == 0 {
			before, _, err := w.previousNginx(ctx)
			if err != nil {
				w.sleeper.log.Warn("the previous wake socket locations could not be read", "error", err)
				return
			}
			for path, id := range before.Paths {
				if path != legacy && proxysvc.ValidateNginxWakeSocket(path) == nil {
					cleanWake(proxysvc.PreviousNginxWakeSocket(path).Path, &id, false)
				}
			}
		}
		w.retireExcept(keep, legacy)
		w.swept = true
	}
}

func (w *wakeSockets) listen(ctx context.Context, proxy SleepProxy, socket proxysvc.WakeSocket, previous *wakeIdentity) bool {
	mode := os.FileMode(0o600)
	if socket.Proxy == "nginx" {
		// Even when the worker group is unknown, check the executable on every connection.
		mode = 0o666
		if socket.WorkerGID != nil {
			mode = 0o660
		}
	}
	// The listener captures the peer policy when it starts. Rebind if
	// nginx now uses a different worker group at the same socket path.
	if current := w.open[socket.Path]; current != nil {
		if current.current(socket.Path, socket.WorkerGID, mode) {
			return socket.Proxy != "nginx" || proxy.WakeSocketReached(ctx, socket)
		}
		current.retire(socket.Path)
		delete(w.open, socket.Path)
	}
	listener, err := listenWakeFor(socket.Path, previous, socket.WorkerGID, mode)
	if err != nil {
		w.sleeper.log.Warn("the wake socket could not be opened", "path", socket.Path, "error", err)
		return false
	}
	if !proxy.WakeSocketReached(ctx, socket) {
		listener.retire(socket.Path)
		w.sleeper.log.Warn("the wake socket is not where the proxy reaches it", "path", socket.Path, "proxy", socket.Proxy)
		return false
	}
	server := &http.Server{
		Handler:           w.sleeper,
		ReadHeaderTimeout: 10 * time.Second,
		ConnContext: func(ctx context.Context, conn net.Conn) context.Context {
			return context.WithValue(ctx, peerKey{}, peerProcess(conn, socket))
		},
	}
	server.SetKeepAlivesEnabled(false)
	go func() { _ = server.Serve(listener) }()
	w.open[socket.Path] = listener
	return true
}

// Persist the configured paths and the routes whose reload has not been
// acknowledged. A restart between the atomic write and the reload otherwise
// sees a new file and leaves an old nginx worker without its listener.
const wakeSetting = "deploy.wake.nginx"

type nginxWakes struct {
	Paths   map[string]wakeIdentity `json:"paths"`
	Pending []string                `json:"pending,omitempty"`
}

func (w *wakeSockets) previousNginx(ctx context.Context) (nginxWakes, string, error) {
	raw, exists, err := w.sleeper.executor.store.st.Setting(ctx, wakeSetting)
	var before nginxWakes
	if err == nil && exists {
		err = json.Unmarshal([]byte(raw), &before)
	}
	return before, raw, err
}

func (w *wakeSockets) ensureNginx(ctx context.Context, proxy SleepProxy, routes []SleepEnvironment, socket proxysvc.WakeSocket, complete bool) bool {
	log := w.sleeper.log
	before, raw, err := w.previousNginx(ctx)
	if err != nil {
		log.Warn("the previous wake socket locations could not be read", "error", err)
		return false
	}
	save := func(state nginxWakes) bool {
		data, _ := json.Marshal(state)
		if string(data) != raw {
			if err := w.sleeper.executor.store.st.SetSetting(ctx, wakeSetting, string(data)); err != nil {
				log.Warn("the wake migration could not be recorded", "error", err)
				return false
			}
			raw = string(data)
		}
		return true
	}
	if before.Paths == nil {
		before.Paths = map[string]wakeIdentity{}
	}
	next := nginxWakes{Paths: map[string]wakeIdentity{}}
	legacy := proxy.LegacyWakeSocket()
	var moves []SleepEnvironment
	for _, route := range routes {
		name := deploymentRouteName(route.EnvironmentID)
		path, err := proxy.NginxRouteWake(name)
		if err != nil {
			log.Warn("the route's wake could not be read", "route", name, "error", err)
			// On the first upgrade the old worker may still need the
			// dedicated legacy path. Never infer a path from ambiguous text.
			if len(before.Paths) == 0 && legacy != "" {
				next.Paths[legacy] = wakeIdentity{}
			}
			complete = false
			continue
		}
		if path == "" || path == socket.Path && !slices.Contains(before.Pending, name) {
			continue
		}
		next.Pending = append(next.Pending, name)
		moves = append(moves, route)
		// A site is editable. Never open or remove a path merely because
		// someone wrote it into a proxy_pass directive.
		if id, known := before.Paths[path]; path == legacy || known {
			next.Paths[path] = id
		}
	}
	if len(before.Pending) > 0 || !complete {
		for path, id := range before.Paths {
			next.Paths[path] = id
		}
	}
	for path, id := range next.Paths {
		if path == socket.Path || proxysvc.ValidateNginxWakeSocket(path) != nil {
			continue
		}
		previous := &id
		prior := proxysvc.PreviousNginxWakeSocket(path)
		if path == legacy {
			previous = nil // Older releases recorded no inode.
			prior = proxysvc.WakeSocket{Path: path, Proxy: "nginx"}
		}
		prior.WorkerGID = socket.WorkerGID
		if w.listen(ctx, proxy, prior, previous) {
			next.Paths[path] = wakeID(w.open[prior.Path].inode)
			before.Paths[path] = next.Paths[path]
		}
	}
	// Record any replacement inodes even on a failed pass, so a crash
	// during a mount or configuration problem cannot strand the old route.
	if err := proxysvc.ValidateNginxWakeSocket(socket.Path); err != nil {
		log.Warn("the configured wake socket cannot be used", "error", err)
		save(before)
		return false
	}
	id, recorded := before.Paths[socket.Path]
	previous := &id
	if socket.Path == legacy && !recorded {
		// The operator can keep the old directory as the new override.
		previous = nil
	}
	if !w.listen(ctx, proxy, socket, previous) {
		save(before)
		return false
	}
	next.Paths[socket.Path] = wakeID(w.open[socket.Path].inode)
	if !complete {
		before.Paths[socket.Path] = next.Paths[socket.Path]
		save(before)
		return false
	}
	if !save(next) {
		return false
	}
	var failed []string
	for _, route := range moves {
		name := deploymentRouteName(route.EnvironmentID)
		err := proxy.MigrateNginxWake(ctx, name)
		w.sleeper.audited(ctx, "deploy.environment.migrate-wake", route, "system",
			map[string]any{"route": name, "socket": socket.Path}, err == nil)
		if err != nil {
			log.Warn("the route's wake could not be moved", "route", name, "error", err)
			failed = append(failed, name)
		}
	}
	next.Pending = failed
	if len(failed) == 0 {
		next.Paths = map[string]wakeIdentity{socket.Path: next.Paths[socket.Path]}
	}
	return save(next) && len(failed) == 0
}

func (w *wakeSockets) retireExcept(keep map[string]bool, legacy string) {
	wasListening := w.open[legacy] != nil
	for path, current := range w.open {
		if !keep[path] {
			current.retire(path)
			delete(w.open, path)
		}
	}
	if legacy != "" && !keep[legacy] {
		if wasListening {
			// The listener has already removed its entry. A replacement
			// must be left alone, even if it too has since stopped.
			cleanWake(legacy, &wakeIdentity{}, true)
		} else if !w.swept {
			cleanWake(legacy, nil, true)
		}
	}
}

func (w *wakeSockets) close() {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.ready = false
	legacy := ""
	if proxy := w.sleeper.proxy(); proxy != nil {
		legacy = proxy.LegacyWakeSocket()
	}
	w.retireExcept(nil, legacy)
}

// Listen makes the same demand check as the background pass without making
// any idle decisions.
func (s *Sleeper) Listen(ctx context.Context) { s.listen(ctx) }

// Close stops listening.
func (s *Sleeper) Close() { s.sockets.close() }
