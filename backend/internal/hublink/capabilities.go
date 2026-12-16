package hublink

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"
)

// Capabilities (hub-link-protocol.md 7.5): each thing protocol 2 lets a hub
// ask for is off on this server until a person turns it on here, on Settings →
// Hub, in a session of the dashboard's own. A kind that names a capability is
// refused with capability_off while it is off (step 11a), and the heartbeat
// lists the ones that are on. Unlinking turns every one off: the state is kept
// with the link's own settings and deleted in the transaction that ends it.

// Capability is one switch: its name on the wire, what the switch says (the
// words a refusal quotes, and the hub shows), and the honest sentence the page
// puts under it: what someone who took over the hub could do with it on
// (protocol 7.5).
type Capability struct {
	Name   string `json:"name"`
	Words  string `json:"words"`
	Honest string `json:"honest"`
}

// capabilityTable is the closed list of protocol 2, in the order the page
// shows them. A capability is offered only when a registered kind names it.
var capabilityTable = []Capability{
	{
		Name: KindScriptRun, Words: "Run scripts approved on this server",
		Honest: "With maintain scope, someone who takes over the hub can repeat any script you approve here. Turning this off clears every saved script approval.",
	},
	{
		Name: "packages", Words: "Install system updates on this server",
		Honest: "The hub may install every pending package update here, as the Packages page's Upgrade does. " +
			"Someone who took over the hub could upgrade this server at a time you did not choose.",
	},
	{
		Name: "reboot", Words: "Reboot this server",
		Honest: "The hub may restart this machine. Someone who took over the hub could reboot it at any moment, " +
			"and everything on it stops until it is back.",
	},
	{
		Name: "ssh.keys", Words: "Add and remove SSH keys of this server's users",
		Honest: "The hub may add an SSH key to root or any account here that people sign in to. " +
			"That amounts to a shell on this server: someone who took over the hub could add a key of " +
			"its own and sign in as that account, root included. This is the strongest of these switches.",
	},
	{
		Name: KindSiteCheck, Words: "Check public sites for the hub",
		Honest: "This server opens the addresses the hub names, from its own network, and says what it saw. " +
			"It never opens a private, loopback or tailnet address.",
	},
	{
		Name: "backups.partner", Words: "Keep this server's backups on another server, and keep another server's here",
		Honest: "The hub may point a copy of a backup job at another server on your tailnet, and make an " +
			"account here that can only write another server's backups into its own folder. Copies are " +
			"encrypted with a key that never leaves this server, so someone who took over the hub gets " +
			"ciphertext on a machine already inside your network.",
	},
	{
		Name: "backups.verify", Words: "Test that backups restore",
		Honest: "The hub may run the Backups page's restore test on a job's newest backup. Someone who took " +
			"over the hub could start one when you did not ask, which takes this server's disk and time while it runs.",
	},
	{
		Name: "apps.transfer", Words: "Copy or move apps between this server and others",
		Honest: "The hub may copy an app's definition, without its secret values, to and from this server, and an " +
			"app it copies here runs the images the hub's definition names. It may stop and start an app, and " +
			"restore an app here from the backups this server keeps for another, which starts it. A move gives " +
			"this server's backup key, encrypted, to a server it already sends its backups to, over their own " +
			"link; the hub never holds it. Which app's data a restore takes, and the image it runs in, are the " +
			"hub's to say: with this switch on there too, someone who took over the hub could have any volume " +
			"this server backs up to it restored there, in a container of their choosing. With backup partners " +
			"also on, someone who took over the hub and has a machine on your tailnet could make it a keeper and " +
			"then read this server's backups.",
	},
	{
		Name: "logs.drain", Words: "Send this server's deployment logs to the hub",
		Honest: "The hub can collect every project's output and HTTP requests, including any secrets in them. " +
			"Turning this off leaves the drain running. Pause or remove it in Deployments, Log drains, or disconnect the hub.",
	},
	{
		Name: "apps.deploy", Words: "Deploy apps from the catalogue",
		Honest: "The hub may start any app of the catalogue this dashboard carries, or of a template saved on " +
			"this server. A secret it asks for is still typed only here.",
	},
}

// keyCapabilities is where the capabilities that are on are kept, beside the
// engine's own hub.link.* keys, and keyLinkState the engine's stored link.
const (
	keyCapabilities = "hub.link.capabilities"
	keyLinkState    = "hub.link.state"
)

// capabilityGrant is who turned one on, and when.
type capabilityGrant struct {
	Scripts map[string]scriptPin `json:"scripts,omitempty"`
	By      string               `json:"by"`
	At      time.Time            `json:"at,omitzero"`
}

// capabilityState is what keyCapabilities holds: the switches that are on,
// and the link they were turned on for. A person turns a switch on for the
// hub they are looking at, so the grants count only while that link is the
// one stored: whatever path a link ended or changed by, a switch never
// carries over to another hub.
type capabilityState struct {
	ServerID string                     `json:"serverId"`
	On       map[string]capabilityGrant `json:"on"`
}

// querier is a database or a transaction.
type querier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

// linkedServerID is the stored link's server id, "" when none is stored.
func linkedServerID(ctx context.Context, q querier) (string, error) {
	var raw string
	err := q.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, keyLinkState).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	var st struct {
		ServerID string `json:"serverId"`
	}
	if json.Unmarshal([]byte(raw), &st) != nil {
		return "", nil
	}
	return st.ServerID, nil
}

var (
	// ErrUnknownCapability is a name that is not one this build offers.
	ErrUnknownCapability = errors.New("no such capability is offered on this server")
)

// capabilityNamed is the table's entry for name.
func capabilityNamed(name string) (Capability, bool) {
	for _, c := range capabilityTable {
		if c.Name == name {
			return c, true
		}
	}
	return Capability{}, false
}

