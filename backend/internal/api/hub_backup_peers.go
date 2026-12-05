package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/go-chi/chi/v5"
)

// Backup partners on this side (hub-link-protocol.md 7.9.3): the host of the
// four backup.peer.* kinds, the backupPeers heartbeat key, what the Backups
// page shows of what this server keeps for others, and the guard that keeps
// a partner's account from being edited into something else on the Users
// page.

// hubPeers is the backup partners' host.
type hubPeers struct {
	s      *Server
	keeper *backuppeers.Keeper
	keys   *backuppeers.SenderKeys
	// connectMu keeps two connects for the same job from making two jobs.
	connectMu sync.Mutex
}

// backupPeers is the host, made once; nil without backups (an agent).
func (s *Server) backupPeers() *hubPeers {
	s.peersOnce.Do(func() {
		if s.modules.backupStore == nil || s.modules.netsec == nil {
			return
		}
		s.modules.peers = &hubPeers{
			s: s,
			keeper: &backuppeers.Keeper{
				Root: backuppeers.DefaultRoot, KeysDir: backuppeers.DefaultKeysDir, Settings: s.Store, SSHD: s.modules.netsec,
				Accounts: backuppeers.HostAccounts{}, Address: backuppeers.TailnetIPv4,
			},
			keys: &backuppeers.SenderKeys{Settings: s.Store, Sealer: s.Sealer},
		}
	})
	return s.modules.peers
}

// hubBackupPeers is the host as initHubLink hands it over: a nil interface,
// not a nil pointer, when there is none.
func (s *Server) hubBackupPeers() hublink.BackupPeersHost {
	if p := s.backupPeers(); p != nil {
		return p
	}
	return nil
}

// SenderPeers are the keepers this server sends backups to (backupJobs[].peer).
// The lane that moves an app (hub 0.8) only seals the archive key to one of
// these.
func (s *Server) SenderPeers(ctx context.Context) ([]string, error) {
	if s.modules.backupStore == nil {
		return nil, nil
	}
	return s.modules.backupStore.Peers(ctx)
}

// KeptFolder is the folder this server keeps sender's backups in, on the
// host, when it keeps them (or kept them, and the folder was not purged). The
// lane that moves an app (hub 0.8) imports the sender's archives from it.
func (s *Server) KeptFolder(ctx context.Context, sender string) (string, bool, error) {
	p := s.backupPeers()
	if p == nil {
		return "", false, nil
	}
	return p.keeper.Folder(ctx, sender)
}

func (h *hubPeers) record(ctx context.Context, c accountlink.CommandContext, action, target string, detail map[string]any) {
	raw, _ := json.Marshal(detail)
	h.s.Audit.Record(context.WithoutCancel(ctx), audit.Entry{
		Actor: c.Actor, Action: action, Target: target, Success: true, Detail: string(raw),
	})
}

// PeerOffer answers the public half of the sender's key.
func (h *hubPeers) PeerOffer(ctx context.Context, _ accountlink.CommandContext) (string, error) {
	return h.keys.Offer(ctx)
}

// PeerAccept makes the place a sender writes to.
func (h *hubPeers) PeerAccept(ctx context.Context, c accountlink.CommandContext, sender, line string) (hublink.PeerPlace, error) {
	if sender == c.ServerID {
		return hublink.PeerPlace{}, accountlink.RefuseWith(accountlink.ReasonUnsafe, "%s", backuppeers.ErrSelf.Error())
	}
	key, _, err := backuppeers.ParseKeyLine(line)
	if err != nil {
		return hublink.PeerPlace{}, accountlink.RefuseWith(accountlink.ReasonInvalid, "publicKey: %v", err)
	}
	before, _ := h.keeper.List(ctx)
	place, err := h.keeper.Accept(ctx, c.ServerID, sender, key)
	if err != nil {
		return hublink.PeerPlace{}, keeperRefusal(err)
	}
	if !slicesHasSender(before, sender) {
		h.record(ctx, c, "system.user.create", place.User, map[string]any{"backupPartner": sender, "sftpOnly": true})
	}
	return hublink.PeerPlace{Host: place.Host, Port: place.Port, User: place.User, Path: place.Path, HostKey: place.HostKey}, nil
}

