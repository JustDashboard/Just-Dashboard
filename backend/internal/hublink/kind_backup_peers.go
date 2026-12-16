package hublink

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
)

// Backup partners (hub-link-protocol.md 7.9.3): backup.peer.offer, .accept,
// .connect and .remove, and the backupPeers heartbeat key. A sender backs up
// to a keeper over SFTP on the tailnet; the hub carries three public things
// between them and no secret: the sender's public key, the keeper's host key,
// and an address.

// capBackupsPartner is the capability all four kinds need.
const capBackupsPartner = "backups.partner"

// BackupPeersHost does the work of the four kinds; the api package's
// (api/hub_backup_peers.go). Each returns accountlink.RefuseWith and FailWith
// errors for what its section says is refused or failed with a word.
type BackupPeersHost interface {
	// PeerOffer is the public half of this server's key for sending backups,
	// made the first time.
	PeerOffer(ctx context.Context, c accountlink.CommandContext) (string, error)
	// PeerAccept makes, or makes again, the place a sender writes to here.
	PeerAccept(ctx context.Context, c accountlink.CommandContext, sender, publicKey string) (PeerPlace, error)
	// PeerConnect makes, or brings up to date, the partner job that copies
	// a job to a keeper, and answers its id.
	PeerConnect(ctx context.Context, c accountlink.CommandContext, a PeerConnectArgs) (int64, error)
	// PeerRemove takes this server's half of a pairing apart.
	PeerRemove(ctx context.Context, c accountlink.CommandContext, peer string, keeper, purge bool) (bool, error)
	// PeersKept is what this server keeps for senders, for backupPeers. ok
	// false is "not known yet".
	PeersKept(ctx context.Context) (facts []BackupPeerFact, ok bool, err error)
}

// PeerPlace is backup.peer.accept's answer: where the sender writes.
type PeerPlace struct {
	Host    string
	Port    int
	User    string
	Path    string
	HostKey string
}

// PeerConnectArgs are backup.peer.connect's arguments.
type PeerConnectArgs struct {
	Keeper  string
	JobID   int64
	Host    string
	Port    int
	User    string
	Path    string
	HostKey string
}

type peerAcceptArgs struct{ Sender, PublicKey string }

type peerRemoveArgs struct {
	Peer          string
	Keeper, Purge bool
}

var (
	linuxNameRule = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	pathRule      = regexp.MustCompile(`^/[A-Za-z0-9._/-]{0,254}$`)
	dnsLabelRule  = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
)

// backupPeerKinds are the four kinds, made from h; none without it.
func backupPeerKinds(h BackupPeersHost) []Kind {
	if h == nil {
		return nil
	}
	return []Kind{
		{Kind: accountlink.Kind{
			Name: "backup.peer.offer", Scope: accountlink.ScopeMaintain, Capability: capBackupsPartner,
			Parse: func(a map[string]any) (any, error) {
				return nil, exactKeys(a)
			},
			Run: func(ctx context.Context, c accountlink.CommandContext, _ any) (accountlink.Answer, error) {
				key, err := h.PeerOffer(ctx, c)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{Output: "A key for sending backups is ready", Data: map[string]any{"publicKey": key}}, nil
			},
		}},
		{Kind: accountlink.Kind{
			Name: "backup.peer.accept", Scope: accountlink.ScopeMaintain, Capability: capBackupsPartner,
			Parse: func(a map[string]any) (any, error) {
				if err := exactKeys(a, "sender", "publicKey"); err != nil {
					return nil, err
				}
				sender, err := serverIDArg(a, "sender")
				if err != nil {
					return nil, err
				}
				key, err := keyLineArg(a, "publicKey")
				if err != nil {
					return nil, err
				}
				return peerAcceptArgs{Sender: sender, PublicKey: key}, nil
			},
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				a := v.(peerAcceptArgs)
				p, err := h.PeerAccept(ctx, c, a.Sender, a.PublicKey)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: fmt.Sprintf("This server keeps %s's backups as %s", a.Sender, p.User),
					Data: map[string]any{
						"host": p.Host, "port": p.Port, "user": p.User, "path": p.Path, "hostKey": p.HostKey,
					},
				}, nil
			},
			Target: func(v any) string { return v.(peerAcceptArgs).Sender },
		}},
		{Kind: accountlink.Kind{
			Name: "backup.peer.connect", Scope: accountlink.ScopeMaintain, Capability: capBackupsPartner,
			Parse: parseConnect,
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				a := v.(PeerConnectArgs)
				id, err := h.PeerConnect(ctx, c, a)
				if err != nil {
					return accountlink.Answer{}, err
				}
				return accountlink.Answer{
					Output: fmt.Sprintf("Job %d is copied to %s as job %d", a.JobID, a.Keeper, id),
					Data:   map[string]any{"jobId": id},
				}, nil
			},
			Target: func(v any) string {
				a := v.(PeerConnectArgs)
				return fmt.Sprintf("job %d to %s", a.JobID, a.Keeper)
			},
		}},
		{Kind: accountlink.Kind{
			Name: "backup.peer.remove", Scope: accountlink.ScopeMaintain, Capability: capBackupsPartner,
			Parse: func(a map[string]any) (any, error) {
				if err := exactKeys(a, "peer", "role", "purge"); err != nil {
					return nil, err
				}
				peer, err := serverIDArg(a, "peer")
				if err != nil {
					return nil, err
				}
				role, _ := a["role"].(string)
				if role != "sender" && role != "keeper" {
					return nil, errors.New(`role is "sender" or "keeper"`)
				}
				purge, ok := a["purge"].(bool)
				if !ok {
					return nil, errors.New("purge is a boolean")
				}
				return peerRemoveArgs{Peer: peer, Keeper: role == "keeper", Purge: purge}, nil
			},
			Run: func(ctx context.Context, c accountlink.CommandContext, v any) (accountlink.Answer, error) {
				a := v.(peerRemoveArgs)
				removed, err := h.PeerRemove(ctx, c, a.Peer, a.Keeper, a.Purge)
				if err != nil {
					return accountlink.Answer{}, err
				}
				out := "Nothing to remove for " + a.Peer
				if removed {
					out = "Removed the pairing with " + a.Peer
				}
				return accountlink.Answer{Output: out, Data: map[string]any{"removed": removed}}, nil
			},
			Target: func(v any) string { return v.(peerRemoveArgs).Peer },
		}},
	}
}

