package netflows

import (
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/sockstat"
)

// SS uses -O: every native row and its optional TCP_INFO fields stay together.
// Missing fields remain nil, including fields ss suppresses when zero. The line
// grammar is sockstat's, shared with the process table; what counts as
// malformed, capped or shared here is this collector's own rule.
func parseSS(out string, cap int) Source {
	s := Source{Status: "observed", Values: []Socket{}}
	for _, line := range strings.Split(out, "\n") {
		r, kind := sockstat.ParseLine(line)
		switch kind {
		case sockstat.Blank, sockstat.Listening:
			continue
		case sockstat.BadLine:
			s.Malformed++
			continue
		}
		if len(s.Values) >= cap {
			s.Truncated = true
			break
		}
		if kind == sockstat.BadEndpoint {
			s.Malformed++
			continue
		}
		sk := Socket{Protocol: r.Protocol, State: r.State, LocalAddress: r.LocalAddress, LocalPort: r.LocalPort, RemoteAddress: r.RemoteAddress, RemotePort: r.RemotePort, Cookie: r.Cookie, Inode: r.Inode, Tx: r.Sent, Rx: r.Received, Retrans: r.Retrans, Lost: r.Lost, Owner: Owner{Status: "unknown", Reason: "No revalidated descriptor owner is available."}}
		sk.LocalEndpoint, sk.RemoteEndpoint = r.LocalEndpoint, r.RemoteEndpoint
		if sk.Protocol == "udp" && (sk.RemoteAddress == "" || sk.RemotePort == 0) {
			s.UnconnectedUDP++
		}
		s.Malformed += r.BadCounters
		if sk.Cookie == "" || sk.Inode == "" {
			s.IdentityUnavailable++
		}
		if len(r.Owners) > 4 || r.MoreOwners {
			sk.Owner.Status, sk.Owner.Reason = "shared", "More than four descriptor owners exceed attribution coverage."
		} else {
			for _, o := range r.Owners {
				sk.owners = append(sk.owners, socketOwner{Name: o.Name, PID: o.PID, FD: o.FD})
			}
		}
		s.Values = append(s.Values, sk)
	}
	s.Sockets = len(s.Values)
	if s.Truncated || s.Malformed > 0 || s.IdentityUnavailable > 0 {
		s.Status = "partial"
	}
	return s
}
