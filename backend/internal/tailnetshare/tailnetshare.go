// Package tailnetshare puts a container's loopback publication on the
// tailnet, from the Docker pages.
//
// A container published on 127.0.0.1 is reachable by this server alone,
// which is the right default and the one the dashboard's own starting points
// use. Its address is no use to a browser on another machine, though, and
// an operator reaching the dashboard over Tailscale had a link to
// http://127.0.0.1:<port> that opened their own laptop. A share is the
// arrangement a pull request preview already has
// (docs/internal/deployments/tailnet-apps.md): tailscaled serves one port of
// the node's MagicDNS name, from the dashboard's share range, and forwards it
// to a front on 127.0.0.1 on the same number, which forwards to the
// container and takes the dashboard's session cookie out of every request.
// The container stays on loopback, and nothing of the dashboard's binds a
// routable address.
//
// A share follows its container rather than its port. Docker hands out a
// published port afresh when a container is created again, and a deployment's
// release is a new container on a new port, so a share pinned to a port
// would go dark at the next release, or worse, forward to whichever
// container took the port next. A share names its container by what
// survives a release (followKey) and the port inside it; when that container
// comes back on another loopback port the front is pointed there, and when
// none publishes it the tailnet mapping is withdrawn until one does.
package tailnetshare

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	"github.com/Wayy01/Just-Dashboard/backend/internal/selfcfg"
)

// PortMin and PortMax are the share range: tailnet ports of the node's name,
// and the loopback ports the fronts answer on.
const (
	PortMin = selfcfg.TailnetSharePortMin
	PortMax = selfcfg.TailnetSharePortMax
)

var (
	ErrNotFound = errors.New("no such shared port")
	// ErrNotLoopback is a container or port that cannot be shared: not a
	// running container, or not one of its ports published on 127.0.0.1.
	ErrNotLoopback = errors.New("that port is not published on 127.0.0.1 by a running container")
	ErrExhausted   = errors.New("every port of the tailnet share range is in use")
)

// UnavailableError says Tailscale cannot serve anything on this host, in the
// sentence selfcfg wrote for the person reading it.
type UnavailableError struct{ Detail string }

func (e UnavailableError) Error() string {
	if e.Detail == "" {
		return "Tailscale is not running on this host"
	}
	return e.Detail
}

// RefusedError is a container the caller's Refuse said may not be shared.
type RefusedError struct{ Reason string }

func (e RefusedError) Error() string { return e.Reason }

// Share is one shared port as the pages read it.
type Share struct {
	ID int64 `json:"id"`
	// Port is the tailnet port, and URL the address on it.
	Port int    `json:"port"`
	URL  string `json:"url"`
	// UpstreamPort is the container's loopback publication the front
	// forwards to now, and ContainerID and ContainerName the container that
	// holds it, as last followed.
	UpstreamPort  int    `json:"upstreamPort"`
	ContainerID   string `json:"containerId"`
	ContainerName string `json:"containerName"`
	ContainerPort int    `json:"containerPort"`
	// Published is whether tailscale serves the port now. Error is why it
	// does not: the container is not running, or a step failed.
	Published bool      `json:"published"`
	Error     string    `json:"error,omitempty"`
	CreatedBy string    `json:"createdBy"`
	CreatedAt time.Time `json:"createdAt,omitzero"`

	followKey string
}

// Status is whether this host can share anything, for the pages to offer it.
type Status struct {
	Available bool   `json:"available"`
	Detail    string `json:"detail,omitempty"`
	Hostname  string `json:"hostname,omitempty"`
	HTTPS     bool   `json:"https"`
}

// Tailnet is `tailscale serve` as a share needs it. api adapts selfcfg's
// TailnetServe; tests use a fake.
type Tailnet interface {
	Status(ctx context.Context) Status
	// Publish maps the tailnet port to http://127.0.0.1:upstream and returns
	// the URL; previous is the loopback port this dashboard last published
	// there (0 = none), the one mapping it may replace.
	Publish(ctx context.Context, port, upstream, previous int) (string, error)
	Withdraw(ctx context.Context, port int) error
	// Served is every served port, its value the loopback port a plain
	// unfunnelled proxy points at and 0 for anything else.
	Served(ctx context.Context) (map[int]int, error)
}

