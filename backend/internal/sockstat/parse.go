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
	"unicode"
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
	// AckedBad and ReceivedBad say bytes_acked or bytes_received was one:
	// printed, so not the zero ss leaves out, and not a figure either.
	BadCounters           int
	AckedBad, ReceivedBad bool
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
// TCP_INFO, socket identity, owners, one line per socket. ss prints its Netid
// column only when it lists more than one kind of socket, so these lines
// start at the state: ParseTCPLine reads them. netflows runs its own argv,
// with -u for the UDP flows and -a for the listening and unconnected sockets
// it records, and reads it with ParseLine.
var Args = []string{"-H", "-n", "-t", "-i", "-e", "-p", "-O"}

// tcpStates are the states ss names a TCP socket by. A line of Args' output
// starts with one; anything else is not one of its rows.
var tcpStates = map[string]bool{
	"ESTAB": true, "SYN-SENT": true, "SYN-RECV": true, "FIN-WAIT-1": true, "FIN-WAIT-2": true,
	"TIME-WAIT": true, "UNCONN": true, "CLOSE-WAIT": true, "LAST-ACK": true, "LISTEN": true,
	"CLOSING": true, "UNKNOWN": true,
}

// shutdownStates are the four ways ss prints which directions of a socket
// are shut down (" %c-%c": '<' or '-', then '>' or '-').
var shutdownStates = map[string]bool{"<->": true, "<--": true, "-->": true, "---": true}

// ParseLine reads one line of `ss -H -n -t -u [-a] -i -e -p -O` output, whose
// first column is the Netid. The kind is decided in the order a caller
// enforcing a row cap needs: a header or listener is known before the
// endpoints are parsed, so a capped caller can stop before counting a
// malformed endpoint it would never have kept.
func ParseLine(line string) (Row, Kind) { return parse(line, "") }

// ParseTCPLine reads one line of Args' output: TCP only, so ss leaves the
// Netid column out and the line starts at the state.
func ParseTCPLine(line string) (Row, Kind) { return parse(line, "tcp") }

