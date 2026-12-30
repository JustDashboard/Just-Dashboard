package vms

import (
	"context"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

const (
	maxNativeID = 768
	readBudget  = 12 * time.Second
	cacheTime   = 3 * time.Second
)

// Service starts no daemons and keeps no second registry of guests. A
// provider without its CLI, or with a stopped daemon, affects only its row.
type Service struct {
	host      runner
	providers []*provider
	consoles  chan struct{}
	lifetime  context.Context
	stop      context.CancelFunc
}

type mediaInstaller interface {
	installMedia(context.Context, runner) ([]InstallMedium, string)
	install(context.Context, runner, CreateRequest) error
}

type provider struct {
	driver
	providerState
}

type providerState struct {
	read    chan struct{}
	writing atomic.Bool
	// The list cache coalesces polls from several pages. It is never used
	// for a command, a console connection, or the detail view.
	cache      listing
	generation atomic.Uint64
}

func newProviderState() providerState {
	return providerState{read: make(chan struct{}, 1)}
}

type listing struct {
	owner      int64
	provider   Provider
	machines   []Machine
	until      time.Time
	generation uint64
}

func newService(host runner, drivers ...driver) *Service {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Service{host: host, lifetime: ctx, stop: cancel, consoles: make(chan struct{}, 12)}
	for _, d := range drivers {
		s.providers = append(s.providers, &provider{driver: d, providerState: newProviderState()})
	}
	return s
}

// Close ends interactive sessions too, which have already left HTTP's
// shutdown path after a successful WebSocket upgrade.
func (s *Service) Close() { s.stop() }

func (s *Service) provider(name string) (*provider, error) {
	for _, p := range s.providers {
		if p.info().ID == name {
			return p, nil
		}
	}
	return nil, errMissing
}

// A dedicated page may inspect one manager without waking unrelated
// services. Process observations also need the UUIDs of managed QEMU guests.
func (s *Service) Inventory(ctx context.Context, scope string) Inventory {
	var providers []*provider
	for _, p := range s.providers {
		name := p.info().ID
		if scope == "" || scope == name || scope == "standalone" && (name == "libvirt" || name == "incus" || name == "lxd") {
			providers = append(providers, p)
		}
	}
	lists := make([]listing, len(providers))
	var wg sync.WaitGroup
	for i, p := range providers {
		wg.Go(func() {
			lists[i] = listing{provider: p.info()}
			lists[i].provider.Status = "unavailable"
			lists[i].provider.Message = errUnavailable.Error()
			defer safego.Recover(nil, "virtual machine inventory")
			lists[i] = p.discover(ctx, s.host)
		})
	}
	wg.Wait()
	inv := Inventory{Providers: make([]Provider, 0, len(lists)), Machines: []Machine{}}
	for _, list := range lists {
		if scope == "" || scope == list.provider.ID {
			inv.Providers = append(inv.Providers, list.provider)
		}
		inv.Machines = append(inv.Machines, list.machines...)
	}
	// In a container without delegated cgroups, even a managed QEMU
	// process can look standalone. Suppress only an exact live UUID match.
	managed := make(map[string]bool)
	for _, m := range inv.Machines {
		if m.State != "running" && m.State != "paused" {
			continue
		}
		switch m.Provider {
		case "libvirt":
			managed[strings.ToLower(m.ID)] = true
		case "incus", "lxd":
			if vmUUID.MatchString(m.identity) {
				managed[strings.ToLower(m.identity)] = true
			}
		}
	}
	inv.Machines = slices.DeleteFunc(inv.Machines, func(m Machine) bool {
		return (scope != "" && m.Provider != scope) || (m.Provider == "standalone" && managed[m.observedUUID])
	})
	return inv
}

func (p *provider) discover(ctx context.Context, host runner) listing {
	ctx, cancel := context.WithTimeout(ctx, readBudget)
	defer cancel()
	result := listing{provider: p.info()}
	select {
	case p.read <- struct{}{}:
		defer func() { <-p.read }()
	case <-ctx.Done():
		result.provider.Status, result.provider.Message = "unavailable", errTimeout.Error()
		return result
	}
	generation := p.generation.Load()
	if time.Now().Before(p.cache.until) && p.cache.generation == generation {
		return p.cache
	}
	switch {
	case result.provider.Tool != "" && !host.available(ctx, result.provider.Tool):
		result.provider.Status = "missing"
		result.provider.Message = result.provider.Tool + " was not found on this server."
	default:
		machines, err := p.enumerate(ctx, host, &result.provider)
		if err != nil {
			result.provider.Status = "unavailable"
			message := publicError(err)
			if message == errCommand {
				message = errUnavailable
			}
			result.provider.Message = message.Error()
		} else {
			result.provider.Status = "ready"
			if installer, ok := p.driver.(mediaInstaller); ok {
				result.provider.InstallMedia, result.provider.MediaMessage = installer.installMedia(ctx, host)
			}
			for _, m := range machines {
				result.machines = append(result.machines, presented(result.provider.ID, m))
			}
		}
	}
	if ctx.Err() == nil {
		result.until = time.Now().Add(cacheTime)
		result.generation = generation
		p.cache = result
	}
	return result
}

func (p *provider) enumerate(ctx context.Context, host runner, info *Provider) ([]Machine, error) {
	// Let a driver refine the advertised capabilities using the same
	// server response that identified the local member for this list.
	var machines []Machine
	var err error
	if d, ok := p.driver.(interface {
		listWithInfo(context.Context, runner, *Provider) ([]Machine, error)
	}); ok && info != nil {
		machines, err = d.listWithInfo(ctx, host, info)
	} else {
		machines, err = p.list(ctx, host)
	}
	if err != nil {
		return nil, publicError(err)
	}
	return checkedMachines(machines)
}

func checkedMachines(machines []Machine) ([]Machine, error) {
	seen := make(map[string]bool, len(machines))
	for _, m := range machines {
		// Ambiguous identifiers are unsafe even when the provider would
		// silently pick one. Never present such a list as empty or usable.
		if m.ID == "" || len(m.ID) > maxNativeID || strings.ContainsAny(m.ID, "\x00\r\n") || seen[m.ID] {
			return nil, fail("The provider returned missing or ambiguous machine identifiers.")
		}
		seen[m.ID] = true
	}
	return machines, nil
}

func presented(provider string, m Machine) Machine {
	// A snapshot or a resource change invalidates a review, but need not
	// interrupt a live terminal. Keep reusable IDs bound to their guest.
	// A cloud ID already names its owner's exact connection revision.
	if m.TargetToken != "" && m.State == "running" && (m.Console != "" || len(m.SSH)+len(m.KeySSH) > 0) {
		m.ConsoleIdentity = targetToken(provider, "console", Machine{ID: m.ID, identity: m.identity, Name: m.Name, Project: m.Project})
	}
	native := m.ID
	m.Provider, m.ID = provider, routeID(native)
	if m.ID != native && !m.Cloud && m.ExternalID == "" {
		// Copying an ID from the detail view should yield the manager's
		// identifier, not our URL-safe encoding of a project/name pair.
		m.ExternalID = native
	}
	if m.Actions == nil {
		m.Actions = []string{}
	}
	return m
}

func needsIdentity(name string) bool {
	switch name {
	case "proxmox", "multipass", "incus", "lxd", "vmware":
		return true
	}
	return false
}

func (p *provider) readFresh(ctx context.Context, host runner, id string) (Machine, error) {
	ctx, cancel := context.WithTimeout(ctx, readBudget)
	defer cancel()
	select {
	case p.read <- struct{}{}:
		defer func() { <-p.read }()
	case <-ctx.Done():
		return Machine{}, errTimeout
	}
	if tool := p.info().Tool; tool != "" && !host.available(ctx, tool) {
		return Machine{}, errUnavailable
	}
	machines, err := p.enumerate(ctx, host, nil)
	if err != nil {
		return Machine{}, err
	}
	for _, m := range machines {
		if routeID(m.ID) != id {
			continue
		}
		detail, err := p.detail(ctx, host, m)
		if err != nil {
			return Machine{}, publicError(err)
		}
		if m.ID != detail.ID {
			return Machine{}, errConflict
		}
		if needsIdentity(p.info().ID) && detail.identity == "" {
			detail.Actions, detail.Console, detail.SSH, detail.KeySSH = nil, "", nil, nil
			if detail.Note == "" {
				detail.Note = "The provider could not verify a stable identity. This machine is read-only."
			}
			return detail, nil
		}
		detail.TargetToken = targetToken(p.info().ID, "", detail)
		return detail, nil
	}
	return Machine{}, errMissing
}

func (s *Service) Detail(ctx context.Context, name, id string) (Machine, error) {
	p, err := s.provider(name)
	if err != nil {
		return Machine{}, err
	}
	m, err := p.readFresh(ctx, s.host, id)
	if err != nil {
		return Machine{}, err
	}
	if m.TargetToken != "" && !p.info().Observations && m.State == "running" {
		m.KeySSH = sshAddresses(m)
		if len(m.KeySSH) > 0 && s.host.available(ctx, "ssh") {
			m.SSH = m.KeySSH
		}
	}
	return presented(name, m), nil
}

// Validation happens both before accepting a job and in its runner. The
// provider owns image syntax and must explicitly opt into image creation.
func (s *Service) ValidateCreate(ctx context.Context, name string, req CreateRequest) error {
	p, err := s.provider(name)
	if err != nil {
		return err
	}
	if err := validateCreate(p.info(), req); err != nil {
		return err
	}
	if p.info().Create == "image" {
		images, ok := p.driver.(interface{ validImage(string) bool })
		if !ok || !images.validImage(req.Source) {
			return errInvalid
		}
	}
	if fromMedia(name, req) {
		installer, ok := p.driver.(mediaInstaller)
		if !ok {
			return errUnsupported
		}
		ctx, cancel := context.WithTimeout(ctx, readBudget)
		defer cancel()
		media, _ := installer.installMedia(ctx, s.host)
		if !slices.ContainsFunc(media, func(item InstallMedium) bool { return item.ID == req.Source }) {
			return fail("The installer or its storage or network changed. Refresh and choose the installer again.")
		}
	}
	if !s.host.available(ctx, p.info().Tool) {
		return errUnavailable
	}
	if d, ok := p.driver.(incusDriver); ok {
		ctx, cancel := context.WithTimeout(ctx, readBudget)
		defer cancel()
		_, err := d.launchTarget(ctx, s.host)
		return publicError(err)
	}
	return nil
}

// Serialize changes to a provider. This also protects a source from a
// concurrent dashboard start or removal while it is being cloned.
func (p *providerState) write(fn func() error) error {
	if !p.writing.CompareAndSwap(false, true) {
		return errBusy
	}
	defer p.writing.Store(false)
	defer p.generation.Add(1)
	return publicError(fn())
}

func (s *Service) Create(ctx context.Context, name string, req CreateRequest) error {
	if err := s.ValidateCreate(ctx, name, req); err != nil {
		return err
	}
	p, _ := s.provider(name)
	return p.write(func() error {
		if fromMedia(name, req) {
			return p.driver.(mediaInstaller).install(ctx, s.host, req)
		}
		if p.info().Create == "clone" {
			source, err := p.readFresh(ctx, s.host, req.Source)
			if err != nil {
				return err
			}
			if source.TargetToken != req.SourceToken || !slices.Contains(source.Actions, "clone") || (source.State != "stopped" && source.State != "template") {
				return errConflict
			}
			req.Source, req.sourceIdentity = source.ID, source.identity
			req.sourceDependencyRevision = source.dependencyRevision
		}
		return p.create(ctx, s.host, req)
	})
}

func (s *Service) Change(ctx context.Context, name, id string, change Change) error {
	p, err := s.provider(name)
	if err != nil {
		return err
	}
	return p.write(func() error {
		m, err := p.readFresh(ctx, s.host, id)
		if err != nil {
			return err
		}
		if m.TargetToken == "" || change.TargetToken != m.TargetToken {
			return errConflict
		}
		if err := validateChange(m, change); err != nil {
			return err
		}
		return p.change(ctx, s.host, m, change)
	})
}