// Front writes and removes the loopback front of a share, proxysvc's.
type Front interface {
	ApplyTailnetGate(ctx context.Context, route proxysvc.TailnetGateRoute) (proxysvc.DeploymentRouteResult, error)
	RemoveTailnetGate(ctx context.Context, name string) error
}

// Containers lists the running containers, dockerx's.
type Containers interface {
	ListContainers(ctx context.Context, all bool) ([]dockerx.Container, error)
}

type Options struct {
	DB         *sql.DB
	Tailnet    Tailnet
	Front      Front
	Containers Containers
	// Refuse says why a container may not be shared at all — the
	// dashboard's own stack — or nil. It is asked when a share is made and
	// again for every container a share would follow.
	Refuse func(dockerx.Container) error
	Log    *slog.Logger
	Now    func() time.Time
	// LoopbackFree says whether 127.0.0.1:<port> is free for a front;
	// a test replaces it.
	LoopbackFree func(port int) bool
}

type Service struct {
	opts Options
	// mu serializes every change: a share made from a page, one removed, and
	// the follower's passes all read the table and tailscale's serve config
	// and act on both.
	mu sync.Mutex
}

func New(opts Options) *Service {
	if opts.Now == nil {
		opts.Now = time.Now
	}
	if opts.Log == nil {
		opts.Log = slog.Default()
	}
	if opts.LoopbackFree == nil {
		opts.LoopbackFree = loopbackFree
	}
	if opts.Refuse == nil {
		opts.Refuse = func(dockerx.Container) error { return nil }
	}
	return &Service{opts: opts}
}

func loopbackFree(port int) bool {
	listener, err := net.Listen("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		return false
	}
	_ = listener.Close()
	return true
}

// FollowKey names a container by what survives its being created again: a
// deployment's environment, whose every release is a new container; a
// Compose service, which `up` recreates under the same name or another; and
// otherwise its name.
func FollowKey(c dockerx.Container) string {
	if c.Labels["io.just-dashboard.managed"] == "true" {
		if environment := c.Labels["io.just-dashboard.environment-id"]; environment != "" {
			return "deploy:" + environment
		}
	}
	if c.ComposeStack != "" && c.ComposeSvc != "" {
		return "compose:" + c.ComposeStack + "/" + c.ComposeSvc
	}
	return "name:" + c.Name
}

// loopbackPublication is the host port c publishes containerPort on at
// 127.0.0.1 over TCP, or 0. The front forwards to 127.0.0.1 alone, so a
// publication on ::1 is not one a share can reach.
func loopbackPublication(c dockerx.Container, containerPort int) int {
	for _, port := range c.Exposure {
		if port.Scope == dockerx.ScopeLoopback && !port.IPv6 && port.HostIP == "127.0.0.1" &&
			port.Protocol == "tcp" && port.ContainerPort == containerPort && port.HostPort > 0 {
			return port.HostPort
		}
	}
	return 0
}

// containerPortFor is the port inside c that it publishes on 127.0.0.1:hostPort.
func containerPortFor(c dockerx.Container, hostPort int) int {
	for _, port := range c.Exposure {
		if port.Scope == dockerx.ScopeLoopback && !port.IPv6 && port.HostIP == "127.0.0.1" &&
			port.Protocol == "tcp" && port.HostPort == hostPort {
			return port.ContainerPort
		}
	}
	return 0
}

// Status is the host's Tailscale, for the pages.
func (s *Service) Status(ctx context.Context) Status {
	return s.opts.Tailnet.Status(ctx)
}

const shareColumns = `id, port, upstream_port, follow_key, container_port, container_id, container_name, url, published, last_error, created_by, created_at`

func scanShare(row interface{ Scan(...any) error }) (Share, error) {
	var share Share
	var published int
	var created int64
	err := row.Scan(&share.ID, &share.Port, &share.UpstreamPort, &share.followKey, &share.ContainerPort,
		&share.ContainerID, &share.ContainerName, &share.URL, &published, &share.Error, &share.CreatedBy, &created)
	share.Published = published != 0
	share.CreatedAt = time.Unix(created, 0).UTC()
	return share, err
}

