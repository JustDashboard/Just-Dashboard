package api

import (
	"context"

	"github.com/Wayy01/Just-Dashboard/backend/internal/accountlink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
	"github.com/Wayy01/Just-Dashboard/backend/internal/linuxusers"
)

// The host of the hub's SSH keys (hub-link-protocol.md 7.9.2): the Users page's
// own key file, through linuxusers' rules for a peer outside the page. What the
// hub adds or removes is recorded beside the command, as the page records it
// (system.user.sshkey.add, .remove), by "hub:<hub name>", so the account's
// activity shows it like a change a person made.

// hubSSH is the feature, nil without the Users module.
func (s *Server) hubSSH() *hublink.SSHKeys {
	if s.modules.linuxUsers == nil {
		return nil
	}
	return hublink.NewSSHKeys(hubSSHHost{s: s})
}

type hubSSHHost struct{ s *Server }

func (h hubSSHHost) KeyHolders(ctx context.Context) ([]linuxusers.KeyHolder, error) {
	return h.s.modules.linuxUsers.KeyHolders(ctx)
}

func (h hubSSHHost) AddKey(ctx context.Context, c accountlink.CommandContext, user, line string) (string, bool, error) {
	key, added, err := h.s.modules.linuxUsers.AddHolderKey(ctx, user, line)
	if err != nil {
		return "", false, err
	}
	if added {
		h.s.auditHubKey(ctx, c, "system.user.sshkey.add", user,
			map[string]any{"fingerprint": key.Fingerprint, "type": key.Type, "comment": key.Comment, "command": c.ID})
	}
	return key.Fingerprint, added, nil
}

// RemoveKey spends the budget first, as the page's DELETE does behind
// s.destructive, whatever the outcome.
func (h hubSSHHost) RemoveKey(ctx context.Context, c accountlink.CommandContext, user, fingerprint string) (bool, error) {
	if err := h.s.hubSpend(c); err != nil {
		return false, err
	}
	removed, err := h.s.modules.linuxUsers.RevokeHolderKey(ctx, user, fingerprint)
	if err != nil {
		return false, err
	}
	if removed {
		h.s.auditHubKey(ctx, c, "system.user.sshkey.remove", user,
			map[string]any{"fingerprint": fingerprint, "command": c.ID})
	}
	return removed, nil
}

// auditHubKey records a key change the hub made, as the page's routes record
// one a person made.
func (s *Server) auditHubKey(ctx context.Context, c accountlink.CommandContext, action, user string, detail map[string]any) {
	if s.Audit == nil {
		return
	}
	s.Audit.Record(context.WithoutCancel(ctx), audit.Entry{
		Username: c.Actor, Actor: c.Actor, Action: action, Target: user,
		Method: "LINK", Status: 200, Success: true, Detail: audit.Detail(detail),
	})
}