// offered is every capability a registered kind names, in the table's order.
func (s *Service) offered() []Capability {
	var out []Capability
	for _, c := range capabilityTable {
		if slices.ContainsFunc(s.kinds, func(k Kind) bool { return k.Capability == c.Name }) {
			out = append(out, c)
		}
	}
	return out
}

func (s *Service) isOffered(name string) bool {
	return slices.ContainsFunc(s.offered(), func(c Capability) bool { return c.Name == name })
}

// capabilityGrants reads which capabilities are on for the stored link. One
// that cannot be read counts as off: a switch nobody can read is not a switch
// somebody turned on. So do switches turned on for another link, and every
// one while no link is stored.
func (s *Service) capabilityGrants(ctx context.Context, q querier) (map[string]capabilityGrant, error) {
	none := map[string]capabilityGrant{}
	var raw string
	err := q.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, keyCapabilities).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return none, nil
	}
	if err != nil {
		return nil, err
	}
	var st capabilityState
	if json.Unmarshal([]byte(raw), &st) != nil || st.ServerID == "" || st.On == nil {
		return none, nil
	}
	linked, err := linkedServerID(ctx, q)
	if err != nil {
		return nil, err
	}
	if linked != st.ServerID {
		return none, nil
	}
	return st.On, nil
}

// On reports whether capability name is on now: offered, and turned on. It is
// what the engine asks at step 11a.
func (s *Service) On(ctx context.Context, name string) (bool, error) {
	if !s.isOffered(name) {
		return false, nil
	}
	grants, err := s.capabilityGrants(ctx, s.st.DB)
	if err != nil {
		return false, err
	}
	_, on := grants[name]
	return on, nil
}

// Words is what the switch of capability name says.
func (s *Service) Words(name string) string {
	if c, ok := capabilityNamed(name); ok {
		return c.Words
	}
	return name
}

// capabilitySource is the Service as the engine reads capabilities.
type capabilitySource struct{ s *Service }

func (c capabilitySource) On(ctx context.Context, name string) (bool, error) {
	return c.s.On(ctx, name)
}
func (c capabilitySource) Words(name string) string { return c.s.Words(name) }

// CapabilitiesOn is every capability that is on and offered, sorted, as the
// heartbeat reports them (protocol 7.5): never nil.
func (s *Service) CapabilitiesOn(ctx context.Context) ([]string, error) {
	grants, err := s.capabilityGrants(ctx, s.st.DB)
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, c := range s.offered() {
		if _, on := grants[c.Name]; on {
			out = append(out, c.Name)
		}
	}
	slices.Sort(out)
	return out, nil
}

// SetCapability turns capability name on or off for the stored link, as by.
// It changes nothing unless a link is stored, and reports whether it changed
// anything. The next heartbeat tells the hub; turning one off never undoes
// what was done while it was on.
func (s *Service) SetCapability(ctx context.Context, name string, on bool, by string) (bool, error) {
	// Switched off, the page shows no link to turn one on for, and a switch
	// turned on now would apply the moment the link is switched back on.
	if !s.enabled {
		return false, ErrDisabled
	}
	if !s.isOffered(name) {
		return false, ErrUnknownCapability
	}
	changed := false
	err := s.writeTx(ctx, func(tx *sql.Tx) error {
		// Inside the transaction an unlink also takes, so a switch is never
		// turned on for a link that has just ended.
		serverID, err := linkedServerID(ctx, tx)
		if err != nil {
			return err
		}
		if serverID == "" {
			return ErrNotLinked
		}
		grants, err := s.capabilityGrants(ctx, tx)
		if err != nil {
			return err
		}
		_, was := grants[name]
		if was == on {
			return nil
		}
		if on {
			grants[name] = capabilityGrant{By: by, At: s.now()}
		} else {
			delete(grants, name)
		}
		changed = true
		return storeCapabilityGrants(ctx, tx, serverID, grants)
	})
	if err != nil {
		return false, err
	}
	if changed {
		s.engine.HeartbeatSoon()
	}
	return changed, nil
}

// CapabilityStatus is one offered capability as the Settings page draws it.
type CapabilityStatus struct {
	Capability
	On bool `json:"on"`
	// By and Since say who turned it on, and when, while it is on.
	By    string     `json:"by,omitempty"`
	Since *time.Time `json:"since,omitempty"`
}

// capabilityStatus is every offered capability with whether it is on; nil
// when none is offered, so the page shows nothing for it.
func (s *Service) capabilityStatus(ctx context.Context) ([]CapabilityStatus, error) {
	offered := s.offered()
	if len(offered) == 0 {
		return nil, nil
	}
	grants, err := s.capabilityGrants(ctx, s.st.DB)
	if err != nil {
		return nil, err
	}
	out := make([]CapabilityStatus, 0, len(offered))
	for _, c := range offered {
		cs := CapabilityStatus{Capability: c}
		if g, on := grants[c.Name]; on {
			at := g.At.UTC()
			cs.On, cs.By, cs.Since = true, g.By, &at
		}
		out = append(out, cs)
	}
	return out, nil
}

// clearCapabilitiesTx turns every capability off, inside the transaction
// that ends a link.
func clearCapabilitiesTx(ctx context.Context, tx *sql.Tx) error {
	_, err := tx.ExecContext(ctx, `DELETE FROM settings WHERE key = ?`, keyCapabilities)
	return err
}

func storeCapabilityGrants(ctx context.Context, tx *sql.Tx, serverID string, grants map[string]capabilityGrant) error {
	out, err := json.Marshal(capabilityState{ServerID: serverID, On: grants})
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx,
		`INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		keyCapabilities, string(out))
	return err
}
