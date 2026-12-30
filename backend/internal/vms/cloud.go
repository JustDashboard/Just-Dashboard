package vms

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

type connectionStore interface {
	Get(context.Context, int64, string) (CloudCredentials, string, error)
	Save(context.Context, int64, string, CloudCredentials, string) (string, error)
	Delete(context.Context, int64, string, string) error
}

type cloudProvider struct {
	cloudDriver
	providerState
	writers sync.Map // owner ID -> struct{} for the lifetime of a change
}

// An operation on one account must not lock another administrator out
// of their connection. Reads share the bounded per-provider list cache.
func (p *cloudProvider) writeFor(owner int64, fn func() error) error {
	if _, busy := p.writers.LoadOrStore(owner, struct{}{}); busy {
		return errBusy
	}
	defer p.writers.Delete(owner)
	defer p.generation.Add(1)
	return publicError(fn())
}

// Cloud shares only the transport, per-provider work limits and a short
// inventory cache. Neither the current user nor any credentials live here.
type Cloud struct {
	accounts  connectionStore
	local     *Service
	client    *http.Client
	providers []*cloudProvider
}

func newCloud(accounts connectionStore, local *Service, drivers ...cloudDriver) *Cloud {
	c := &Cloud{accounts: accounts, local: local, client: cloudHTTPClient()}
	for _, d := range drivers {
		c.providers = append(c.providers, &cloudProvider{cloudDriver: d, providerState: newProviderState()})
	}
	return c
}

func (c *Cloud) Close() { c.client.CloseIdleConnections() }

func (c *Cloud) provider(name string) (*cloudProvider, error) {
	for _, p := range c.providers {
		if p.info().ID == name {
			return p, nil
		}
	}
	return nil, errMissing
}

func (c *Cloud) Supports(name string) bool {
	_, err := c.provider(name)
	return err == nil
}

// CloudView is scoped by the authenticated request. There is no owner
// parameter on any external route or in any provider connection form.
type CloudView struct {
	*Cloud
	owner int64
}

func (c *Cloud) For(owner int64) CloudView { return CloudView{Cloud: c, owner: owner} }

const cloudReadBudget = 25 * time.Second

func (v CloudView) Inventory(ctx context.Context, scope string) Inventory {
	providers := v.providers
	if scope != "" {
		p, err := v.provider(scope)
		if err != nil {
			return Inventory{}
		}
		providers = []*cloudProvider{p}
	}
	lists := make([]listing, len(providers))
	var wg sync.WaitGroup
	for i, p := range providers {
		wg.Go(func() {
			lists[i].provider = p.info()
			lists[i].provider.Status = "unavailable"
			lists[i].provider.Message = "This cloud connection could not be checked."
			defer safego.Recover(nil, "cloud virtual machine inventory")
			lists[i] = v.discover(ctx, p)
		})
	}
	wg.Wait()
	var out Inventory
	for _, l := range lists {
		out.Providers = append(out.Providers, l.provider)
		out.Machines = append(out.Machines, l.machines...)
	}
	return out
}

func (v CloudView) discover(ctx context.Context, p *cloudProvider) listing {
	ctx, cancel := context.WithTimeout(ctx, cloudReadBudget)
	defer cancel()
	result := listing{provider: p.info(), owner: v.owner}
	unavailable := func(err error) listing {
		result.provider.Status = "unavailable"
		result.provider.Message = publicError(err).Error()
		return result
	}
	select {
	case p.read <- struct{}{}:
		defer func() { <-p.read }()
	case <-ctx.Done():
		return unavailable(errTimeout)
	}
	name := result.provider.ID
	creds, revision, err := v.accounts.Get(ctx, v.owner, name)
	if err != nil {
		// A damaged row may be forgotten with an exact revision. Never try
		// a vendor API or offer to overwrite a key we couldn't authenticate.
		result.provider.Fields = nil
		result.provider.Revision, result.provider.Connected = revision, revision != ""
		return unavailable(err)
	}
	if revision == "" {
		result.provider.Status = "disconnected"
		return result
	}
	result.provider.Revision, result.provider.Connected = revision, true
	gen := p.generation.Load()
	if p.cache.owner == v.owner && p.cache.provider.Revision == revision && p.cache.generation == gen && time.Now().Before(p.cache.until) {
		return p.cache
	}
	c := v.savedClient(name, creds, revision)
	machines, err := cloudList(ctx, p, c)
	if !v.currentRevision(ctx, name, revision) {
		result.provider.Fields = nil
		result.provider.Revision, result.provider.Connected = "", false
		if ctx.Err() != nil {
			return unavailable(ctx.Err())
		}
		return unavailable(fail("The saved connection changed. Refresh the provider list."))
	}
	if err != nil {
		result = unavailable(err)
	} else {
		result.provider.Status = "ready"
		for _, m := range machines {
			result.machines = append(result.machines, cloudMachine(name, revision, m))
		}
	}
	if ctx.Err() == nil {
		result.until = time.Now().Add(10 * time.Second)
		result.generation = gen
		p.cache = result
	}
	return result
}