func slicesHasSender(list []backuppeers.Kept, sender string) bool {
	for _, k := range list {
		if k.Sender == sender {
			return true
		}
	}
	return false
}

// keeperRefusal gives a keeper's error its word.
func keeperRefusal(err error) error {
	switch {
	case errors.Is(err, backuppeers.ErrSelf), errors.Is(err, backuppeers.ErrNoFreeName):
		return accountlink.RefuseWith(accountlink.ReasonUnsafe, "%s", err.Error())
	case backuppeers.NotSupported(err):
		return accountlink.RefuseWith(accountlink.ReasonNotSupported, "%s", err.Error())
	}
	return err
}

// PeerConnect makes, or brings up to date, the partner job that copies a job
// to a keeper. It signs in and writes a test file with the pinned host key
// before it answers.
func (h *hubPeers) PeerConnect(ctx context.Context, c accountlink.CommandContext, a hublink.PeerConnectArgs) (int64, error) {
	store := h.s.modules.backupStore
	if a.Keeper == c.ServerID {
		return 0, accountlink.RefuseWith(accountlink.ReasonUnsafe, "the keeper is this server itself")
	}
	if _, err := backups.PartnerAddress(ctx, a.Host); err != nil {
		return 0, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s", err.Error())
	}
	src, err := store.Get(ctx, a.JobID)
	if errors.Is(err, backups.ErrNotFound) {
		return 0, accountlink.RefuseWith(accountlink.ReasonNotFound, "there is no backup job %d", a.JobID)
	}
	if err != nil {
		return 0, err
	}
	switch {
	case src.Peer != "":
		return 0, accountlink.RefuseWith(accountlink.ReasonInvalid, "job %d is itself a partner job; pair the job it copies", a.JobID)
	case src.Imported:
		return 0, accountlink.RefuseWith(accountlink.ReasonInvalid, "job %d was imported from another server and does not run here", a.JobID)
	}
	private, err := h.keys.Private(ctx)
	if errors.Is(err, backuppeers.ErrNoSenderKey) {
		return 0, accountlink.RefuseWith(accountlink.ReasonNotFound, "%s; send backup.peer.offer first", err.Error())
	}
	if err != nil {
		return 0, err
	}
	target := backups.TargetConfig{Host: a.Host, Port: a.Port, Username: a.User, Path: a.Path, HostKey: a.HostKey}
	if err := backups.ValidateTarget(backups.TargetSFTP, &target); err != nil {
		return 0, accountlink.RefuseWith(accountlink.ReasonInvalid, "%s", err.Error())
	}
	secrets := &backups.TargetSecrets{PrivateKey: private}
	name := ""
	if h.s.modules.hubLink != nil {
		name, _ = h.s.modules.hubLink.ServerName(ctx, a.Keeper)
	}
	if name == "" {
		name = a.Keeper
	}

	h.connectMu.Lock()
	defer h.connectMu.Unlock()
	// Signed in and written to with the key pinned from the start, before
	// anything is saved: the host key comes from the keeper, through the
	// hub, and is never learned from whoever answers.
	probe := &backups.Job{
		Name: "probe", TargetKind: backups.TargetSFTP, Target: target, Encrypt: true,
		Peer: a.Keeper, SourceJobID: a.JobID,
	}
	if err := backups.TestTarget(ctx, probe, secrets, nil); err != nil {
		return 0, fmt.Errorf("the keeper could not be written to: %w", err)
	}
	existing, err := store.PartnerJob(ctx, a.Keeper, a.JobID)
	switch {
	case err == nil:
		job, err := store.RetargetPartner(ctx, existing.ID, target, secrets, name)
		if err != nil {
			return 0, err
		}
		h.reload(ctx)
		h.record(ctx, c, "backup.job.update", job.Name, map[string]any{"target": job.TargetKind, "peer": a.Keeper, "sourceJobId": a.JobID, "encrypt": true})
		return job.ID, nil
	case !errors.Is(err, backups.ErrNotFound):
		return 0, err
	}
	job := &backups.Job{
		Name: src.Name + " on " + name, Sources: src.Sources, Excludes: src.Excludes,
		TargetKind: backups.TargetSFTP, Target: target,
		Schedule: src.Schedule, Retention: src.Retention, RetentionDays: src.RetentionDays, Enabled: src.Enabled,
		Recovery: src.Recovery, SQLitePaths: src.SQLitePaths, DatabaseDumps: src.DatabaseDumps,
		PauseContainers: src.PauseContainers, Encrypt: true,
		Peer: a.Keeper, SourceJobID: a.JobID, PeerName: name,
	}
	made, err := store.Create(ctx, job, secrets)
	if err != nil && strings.Contains(err.Error(), "UNIQUE") {
		// A job of that name already exists; the keeper's id tells the two
		// apart.
		job.Name = fmt.Sprintf("%s on %s (%s)", src.Name, name, a.Keeper)
		made, err = store.Create(ctx, job, secrets)
	}
	if err != nil {
		return 0, err
	}
	h.reload(ctx)
	h.record(ctx, c, "backup.job.create", made.Name, map[string]any{"target": made.TargetKind, "peer": a.Keeper, "sourceJobId": a.JobID, "encrypt": true})
	return made.ID, nil
}

