// Package sockstat reads the host's sockets as `ss` prints them: one line per
// socket with its TCP_INFO counters and the processes holding a descriptor to
// it. It is shared by the opt-in socket history (netflows), which keeps its own
// attribution and storage rules, and by the process table (procs), which turns
// the counters into live per-process rates. Neither depends on the other being
// enabled.
package sockstat

import (
	"net/netip"
	"strconv"
	"strings"
)

// Owner is one descriptor holding a socket, as `ss -p` names it.
type Owner struct {
	Name    string
	PID, FD int
}

// Row is one socket line. Counters ss did not print stay nil: ss leaves a
// TCP_INFO field out when it is zero, and an old ss leaves it out always, so
// a nil counter is "not printed", which only the caller can interpret.
type Row struct {
	Protocol       string
	State          string
	LocalAddress   string
	LocalEndpoint  string
	LocalPort      int
	RemoteAddress  string
	RemoteEndpoint string
	RemotePort     int
	// Cookie is the kernel's socket cookie (`sk:`), unique for the boot, and
	// Inode the socket's inode (`ino:`). Together they survive inode reuse.
	Cookie string
	Inode  string
	// Sent is tcpi_bytes_sent (retransmissions included), Acked
	// tcpi_bytes_acked (what the peer confirmed) and Received
	// tcpi_bytes_received.
	Sent, Acked, Received *uint64
	Retrans, Lost         *uint64
	// TCPInfo says the line carried TCP_INFO at all (`-i`): a TCP socket in
	// a state the kernel keeps no TCP_INFO for prints none.
	TCPInfo bool
	// Owners are the descriptors holding the socket, at most MaxOwners;
	// MoreOwners says ss named more than that.
	Owners     []Owner
	MoreOwners bool
	// BadCounters counts counter fields that were present but unreadable.
	BadCounters int
}

// Kind is what a line turned out to be.
type Kind int

const (
	Socket      Kind = iota // a socket row
	Blank                   // nothing on the line
	BadLine                 // not an ss socket row
	Listening               // a listener, which has no peer and moves no bytes
	BadEndpoint             // an ss row whose addresses could not be read
)

// MaxOwners bounds the descriptors kept per socket. A listener's children
// can number in the hundreds; none of the callers needs more than this to
// decide whether the holders are one process, one workload, or neither.
const MaxOwners = 256

// maxOwnerName bounds a holder's name as kept. ss prints the process's
// command name, which the kernel caps at fifteen bytes; this is room to spare.
const maxOwnerName = 128

// Args is the fixed argv the process table runs: numeric, TCP only (the
// table counts TCP_INFO's byte counters, which UDP sockets do not carry, so
// asking for UDP would only spend the output cap on lines it discards),
// TCP_INFO, socket identity, owners, one line per socket. netflows runs its
// own argv, with -u for the UDP flows and -a for the listening and
// unconnected sockets it records.
var Args = []string{"-H", "-n", "-t", "-i", "-e", "-p", "-O"}