// exactKeys is step 12's "exactly the keys shown".
func exactKeys(a map[string]any, keys ...string) error {
	if len(a) != len(keys) {
		return fmt.Errorf("takes exactly %s", keyList(keys))
	}
	for _, k := range keys {
		if _, ok := a[k]; !ok {
			return fmt.Errorf("takes exactly %s", keyList(keys))
		}
	}
	return nil
}

func keyList(keys []string) string {
	if len(keys) == 0 {
		return "no arguments"
	}
	return strings.Join(keys, ", ")
}

func serverIDArg(a map[string]any, key string) (string, error) {
	v, ok := a[key].(string)
	if !ok || !serverIDRule.MatchString(v) {
		return "", fmt.Errorf("%s is a server id", key)
	}
	return v, nil
}

func keyLineArg(a map[string]any, key string) (string, error) {
	v, ok := a[key].(string)
	if !ok {
		return "", fmt.Errorf("%s is a public key line", key)
	}
	if _, _, err := backuppeers.ParseKeyLine(v); err != nil {
		return "", fmt.Errorf("%s: %v", key, err)
	}
	return v, nil
}

func intArg(a map[string]any, key string, lo, hi int64) (int64, error) {
	n, ok := a[key].(json.Number)
	if !ok {
		return 0, fmt.Errorf("%s is an integer", key)
	}
	v, err := n.Int64()
	if err != nil || v < lo || v > hi || n.String() != fmt.Sprint(v) {
		return 0, fmt.Errorf("%s is an integer from %d to %d", key, lo, hi)
	}
	return v, nil
}

// hostArg is the Values rule's host: a tailnet IPv4 address, or a DNS name of
// at most 253 characters. Whether a name resolves to the tailnet is the
// host's to check when the command runs.
func hostArg(a map[string]any) (string, error) {
	v, ok := a["host"].(string)
	if !ok || v == "" || len(v) > 253 {
		return "", errors.New("host is a tailnet IPv4 address or a DNS name")
	}
	if ip, err := netip.ParseAddr(v); err == nil {
		if !ip.Is4() || !tailnetRange.Contains(ip) {
			return "", errors.New("host is a tailnet IPv4 address (100.64.0.0/10) or a DNS name")
		}
		return v, nil
	}
	for _, label := range strings.Split(strings.TrimSuffix(v, "."), ".") {
		if !dnsLabelRule.MatchString(label) {
			return "", errors.New("host is a tailnet IPv4 address or a DNS name")
		}
	}
	return v, nil
}