func (h *hubPeers) reload(ctx context.Context) {
	if h.s.modules.backupSched == nil {
		return
	}
	if err := h.s.modules.backupSched.Reload(ctx); err != nil {
		h.s.Log.Warn("backup schedule reload failed", "err", err)
	}
}

// PeerRemove takes this server's half of a pairing apart. It spends the
// destructive budget.
func (h *hubPeers) PeerRemove(ctx context.Context, c accountlink.CommandContext, peer string, keeper, purge bool) (bool, error) {
	if err := h.s.hubSpend(c); err != nil {
		return false, err
	}
	if keeper {
		user := ""
		for _, k := range mustList(ctx, h.keeper) {
			if k.Sender == peer {
				user = k.User
			}
		}
		removed, err := h.keeper.Remove(ctx, peer, purge)
		if err != nil {
			return false, keeperRefusal(err)
		}
		if user != "" {
			h.record(ctx, c, "system.user.delete", user, map[string]any{"backupPartner": peer, "folderDeleted": purge})
		}
		return removed, nil
	}
	store := h.s.modules.backupStore
	// Every job first, then any: a refusal for one that is running leaves
	// the pairing whole, so the hub does not go on to remove the keeper's
	// half from under jobs that still write to it.
	if busy, err := store.PartnerBusy(ctx, peer); err != nil {
		return false, err
	} else if busy != "" {
		return false, accountlink.RefuseWith(accountlink.ReasonBusy, "job %s is running; try again when it has finished", busy)
	}
	jobs, err := store.PartnerJobs(ctx, peer)
	if err != nil {
		return false, err
	}
	for _, j := range jobs {
		if err := store.Delete(ctx, j.ID); err != nil {
			if errors.Is(err, backups.ErrAlreadyRunning) {
				return false, accountlink.RefuseWith(accountlink.ReasonBusy, "job %s is running; try again when it has finished", j.Name)
			}
			return false, err
		}
		h.record(ctx, c, "backup.job.delete", j.Name, map[string]any{"peer": peer})
	}
	if len(jobs) > 0 {
		h.reload(ctx)
	}
	return len(jobs) > 0, nil
}

func mustList(ctx context.Context, k *backuppeers.Keeper) []backuppeers.Kept {
	list, _ := k.List(ctx)
	return list
}

// PeersKept is backupPeers: not known until the folders have been walked once.
func (h *hubPeers) PeersKept(ctx context.Context) ([]hublink.BackupPeerFact, bool, error) {
	list, err := h.keeper.List(ctx)
	if err != nil {
		return nil, false, err
	}
	out := make([]hublink.BackupPeerFact, 0, len(list))
	for _, k := range list {
		if !k.Known {
			return nil, false, nil
		}
		out = append(out, hublink.BackupPeerFact{
			Sender: k.Sender, User: k.User, Bytes: k.Bytes, Files: k.Files, LastWriteAt: hublink.PeerTime(k.LastWriteAt),
		})
	}
	return out, true, nil
}