func cloudList(ctx context.Context, p *cloudProvider, c cloudClient) ([]Machine, error) {
	machines, err := p.list(ctx, c)
	if err != nil {
		return nil, publicError(err)
	}
	return checkedMachines(machines)
}

// URLs also reach server-wide access and audit logs. Keep both the native
// ID and the connection revision out of them. The tag lets a live console
// detect a replacement connection without polling a vendor for its fleet.
// A route ID never authorizes an operation. fresh matches it against a
// newly enumerated machine from this user's own connection.
func cloudID(revision, id string) string {
	if revision == "" || id == "" || len(id) > maxNativeID {
		return ""
	}
	ref := sha256.Sum256([]byte("vm-route\x00" + revision + "\x00" + id))
	return cloudRoute(revision, ref[:])
}

func cloudRoute(revision string, ref []byte) string {
	mac := hmac.New(sha256.New, []byte(revision))
	mac.Write(ref)
	return "vm-" + base64.RawURLEncoding.EncodeToString(mac.Sum(ref))
}

func cloudMachine(name, revision string, m Machine) Machine {
	m.Cloud, m.ExternalID, m.Console = true, m.ID, ""
	m.ID = cloudID(revision, m.ID)
	return presented(name, m)
}

func (v CloudView) current(ctx context.Context, name string) (cloudClient, string, error) {
	creds, rev, err := v.accounts.Get(ctx, v.owner, name)
	if err != nil {
		return cloudClient{}, "", publicError(err)
	}
	if rev == "" {
		return cloudClient{}, "", errMissing
	}
	return v.savedClient(name, creds, rev), rev, nil
}

func (v CloudView) savedClient(name string, creds CloudCredentials, revision string) cloudClient {
	return cloudClient{
		provider: name, credentials: creds, client: v.client,
		current: func(ctx context.Context) bool { return v.currentRevision(ctx, name, revision) },
	}
}

// Current checks a console's original URL against the live credential.
func (v CloudView) Current(ctx context.Context, name, id string) bool {
	raw, ok := strings.CutPrefix(id, "vm-")
	if !ok || !v.Supports(name) || len(raw) != base64.RawURLEncoding.EncodedLen(2*sha256.Size) {
		return false
	}
	buf, err := base64.RawURLEncoding.Strict().DecodeString(raw)
	if err != nil || len(buf) != 2*sha256.Size {
		return false
	}
	_, current, err := v.accounts.Get(ctx, v.owner, name)
	return err == nil && current != "" && cloudRoute(current, buf[:sha256.Size]) == id
}

func (v CloudView) currentRevision(ctx context.Context, name, revision string) bool {
	_, current, err := v.accounts.Get(ctx, v.owner, name)
	return err == nil && revision != "" && current == revision
}

func (v CloudView) fresh(ctx context.Context, p *cloudProvider, id string) (cloudClient, string, Machine, error) {
	ctx, cancel := context.WithTimeout(ctx, cloudReadBudget)
	defer cancel()
	select {
	case p.read <- struct{}{}:
		defer func() { <-p.read }()
	case <-ctx.Done():
		return cloudClient{}, "", Machine{}, errTimeout
	}
	client, revision, err := v.current(ctx, p.info().ID)
	if err != nil {
		return cloudClient{}, "", Machine{}, err
	}
	machines, err := cloudList(ctx, p, client)
	if err != nil {
		return cloudClient{}, "", Machine{}, err
	}
	for _, m := range machines {
		if cloudID(revision, m.ID) != id {
			continue
		}
		detail, err := p.detail(ctx, client, m)
		if err != nil {
			return cloudClient{}, "", Machine{}, publicError(err)
		}
		if detail.ID != m.ID || !v.Current(ctx, p.info().ID, id) {
			return cloudClient{}, "", Machine{}, errConflict
		}
		detail.TargetToken = targetToken(p.info().ID, revision, detail)
		detail.Cloud = true
		return client, revision, detail, nil
	}
	return cloudClient{}, "", Machine{}, errMissing
}

func (v CloudView) Detail(ctx context.Context, name, id string) (Machine, error) {
	p, err := v.provider(name)
	if err != nil {
		return Machine{}, err
	}
	_, revision, m, err := v.fresh(ctx, p, id)
	if err != nil {
		return Machine{}, err
	}
	if m.State == "running" {
		m.KeySSH = sshAddresses(m)
		if len(m.KeySSH) > 0 && v.local.host.available(ctx, "ssh") {
			m.SSH = m.KeySSH
		}
	}
	return cloudMachine(name, revision, m), nil
}