func parseConnect(a map[string]any) (any, error) {
	if err := exactKeys(a, "keeper", "jobId", "host", "port", "user", "path", "hostKey"); err != nil {
		return nil, err
	}
	keeper, err := serverIDArg(a, "keeper")
	if err != nil {
		return nil, err
	}
	job, err := intArg(a, "jobId", 1, 1<<53-1)
	if err != nil {
		return nil, err
	}
	host, err := hostArg(a)
	if err != nil {
		return nil, err
	}
	port, err := intArg(a, "port", 1, 65535)
	if err != nil {
		return nil, err
	}
	user, ok := a["user"].(string)
	if !ok || !linuxNameRule.MatchString(user) {
		return nil, errors.New("user is a Linux account name")
	}
	path, ok := a["path"].(string)
	if !ok || !pathRule.MatchString(path) || hasDotDot(path) {
		return nil, errors.New("path is an absolute path of letters, digits, dots, dashes and underscores, with no .. segment")
	}
	hostKey, err := keyLineArg(a, "hostKey")
	if err != nil {
		return nil, err
	}
	return PeerConnectArgs{Keeper: keeper, JobID: job, Host: host, Port: int(port), User: user, Path: path, HostKey: hostKey}, nil
}

func hasDotDot(path string) bool {
	for _, seg := range strings.Split(path, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

// BackupPeerFact is one entry of backupPeers: a sender this server keeps
// backups for.
type BackupPeerFact struct {
	Archive     *MoveArchive `json:"archive,omitempty"`
	Sender      string       `json:"sender"`
	User        string       `json:"user"`
	Bytes       int64        `json:"bytes"`
	Files       int64        `json:"files"`
	LastWriteAt int64        `json:"lastWriteAt,omitempty"`
	// Partial says the folder's walk stopped at its bound: bytes and files
	// are at least these.
	Partial bool `json:"partial,omitempty"`
	// Paused, while the keeper's disk floor has stopped partners' writes,
	// says so in words.
	Paused string `json:"paused,omitempty"`
}

// maxBackupPeers is the most entries backupPeers carries.
const maxBackupPeers = 20

// backupPeersKey is the backupPeers entry of keyRegistry: operate scope,
// while backups.partner is on, in the shared budget. Senders past the bound
// are counted in backupPeersMore with what the budget cuts, so a hub never
// reads one that did not fit as a pairing that is gone (7.8.1).
func backupPeersKey(h BackupPeersHost) HeartbeatKey {
	return HeartbeatKey{
		Name: "backupPeers", Scope: accountlink.ScopeOperate, Capability: capBackupsPartner,
		More: "backupPeersMore", Halve: halveList[BackupPeerFact], Bound: boundBackupPeers,
		Read: func(ctx context.Context, st accountlink.State) (any, bool, error) {
			if h == nil {
				return nil, false, nil
			}
			facts, ok, err := h.PeersKept(ctx)
			if err != nil || !ok {
				return nil, false, err
			}
			out := keepBackupPeers(facts)
			for i, f := range out {
				if a := f.Archive; a != nil && (a.Keeper != st.ServerID || a.Sender != f.Sender || !a.Valid()) {
					out[i].Archive = nil
				}
			}
			return out, true, nil
		},
	}
}

// keepBackupPeers keeps what the rules allow: an entry that breaks one is
// left out, an optional field that breaks its own is dropped. Never nil. The
// key bounds it to 20 (boundBackupPeers), so what is past that is counted.
func keepBackupPeers(in []BackupPeerFact) []BackupPeerFact {
	out := []BackupPeerFact{}
	for _, f := range in {
		if !serverIDRule.MatchString(f.Sender) || !linuxNameRule.MatchString(f.User) ||
			f.Bytes < 0 || f.Bytes > 1<<53-1 || f.Files < 0 || f.Files > 1<<53-1 {
			continue
		}
		if f.LastWriteAt < 1 || f.LastWriteAt > 1<<53-1 {
			f.LastWriteAt = 0
		}
		if f.Paused != "" && !textRule(f.Paused, 1, 300) {
			f.Paused = ""
		}
		out = append(out, f)
	}
	return out
}

// boundBackupPeers cuts backupPeers to its 20, oldest pairings first, and
// says how many went.
func boundBackupPeers(v any) (any, int) {
	l := v.([]BackupPeerFact)
	if len(l) <= maxBackupPeers {
		return l, 0
	}
	return l[:maxBackupPeers:maxBackupPeers], len(l) - maxBackupPeers
}

// ServerName is what the hub calls serverID in its fleet, from its last
// heartbeat reply on this link, if it named it.
func (s *Service) ServerName(ctx context.Context, serverID string) (string, bool) {
	st, linked, err := s.engine.Linked(ctx)
	if err != nil || !linked {
		return "", false
	}
	v, ok := s.readStoredView(ctx, st)
	if !ok {
		return "", false
	}
	for _, e := range v.Fleet {
		if e.ServerID == serverID && strings.TrimSpace(e.Name) != "" {
			return e.Name, true
		}
	}
	return "", false
}

// PeerTime is a time as backupPeers carries one.
func PeerTime(t *time.Time) int64 {
	if t == nil || t.IsZero() {
		return 0
	}
	return t.Unix()
}