// List is every share, by tailnet port.
func (s *Service) List(ctx context.Context) ([]Share, error) {
	rows, err := s.opts.DB.QueryContext(ctx, `SELECT `+shareColumns+` FROM tailnet_shares ORDER BY port`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	shares := []Share{}
	for rows.Next() {
		share, err := scanShare(rows)
		if err != nil {
			return nil, err
		}
		shares = append(shares, share)
	}
	return shares, rows.Err()
}

func (s *Service) get(ctx context.Context, id int64) (Share, error) {
	share, err := scanShare(s.opts.DB.QueryRowContext(ctx, `SELECT `+shareColumns+` FROM tailnet_shares WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Share{}, ErrNotFound
	}
	return share, err
}

func (s *Service) byFollow(ctx context.Context, key string, containerPort int) (Share, bool, error) {
	share, err := scanShare(s.opts.DB.QueryRowContext(ctx,
		`SELECT `+shareColumns+` FROM tailnet_shares WHERE follow_key = ? AND container_port = ?`, key, containerPort))
	if errors.Is(err, sql.ErrNoRows) {
		return Share{}, false, nil
	}
	return share, err == nil, err
}

func (s *Service) record(ctx context.Context, share Share) error {
	published := 0
	if share.Published {
		published = 1
	}
	_, err := s.opts.DB.ExecContext(ctx, `
		UPDATE tailnet_shares SET upstream_port = ?, container_id = ?, container_name = ?, url = ?, published = ?, last_error = ?, updated_at = ?
		 WHERE id = ?`, share.UpstreamPort, share.ContainerID, share.ContainerName, share.URL, published, share.Error,
		s.opts.Now().UTC().Unix(), share.ID)
	return err
}

func (s *Service) delete(ctx context.Context, id int64) error {
	_, err := s.opts.DB.ExecContext(ctx, `DELETE FROM tailnet_shares WHERE id = ?`, id)
	return err
}

func front(share Share) proxysvc.TailnetGateRoute {
	return proxysvc.TailnetGateRoute{
		Name:     proxysvc.TailnetShareRouteName(share.ID),
		Listen:   share.Port,
		Upstream: "http://127.0.0.1:" + strconv.Itoa(share.UpstreamPort),
	}
}

// Share puts the container's publication on 127.0.0.1:hostPort on the
// tailnet, or returns the share it already has there. actor is who asked.
func (s *Service) Share(ctx context.Context, containerID string, hostPort int, actor string) (Share, error) {
	if containerID == "" || hostPort < 1 || hostPort > 65535 {
		return Share{}, ErrNotLoopback
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if status := s.opts.Tailnet.Status(ctx); !status.Available {
		return Share{}, UnavailableError{Detail: status.Detail}
	}
	containers, err := s.opts.Containers.ListContainers(ctx, false)
	if err != nil {
		return Share{}, err
	}
	var target *dockerx.Container
	for i := range containers {
		if containers[i].ID == containerID {
			target = &containers[i]
			break
		}
	}
	if target == nil {
		return Share{}, ErrNotLoopback
	}
	containerPort := containerPortFor(*target, hostPort)
	if containerPort == 0 {
		return Share{}, ErrNotLoopback
	}
	if err := s.opts.Refuse(*target); err != nil {
		return Share{}, RefusedError{Reason: err.Error()}
	}
	served, err := s.opts.Tailnet.Served(ctx)
	if err != nil {
		return Share{}, err
	}
	key := FollowKey(*target)
	existing, found, err := s.byFollow(ctx, key, containerPort)
	if err != nil {
		return Share{}, err
	}
	if found {
		// Asked again: point it at this publication and put it back on the
		// tailnet if it was off, as a pass of the follower would.
		existing = s.follow(ctx, existing, *target, served)
		if existing.Error != "" {
			return existing, errors.New(existing.Error)
		}
		return existing, nil
	}

	port, err := s.allocate(ctx, served)
	if err != nil {
		return Share{}, err
	}
	now := s.opts.Now().UTC().Unix()
	result, err := s.opts.DB.ExecContext(ctx, `
		INSERT INTO tailnet_shares(port, upstream_port, follow_key, container_port, container_id, container_name, created_by, created_at, updated_at)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`, port, hostPort, key, containerPort, target.ID, target.Name, actor, now, now)
	if err != nil {
		return Share{}, err
	}
	id, err := result.LastInsertId()
	if err != nil {
		return Share{}, err
	}
	share := Share{ID: id, Port: port, UpstreamPort: hostPort, followKey: key, ContainerPort: containerPort,
		ContainerID: target.ID, ContainerName: target.Name, CreatedBy: actor, CreatedAt: time.Unix(now, 0).UTC()}

	// Whatever fails from here takes back what was done before it, so a
	// share that could not be made leaves no row, no front and no mapping.
	undo := func(cause error, withdraw bool) (Share, error) {
		cleanup := context.WithoutCancel(ctx)
		var errs []error
		if withdraw {
			errs = append(errs, s.opts.Tailnet.Withdraw(cleanup, port))
		}
		errs = append(errs, s.opts.Front.RemoveTailnetGate(cleanup, proxysvc.TailnetShareRouteName(id)), s.delete(cleanup, id))
		if left := errors.Join(errs...); left != nil {
			s.opts.Log.Warn("a tailnet share that failed could not be fully taken back", "port", port, "error", left)
		}
		return Share{}, cause
	}
	if _, err := s.opts.Front.ApplyTailnetGate(ctx, front(share)); err != nil {
		return undo(fmt.Errorf("the front on 127.0.0.1:%d could not be written: %w", port, err), false)
	}
	url, err := s.opts.Tailnet.Publish(ctx, port, port, 0)
	if err != nil {
		return undo(err, false)
	}
	share.URL, share.Published = url, true
	if err := s.record(context.WithoutCancel(ctx), share); err != nil {
		return undo(err, true)
	}
	return share, nil
}

// allocate is the lowest port of the range no share holds, tailscale serves
// nothing on, and nothing on this host answers at 127.0.0.1, where the front
// will. Called under s.mu; UNIQUE(port) is the authority all the same.
func (s *Service) allocate(ctx context.Context, served map[int]int) (int, error) {
	rows, err := s.opts.DB.QueryContext(ctx, `SELECT port FROM tailnet_shares`)
	if err != nil {
		return 0, err
	}
	held := map[int]bool{}
	for rows.Next() {
		var port int
		if err := rows.Scan(&port); err != nil {
			rows.Close()
			return 0, err
		}
		held[port] = true
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return 0, err
	}
	for port := PortMin; port <= PortMax; port++ {
		if _, taken := served[port]; !taken && !held[port] && s.opts.LoopbackFree(port) {
			return port, nil
		}
	}
	return 0, ErrExhausted
}

// follow brings one share in line with the container it follows now: the
// front pointed at the container's current publication, and the tailnet
// port mapped to the front. It records the outcome and returns the share as
// recorded; a failure is in its Error. Called under s.mu.
func (s *Service) follow(ctx context.Context, share Share, c dockerx.Container, served map[int]int) Share {
	upstream := loopbackPublication(c, share.ContainerPort)
	share.ContainerID, share.ContainerName, share.Error = c.ID, c.Name, ""
	mapped := served[share.Port] == share.Port
	if upstream != share.UpstreamPort || !mapped {
		// A new publication needs the front pointed at it; a mapping that
		// is not there is put back over a front written again, since what
		// took the mapping away may have taken the front with it.
		share.UpstreamPort = upstream
		if _, err := s.opts.Front.ApplyTailnetGate(ctx, front(share)); err != nil {
			share.Error = fmt.Sprintf("The front on 127.0.0.1:%d could not be written: %v", share.Port, err)
			if mapped {
				if withdrawErr := s.opts.Tailnet.Withdraw(ctx, share.Port); withdrawErr == nil {
					mapped = false
				}
			}
			share.Published = mapped
			s.recordOrLog(ctx, share)
			return share
		}
	}
	if !mapped {
		if _, foreign := served[share.Port]; foreign {
			share.Published = false
			share.Error = fmt.Sprintf("Tailscale serves something else on port %d now, so the share was left off the tailnet.", share.Port)
			s.recordOrLog(ctx, share)
			return share
		}
		url, err := s.opts.Tailnet.Publish(ctx, share.Port, share.Port, 0)
		if err != nil {
			share.Published = false
			share.Error = "Tailscale could not serve the port: " + err.Error()
			s.recordOrLog(ctx, share)
			return share
		}
		share.URL = url
	}
	share.Published = true
	s.recordOrLog(ctx, share)
	return share
}

// park takes a share whose container is gone off the tailnet, so the port it
// pointed at cannot be handed to some other container's visitors, and keeps
// the row for the container to come back to.
func (s *Service) park(ctx context.Context, share Share, served map[int]int, why string) Share {
	if served[share.Port] == share.Port {
		if err := s.opts.Tailnet.Withdraw(ctx, share.Port); err != nil {
			share.Error = "The container is gone, but its tailnet port could not be withdrawn: " + err.Error()
			s.recordOrLog(ctx, share)
			return share
		}
	}
	share.Published, share.Error = false, why
	s.recordOrLog(ctx, share)
	return share
}

func (s *Service) recordOrLog(ctx context.Context, share Share) {
	if err := s.record(context.WithoutCancel(ctx), share); err != nil {
		s.opts.Log.Warn("a tailnet share could not be recorded", "port", share.Port, "error", err)
	}
}

// Unshare takes a share off the tailnet and removes its front and its row.
// A mapping on its port that is not the share's own is left alone.
func (s *Service) Unshare(ctx context.Context, id int64) (Share, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	share, err := s.get(ctx, id)
	if err != nil {
		return Share{}, err
	}
	return share, s.unshare(ctx, share)
}

func (s *Service) unshare(ctx context.Context, share Share) error {
	served, err := s.opts.Tailnet.Served(ctx)
	if err != nil {
		return err
	}
	if served[share.Port] == share.Port {
		if err := s.opts.Tailnet.Withdraw(ctx, share.Port); err != nil {
			return err
		}
	}
	if err := s.opts.Front.RemoveTailnetGate(ctx, proxysvc.TailnetShareRouteName(share.ID)); err != nil {
		return err
	}
	return s.delete(ctx, share.ID)
}

// UnshareAll takes every share away, which an uninstall owes the serve
// config. It reports how many there were.
func (s *Service) UnshareAll(ctx context.Context) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	shares, err := s.List(ctx)
	if err != nil {
		return 0, err
	}
	removed := 0
	var errs []error
	for _, share := range shares {
		if err := s.unshare(ctx, share); err != nil {
			errs = append(errs, fmt.Errorf("tailnet port %d: %w", share.Port, err))
			continue
		}
		removed++
	}
	return removed, errors.Join(errs...)
}

// Reconcile follows every share to its container: pointed at the
// container's publication when it is running, off the tailnet when it is
// not. A Docker or a serve config that cannot be read changes nothing.
func (s *Service) Reconcile(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.reconcile(ctx)
}

func (s *Service) reconcile(ctx context.Context) error {
	shares, err := s.List(ctx)
	if err != nil || len(shares) == 0 {
		return err
	}
	containers, err := s.opts.Containers.ListContainers(ctx, false)
	if err != nil {
		return err
	}
	served, err := s.opts.Tailnet.Served(ctx)
	if err != nil {
		return err
	}
	for _, share := range shares {
		c, ok, refused := s.pick(share, containers)
		if !ok {
			why := fmt.Sprintf("No running container publishes port %d on 127.0.0.1 now; the share comes back when one does.", share.ContainerPort)
			if refused != nil {
				why = "The container is not shared any more: " + refused.Error() + "."
			}
			if share.Published || served[share.Port] == share.Port || share.Error != why {
				s.park(ctx, share, served, why)
			}
			continue
		}
		if c.ID == share.ContainerID && loopbackPublication(c, share.ContainerPort) == share.UpstreamPort &&
			share.Published && served[share.Port] == share.Port {
			continue
		}
		s.follow(ctx, share, c, served)
	}
	return nil
}

// pick is the container a share follows now: one with its key that
// publishes its port on loopback. While a release runs beside its
// predecessor there are two, and the one already followed is kept until it
// goes; otherwise the newest. When there is none, refused is why a
// container that would have been followed may not be shared, if one was.
func (s *Service) pick(share Share, containers []dockerx.Container) (picked dockerx.Container, ok bool, refused error) {
	var candidates []dockerx.Container
	for _, c := range containers {
		if FollowKey(c) != share.followKey || loopbackPublication(c, share.ContainerPort) == 0 {
			continue
		}
		if err := s.opts.Refuse(c); err != nil {
			refused = err
			continue
		}
		if c.ID == share.ContainerID && loopbackPublication(c, share.ContainerPort) == share.UpstreamPort {
			return c, true, nil
		}
		candidates = append(candidates, c)
	}
	if len(candidates) == 0 {
		return dockerx.Container{}, false, refused
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].CreatedAt.After(candidates[j].CreatedAt) })
	return candidates[0], true, nil
}

// Sweep reconciles tailscale's serve config with the table after a restart:
// a loopback mapping in the share range that no share vouches for — a crash
// between a publish and its record, a removal that never finished — is
// withdrawn, and then every share is followed. A mapping that is not a
// plain loopback proxy is the operator's and is left alone.
func (s *Service) Sweep(ctx context.Context) ([]int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	served, err := s.opts.Tailnet.Served(ctx)
	if err != nil {
		return nil, err
	}
	shares, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	owned := map[int]bool{}
	for _, share := range shares {
		owned[share.Port] = true
	}
	var withdrawn []int
	var errs []error
	ports := make([]int, 0, len(served))
	for port := range served {
		ports = append(ports, port)
	}
	sort.Ints(ports)
	for _, port := range ports {
		upstream := served[port]
		if port < PortMin || port > PortMax || upstream == 0 || (owned[port] && upstream == port) {
			continue
		}
		if err := s.opts.Tailnet.Withdraw(ctx, port); err != nil {
			errs = append(errs, fmt.Errorf("tailnet port %d: %w", port, err))
			continue
		}
		withdrawn = append(withdrawn, port)
	}
	errs = append(errs, s.reconcile(ctx))
	return withdrawn, errors.Join(errs...)
}

// FollowInterval is how often the follower passes without being woken by
// Docker, which catches whatever an event stream that reconnected missed.
const FollowInterval = time.Minute

// Run follows the shares until ctx ends: a sweep first, then a pass a
// moment after each container start, stop or removal, and one a minute.
func (s *Service) Run(ctx context.Context, events <-chan dockerx.Event) {
	sweepCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	withdrawn, err := s.Sweep(sweepCtx)
	cancel()
	if len(withdrawn) > 0 {
		s.opts.Log.Info("tailnet shares reconciled", "withdrawnPorts", withdrawn)
	}
	if err != nil {
		s.opts.Log.Warn("tailnet shares need attention", "error", err)
	}
	ticker := time.NewTicker(FollowInterval)
	defer ticker.Stop()
	// A release starts one container and stops another within a second or
	// two; one pass after they settle sees both.
	settle := time.NewTimer(time.Hour)
	settle.Stop()
	defer settle.Stop()
	pass := func() {
		passCtx, cancel := context.WithTimeout(ctx, time.Minute)
		defer cancel()
		if err := s.Reconcile(passCtx); err != nil && ctx.Err() == nil {
			s.opts.Log.Debug("tailnet shares could not be followed this pass", "error", err)
		}
	}
	for {
		select {
		case <-ctx.Done():
			return
		case event, ok := <-events:
			if !ok {
				events = nil
				continue
			}
			if event.Type == "container" && movesAPublication(event.Action) {
				settle.Reset(2 * time.Second)
			}
		case <-settle.C:
			pass()
		case <-ticker.C:
			pass()
		}
	}
}

func movesAPublication(action string) bool {
	action, _, _ = strings.Cut(action, ":")
	switch action {
	case "start", "die", "stop", "kill", "destroy", "rename", "pause", "unpause":
		return true
	}
	return false
}