func (v CloudView) Change(ctx context.Context, name, id string, change Change) error {
	p, err := v.provider(name)
	if err != nil {
		return err
	}
	return p.writeFor(v.owner, func() error {
		client, _, m, err := v.fresh(ctx, p, id)
		if err != nil {
			return err
		}
		if m.TargetToken == "" || change.TargetToken != m.TargetToken {
			return errConflict
		}
		if err := validateChange(m, change); err != nil {
			return err
		}
		return p.change(ctx, client, m, change)
	})
}

func (v CloudView) ValidateCreate(ctx context.Context, name string, req CreateRequest) error {
	p, err := v.provider(name)
	if err != nil {
		return err
	}
	if p.info().Create != "cloud" {
		return errUnsupported
	}
	if name == "linode" && !validLinodeName(req.Name) {
		return errInvalid
	}
	if !validName(req.Name) || req.SourceToken != "" || req.Source != "" || req.CPUs != 0 || req.MemoryMiB != 0 || req.DiskGiB != 0 || req.VMID != 0 || req.Revision == "" || len(req.Options) > 32 {
		return errInvalid
	}
	for key, value := range req.Options {
		if !simpleID.MatchString(key) || len(value) > 8192 || strings.ContainsAny(value, "\x00\r\n") {
			return errInvalid
		}
	}
	_, rev, err := v.current(ctx, name)
	if err != nil {
		return err
	}
	if rev != req.Revision {
		return errConflict
	}
	return nil
}

func (v CloudView) Create(ctx context.Context, name string, req CreateRequest) error {
	p, err := v.provider(name)
	if err != nil {
		return err
	}
	return p.writeFor(v.owner, func() error {
		if err := v.ValidateCreate(ctx, name, req); err != nil {
			return err
		}
		client, revision, err := v.current(ctx, name)
		if err != nil {
			return err
		}
		if revision != req.Revision {
			return errConflict
		}
		return p.create(ctx, client, req)
	})
}

type CloudChoices struct {
	Revision string       `json:"revision"`
	Fields   []CloudField `json:"fields"`
}

func (v CloudView) Choices(ctx context.Context, name string) (CloudChoices, error) {
	p, err := v.provider(name)
	if err != nil {
		return CloudChoices{}, err
	}
	if p.info().Create != "cloud" {
		return CloudChoices{}, errUnsupported
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	client, rev, err := v.current(ctx, name)
	if err != nil {
		return CloudChoices{}, err
	}
	fields, err := p.choices(ctx, client)
	if err != nil {
		return CloudChoices{}, publicError(err)
	}
	if !v.currentRevision(ctx, name, rev) {
		return CloudChoices{}, errConflict
	}
	return CloudChoices{Revision: rev, Fields: fields}, nil
}

func validConnectionFields(fields []CloudField, creds CloudCredentials) bool {
	if !validAccountCredentials(creds) {
		return false
	}
	for key := range creds {
		if !slices.ContainsFunc(fields, func(field CloudField) bool { return key == field.Key }) {
			return false
		}
	}
	for _, field := range fields {
		value := creds[field.Key]
		if field.Optional && value == "" {
			continue
		}
		if strings.TrimSpace(value) == "" || (!field.Multiline && strings.ContainsAny(value, "\r\n")) {
			return false
		}
		if len(field.Options) > 0 && !slices.ContainsFunc(field.Options, func(o CloudOption) bool { return o.Value == value }) {
			return false
		}
	}
	return true
}

func (v CloudView) Save(ctx context.Context, name, expected string, creds CloudCredentials) error {
	p, err := v.provider(name)
	if err != nil {
		return err
	}
	if !validConnectionFields(p.info().Fields, creds) {
		return errInvalid
	}
	if err := p.validate(creds); err != nil {
		return publicError(err)
	}
	ctx, cancel := context.WithTimeout(ctx, cloudReadBudget)
	defer cancel()
	return p.writeFor(v.owner, func() error {
		_, current, err := v.accounts.Get(ctx, v.owner, name)
		if err != nil {
			return err
		}
		if current != expected {
			return errConflict
		}
		// Confirm inventory access before replacing a working connection.
		if _, err := cloudList(ctx, p, cloudClient{provider: name, credentials: creds, client: v.client}); err != nil {
			return err
		}
		_, err = v.accounts.Save(ctx, v.owner, name, creds, expected)
		return err
	})
}

func (v CloudView) Disconnect(ctx context.Context, name, expected string) error {
	p, err := v.provider(name)
	if err != nil {
		return err
	}
	return p.writeFor(v.owner, func() error { return v.accounts.Delete(ctx, v.owner, name, expected) })
}