// ---------------------------------------------------------- the Backups page --

// keptPeer is one sender this server keeps backups for, as the page shows it.
type keptPeer struct {
	backuppeers.Kept
	// Name is what the hub calls the sender, when its fleet names it.
	Name   string `json:"name,omitempty"`
	Folder string `json:"folder"`
}

// mountBackupPeerRoutes adds them under /backups: the list beside the jobs,
// and the removal, which deletes an account of the host's, behind both the
// system-admin capability and the destructive budget.
func (s *Server) mountBackupPeerRoutes(r chi.Router) {
	r.Method(http.MethodGet, "/peers", s.handle(s.handleBackupPeers))
	s.destructive(r, func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodDelete, "/peers/{sender}", s.handle(s.handleBackupPeerRemove))
	})
}

func (s *Server) handleBackupPeers(w http.ResponseWriter, r *http.Request) error {
	out := []keptPeer{}
	if p := s.backupPeers(); p != nil {
		list, err := p.keeper.List(r.Context())
		if err != nil {
			return httpx.Internal(err)
		}
		for _, k := range list {
			e := keptPeer{Kept: k}
			if s.modules.hubLink != nil {
				e.Name, _ = s.modules.hubLink.ServerName(r.Context(), k.Sender)
			}
			e.Folder, _, _ = p.keeper.Folder(r.Context(), k.Sender)
			out = append(out, e)
		}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"kept": out})
	return nil
}

// handleBackupPeerRemove is the keeper's removal from the page, for when no
// hub will send it: the account, its key and its sshd block go; with
// ?purge=true the folder too.
func (s *Server) handleBackupPeerRemove(w http.ResponseWriter, r *http.Request) error {
	p := s.backupPeers()
	if p == nil {
		return httpx.ErrNotFound
	}
	sender := chi.URLParam(r, "sender")
	if !backuppeers.SenderIDRule.MatchString(sender) {
		return httpx.BadRequest("not a server id")
	}
	purge, err := httpx.QueryBool(r, "purge")
	if err != nil {
		return err
	}
	// Named before the work, so a removal that fails half-way is in the
	// audit trail as a failed one, not under the route's bare name.
	httpx.SetAudit(r, "backup.peer.remove", sender, map[string]any{"purge": purge})
	removed, err := p.keeper.Remove(r.Context(), sender, purge)
	if err != nil {
		return httpx.Refused(err)
	}
	if !removed {
		return httpx.ErrNotFound
	}
	httpx.NoContent(w)
	return nil
}

// partnerAccount says which sender an account was made for, when it is one
// of the accounts this server keeps backups in.
func (s *Server) partnerAccount(ctx context.Context, name string) (string, bool) {
	if !backuppeers.IsAccountName(name) {
		return "", false
	}
	p := s.backupPeers()
	if p == nil {
		return "", false
	}
	sender, ok, err := p.keeper.Owner(ctx, name)
	return sender, ok && err == nil
}

// refusePartnerAccount is the Users page's answer to an edit of one: it is
// the dashboard's own, and changes only with its pairing.
func refusePartnerAccount(name, sender string) error {
	return httpx.Err(http.StatusConflict, "backup_partner_account",
		fmt.Sprintf("%s is Just Dashboard's own: it keeps the backups of %s and can only use SFTP in its folder. It changes only with that pairing, on the Backups page or in Just Hub", name, sender))
}

// refusePartnerMembers refuses a group's new member list when it would add a
// backup partner's account to the group or take it out: the account's groups
// change only with its pairing, like everything else about it.
func (s *Server) refusePartnerMembers(ctx context.Context, group string, next []string) error {
	g, err := s.modules.linuxUsers.Group(ctx, group)
	if err != nil {
		return mapLinuxUserError(err)
	}
	for _, pair := range [][2][]string{{next, g.Members}, {g.Members, next}} {
		for _, name := range pair[0] {
			if slices.Contains(pair[1], name) {
				continue
			}
			if sender, ok := s.partnerAccount(ctx, name); ok {
				return refusePartnerAccount(name, sender)
			}
		}
	}
	return nil
}