// parse reads the columns, then the holders, then the rest. ss prints the
// holders' field right after the peer's address, so it is read there and
// nowhere else: later on the line ss prints the socket's cgroup path, which
// whoever may create a cgroup names (a user's own delegated subtree
// included), and on a socket no process holds a path spelling
// `users:((…))` must not name holders. The field is cut out before the rest
// is split into tokens, because a process names itself too, and a name with
// a space and "bytes_acked:99" in it would otherwise be read as the
// socket's counter.
func parse(line, protocol string) (Row, Kind) {
	columns := 6
	if protocol != "" {
		columns = 5
	}
	f, rest := leadingFields(line, columns)
	if len(f) == 0 {
		return Row{}, Blank
	}
	if protocol != "" {
		if !tcpStates[f[0]] {
			return Row{}, BadLine
		}
		f = append([]string{protocol}, f...)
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
	r.Owners, r.MoreOwners, rest = cutOwners(rest)
	tokens := strings.Fields(rest)
	// ss prints the socket's shutdown state (<->, <--, -->, ---) after the
	// cgroup path and before TCP_INFO, every field of which the kernel
	// writes. Where it is printed, TCP_INFO is read only after the last one,
	// so a path cannot spell a counter ss left out because it was zero, or
	// mark one unreadable. A socket without one (no -e) has no path either.
	info := 0
	for i := len(tokens) - 1; i >= 0; i-- {
		if shutdownStates[tokens[i]] {
			info = i + 1
			break
		}
	}
	// ss prints the inode and cookie before the cgroup path; one the path
	// spells after them is not the socket's.
	inodeRead, cookieRead := false, false
	for i, tok := range tokens {
		key, value, ok := strings.Cut(tok, ":")
		if !ok {
			continue
		}
		if i < info && key != "ino" && key != "sk" {
			continue
		}
		switch key {
		case "ino":
			if inodeRead {
				continue
			}
			inodeRead = true
			if _, err := strconv.ParseUint(value, 10, 64); err == nil && value != "0" {
				r.Inode = value
			}
		case "sk":
			if cookieRead {
				continue
			}
			cookieRead = true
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
				switch key {
				case "bytes_acked":
					r.AckedBad = true
				case "bytes_received":
					r.ReceivedBad = true
				}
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
	return r, Socket
}

// maxComm is the longest name a process has: the kernel keeps fifteen bytes
// of it (TASK_COMM_LEN less its NUL), and ss prints them as they are.
const maxComm = 15

// TCPRows splits Args' output into its rows. A process may put a newline in
// its name, and ss prints the name as it is, which cuts that row inside its
// holders' field: read line by line, the row would name nobody and the
// process would hide its own connections. Such a row is joined back with the
// lines that carry the rest of it. Only a cut inside a holder's name is
// joined, and only while that name is shorter than a name can be, so a row
// never takes in a line that is not its own.
func TCPRows(out string) []string {
	lines := strings.Split(out, "\n")
	rows := make([]string, 0, len(lines))
	for i := 0; i < len(lines); i++ {
		row := lines[i]
		f, rest := leadingFields(row, 5)
		field := strings.TrimLeftFunc(rest, unicode.IsSpace)
		if len(f) == 5 && tcpStates[f[0]] && strings.HasPrefix(field, "users:((") {
			at := openHolder(row, len(row)-len(field)+len("users:("))
			for at >= 0 && i+1 < len(lines) && len(row)-at-len(`("`) < maxComm {
				i++
				row += "\n" + lines[i]
				at = openHolder(row, at)
			}
		}
		rows = append(rows, row)
	}
	return rows
}

// openHolder walks the holders' entries of row from i, where one starts, and
// returns where the one the row ends inside starts, or -1 when the row does
// not end inside one. An entry ends at its first ")" (cutOwners).
func openHolder(row string, i int) int {
	for {
		if !strings.HasPrefix(row[i:], `("`) {
			return -1
		}
		end := strings.IndexByte(row[i:], ')')
		if end < 0 {
			return i
		}
		i += end + 1
		if !strings.HasPrefix(row[i:], ",") {
			return -1
		}
		i++
	}
}

// leadingFields splits off the first n whitespace-separated fields of s, as
// strings.Fields would, and returns them with what follows the last one.
func leadingFields(s string, n int) ([]string, string) {
	f := make([]string, 0, n)
	for len(f) < n {
		s = strings.TrimLeftFunc(s, unicode.IsSpace)
		if s == "" {
			break
		}
		end := strings.IndexFunc(s, unicode.IsSpace)
		if end < 0 {
			end = len(s)
		}
		f = append(f, s[:end])
		s = s[end:]
	}
	return f, s
}

// cutOwners reads the holders ss prints, when they open rest, as
//
//	users:(("nginx",pid=812,fd=6),("nginx",pid=813,fd=6))
//
// and returns what follows them. A name is what the process set for itself,
// read by ss up to the first ")" of /proc/<pid>/stat, so it may hold quotes,
// commas, parentheses that open and spaces, but never ")". Each holder
// therefore ends at the first ")" after its `("`, and within it the last
// `",pid=` separates the name from the numbers, whatever the name spells: a
// process named `x",pid=1,fd=3` is still its own PID's holder.
//
// A field that does not read this way yields no holders, never a guessed one,
// and nothing after it is read: the one way ss prints such a field is a name
// with a newline in it (the kernel allows one, and ss prints the name as it
// is), which ends the line inside the name, so the rest of it is the name's
// text and not ss's.
func cutOwners(rest string) ([]Owner, bool, string) {
	field := strings.TrimLeftFunc(rest, unicode.IsSpace)
	if !strings.HasPrefix(field, "users:((") {
		return nil, false, rest
	}
	var owners []Owner
	more := false
	i := len("users:(")
	for {
		if !strings.HasPrefix(field[i:], `("`) {
			return nil, false, ""
		}
		end := strings.IndexByte(field[i:], ')')
		if end < 0 {
			return nil, false, ""
		}
		entry := field[i+2 : i+end]
		sep := strings.LastIndex(entry, `",pid=`)
		if sep < 0 {
			return nil, false, ""
		}
		pidText, fdText, ok := strings.Cut(entry[sep+len(`",pid=`):], ",fd=")
		pid, err1 := strconv.Atoi(pidText)
		fd, err2 := strconv.Atoi(fdText)
		if !ok || err1 != nil || err2 != nil || pid <= 0 || fd < 0 {
			return nil, false, ""
		}
		if len(owners) == MaxOwners {
			more = true
		} else {
			owners = append(owners, Owner{Name: clip(entry[:sep], maxOwnerName), PID: pid, FD: fd})
		}
		i += end + 1
		switch {
		case strings.HasPrefix(field[i:], ","):
			i++
		case strings.HasPrefix(field[i:], ")"):
			return owners, more, field[i+1:]
		default:
			return nil, false, ""
		}
	}
}

// Endpoint splits an ss address into host and port. A wildcard host is
// empty and a wildcard port zero.
func Endpoint(s string) (string, int, bool) {
	host, port, ok := strings.Cut(s, "]:")
	if !ok {
		// A socket bound to a device (SO_BINDTODEVICE: Tailscale's, a VRF's,
		// an IPv6 link-local connection's) has the device after the
		// bracket: [fe80::1]%eth0:22. A device name holds no ":".
		if h, scoped, found := strings.Cut(s, "]%"); found {
			if i := strings.LastIndexByte(scoped, ':'); i >= 0 {
				host, port, ok = h, scoped[i+1:], true
			}
		}
	}
	if ok {
		host = strings.TrimPrefix(host, "[")
	} else {
		i := strings.LastIndexByte(s, ':')
		if i < 0 {
			return "", 0, false
		}
		host, port = s[:i], s[i+1:]
	}
	// ss also displays device scopes on IPv4 addresses and on the wildcard
	// (*%eth0:546). Peers remain namespace-scoped evidence; this is not a
	// route lookup.
	host, _, _ = strings.Cut(host, "%")
	if host == "*" {
		host = ""
	} else {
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
