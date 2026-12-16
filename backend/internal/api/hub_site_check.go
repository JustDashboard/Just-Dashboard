package api

import (
	"net"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hublink"
)

// The public site's network is separate from the pinned tailnet connection
// to the hub. Only hublink's checked numeric addresses reach the dialer.
type hubSiteCheckHost struct {
	*net.Resolver
	net.Dialer
}

func newHubSiteCheckHost() hublink.SiteCheckHost {
	return &hubSiteCheckHost{Resolver: net.DefaultResolver}
}