// ParseLine reads one line of `ss -H -n -t [-u] [-a] -i -e -p -O` output. The
// kind is decided in the order a caller enforcing a row cap needs: a header
// or listener is known before the endpoints are parsed, so a capped caller can
// stop before counting a malformed endpoint it would never have kept.
//
// The holders' field is cut out of the line before the rest is split into
// tokens: a process names itself, and a name with a space and
// "bytes_acked:99" in it would otherwise be read as the socket's counter.
func ParseLine(line string) (Row, Kind) {
	owners, more, line := cutOwners(line)
	f := strings.Fields(line)
	if len(f) == 0 {
		return Row{}, Blank
	}
	if len(f) < 6 || (f[0] != "tcp" && f[0] != "udp") {
		return Row{}, BadLine
	}
	if f[1] == "LISTEN" {
		return Row{}, Listening
	}
	local, lp, valid := Endpoint(f[4])
	if !valid {
		return Row{}, BadEndpoint
	}
	remote, rp, valid := Endpoint(f[5])
	if !valid {
		return Row{}, BadEndpoint
	}
	r := Row{Protocol: f[0], State: f[1], LocalAddress: local, LocalPort: lp, RemoteAddress: remote, RemotePort: rp}
	r.LocalEndpoint, r.RemoteEndpoint = clip(f[4], 256), clip(f[5], 256)
	if rp == 0 {
		r.RemoteAddress = ""
	}
	for _, tok := range f[6:] {
		key, value, ok := strings.Cut(tok, ":")
		if !ok {
			continue
		}
		switch key {
		case "ino":
			if _, err := strconv.ParseUint(value, 10, 64); err == nil && value != "0" {
				r.Inode = value
			}
		case "sk":
			if cookie, err := strconv.ParseUint(value, 16, 64); err == nil && cookie != 0 {
				r.Cookie = strconv.FormatUint(cookie, 16)
			}
		case "rtt", "cwnd", "mss":
			if r.Protocol == "tcp" {
				r.TCPInfo = true
			}
		case "bytes_sent", "bytes_acked", "bytes_received", "retrans", "lost":
			if r.Protocol != "tcp" {
				continue
			}
			r.TCPInfo = true
			if key == "retrans" {
				_, value, ok = strings.Cut(value, "/")
				if !ok {
					continue
				}
			}
			n, err := strconv.ParseUint(value, 10, 64)
			if err != nil {
				r.BadCounters++
				continue
			}
			switch key {
			case "bytes_sent":
				r.Sent = &n
			case "bytes_acked":
				r.Acked = &n
			case "bytes_received":
				r.Received = &n
			case "retrans":
				r.Retrans = &n
			case "lost":
				r.Lost = &n
			}
		}
	}
	r.Owners, r.MoreOwners = owners, more
	return r, Socket
}

// cutOwners reads the holders ss prints as
//
//	users:(("nginx",pid=812,fd=6),("nginx",pid=813,fd=6))
//
// and returns the line without that field. A name is what the process set
// for itself, read by ss up to the first ")" of /proc/<pid>/stat, so it may
// hold quotes, commas, parentheses that open and spaces, but never ")". Each
// holder therefore ends at the first ")" after its `("`, and within it the
// last `",pid=` separates the name from the numbers, whatever the name
// spells: a process named `x",pid=1,fd=3` is still its own PID's holder.
// A field that does not read this way yields no holders, never a guessed one.
func cutOwners(line string) ([]Owner, bool, string) {
	start := strings.Index(line, "users:((")
	if start < 0 {
		return nil, false, line
	}
	var owners []Owner
	more := false
	i := start + len("users:(")
	for {
		if !strings.HasPrefix(line[i:], `("`) {
			return nil, false, line
		}
		end := strings.IndexByte(line[i:], ')')
		if end < 0 {
			return nil, false, line
		}
		entry := line[i+2 : i+end]
		sep := strings.LastIndex(entry, `",pid=`)
		if sep < 0 {
			return nil, false, line
		}
		pidText, fdText, ok := strings.Cut(entry[sep+len(`",pid=`):], ",fd=")
		pid, err1 := strconv.Atoi(pidText)
		fd, err2 := strconv.Atoi(fdText)
		if !ok || err1 != nil || err2 != nil || pid <= 0 || fd < 0 {
			return nil, false, line
		}
		if len(owners) == MaxOwners {
			more = true
		} else {
			owners = append(owners, Owner{Name: clip(entry[:sep], maxOwnerName), PID: pid, FD: fd})
		}
		i += end + 1
		switch {
		case strings.HasPrefix(line[i:], ","):
			i++
		case strings.HasPrefix(line[i:], ")"):
			return owners, more, line[:start] + line[i+1:]
		default:
			return nil, false, line
		}
	}
}

// Endpoint splits an ss address into host and port. A wildcard host is
// empty and a wildcard port zero.
func Endpoint(s string) (string, int, bool) {
	host, port, ok := strings.Cut(s, "]:")
	if ok {
		host = strings.TrimPrefix(host, "[")
	} else {
		i := strings.LastIndexByte(s, ':')
		if i < 0 {
			return "", 0, false
		}
		host, port = s[:i], s[i+1:]
	}
	if host == "*" {
		host = ""
	} else {
		// ss also displays device scopes on IPv4 addresses. Peers remain
		// namespace-scoped evidence; this is not a route lookup.
		host, _, _ = strings.Cut(host, "%")
		addr, err := netip.ParseAddr(host)
		if err != nil {
			return "", 0, false
		}
		host = addr.Unmap().String()
	}
	if port == "*" {
		return host, 0, true
	}
	p, err := strconv.Atoi(port)
	return host, p, err == nil && p >= 0 && p <= 65535
}

func clip(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}
