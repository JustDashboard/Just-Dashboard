package vms

import (
	"context"
	"net"
	"sync"
)

// OpenDisplay is a console for a single libvirt domain. Neither SSH
// settings nor a browser-selected endpoint can reach the graphics helper.
func (s *Service) OpenDisplay(ctx context.Context, name, id string, conn Connection) (net.Conn, error) {
	if name != "libvirt" {
		return nil, errUnsupported
	}
	if !libvirtDisplayID(id) || conn.Key != nil || conn.Address != "" || conn.User != "" {
		return nil, errInvalid
	}
	if conn.TargetToken == "" {
		return nil, errConflict
	}
	if s.lifetime.Err() != nil || ctx.Err() != nil {
		return nil, errSession
	}
	p, err := s.provider(name)
	if err != nil {
		return nil, err
	}
	ctx, release, err := s.reserveConsole(ctx)
	if err != nil {
		return nil, err
	}
	opened := false
	defer func() {
		if !opened {
			release()
		}
	}()
	m, err := p.readFresh(ctx, s.host, id)
	if err != nil {
		return nil, err
	}
	if m.ID != id || m.TargetToken != conn.TargetToken || m.State != "running" {
		return nil, errConflict
	}
	if m.Display != "vnc" || p.info().Observations {
		return nil, errUnsupported
	}
	if !conn.allowed(ctx) || ctx.Err() != nil || s.lifetime.Err() != nil {
		return nil, errSession
	}
	socket, err := openLibvirtDisplay(ctx, s.host, m.ID)
	if err != nil {
		return nil, err
	}
	// The guest lookup and libvirt handoff can each outlast a grant.
	if !conn.allowed(ctx) || ctx.Err() != nil || s.lifetime.Err() != nil {
		_ = socket.Close()
		return nil, errSession
	}
	display := &displayConn{Conn: socket, release: release}
	opened = true
	context.AfterFunc(ctx, func() { _ = display.Close() })
	return display, nil
}

type displayConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *displayConn) Close() error {
	var err error
	c.once.Do(func() {
		err = c.Conn.Close()
		c.release()
	})
	return err
}
