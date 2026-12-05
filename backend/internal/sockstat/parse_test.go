package sockstat

import (
	"fmt"
	"strings"
	"testing"
)

func TestParseLineReadsAConnection(t *testing.T) {
	line := `tcp   ESTAB 0 0 [::ffff:127.0.0.1]:47138 127.0.0.1:5440 users:(("just-dashboard",pid=42,fd=48)) timer:(keepalive,10sec,0) ino:254848566 sk:4e02fb cgroup:/system.slice/docker.scope <-> ts sack cubic rto:203 rtt:2.091/2.023 mss:36608 cwnd:10 bytes_sent:4113 bytes_acked:4114 bytes_received:4277 retrans:0/3 segs_out:47`
	r, kind := ParseLine(line)
	if kind != Socket || r.Protocol != "tcp" || r.LocalAddress != "127.0.0.1" || r.LocalPort != 47138 || r.RemotePort != 5440 {
		t.Fatalf("kind=%v row=%+v", kind, r)
	}
	if r.Inode != "254848566" || r.Cookie != "4e02fb" || !r.TCPInfo {
		t.Fatalf("identity=%+v", r)
	}
	if *r.Sent != 4113 || *r.Acked != 4114 || *r.Received != 4277 || *r.Retrans != 3 || r.Lost != nil {
		t.Fatalf("counters sent=%v acked=%v received=%v", *r.Sent, *r.Acked, *r.Received)
	}
	if len(r.Owners) != 1 || r.Owners[0] != (Owner{Name: "just-dashboard", PID: 42, FD: 48}) {
		t.Fatalf("owners=%+v", r.Owners)
	}
}

func TestParseLineKinds(t *testing.T) {
	for line, want := range map[string]Kind{
		"   ":                                    Blank,
		"State Recv-Q Send-Q":                    BadLine,
		"tcp LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*": Listening,
		"tcp ESTAB 0 0 not-an-address:1 127.0.0.1:2":      BadEndpoint,
		"udp ESTAB 0 0 127.0.0.1:53 127.0.0.1:5353 ino:1": Socket,
	} {
		if _, got := ParseLine(line); got != want {
			t.Errorf("%q: kind=%v want %v", line, got, want)
		}
	}
	r, _ := ParseLine("udp ESTAB 0 0 127.0.0.1:53 127.0.0.1:5353 bytes_received:9")
	if r.Received != nil || r.TCPInfo {
		t.Fatal("UDP carries no TCP counters")
	}
	r, _ = ParseLine("tcp ESTAB 0 0 127.0.0.1:1 127.0.0.1:2 bytes_received:x")
	if r.BadCounters != 1 || r.Received != nil {
		t.Fatalf("bad counter=%+v", r)
	}
}

func TestParseLineBoundsOwners(t *testing.T) {
	var users []string
	for i := 0; i < MaxOwners+3; i++ {
		users = append(users, fmt.Sprintf(`("php-fpm",pid=%d,fd=9)`, 1000+i))
	}
	r, _ := ParseLine("tcp ESTAB 0 0 127.0.0.1:1 127.0.0.1:2 users:(" + strings.Join(users, ",") + ")")
	if len(r.Owners) != MaxOwners || !r.MoreOwners {
		t.Fatalf("owners=%d more=%v", len(r.Owners), r.MoreOwners)
	}
}

// The forms ss prints that the process table and the socket history both
// meet on a real host: bracketed IPv6 with a device scope, an IPv4 address
// with one, a counter at the top of its range, and one past it.
func TestParseLineReadsIPv6AndCountersAtTheirLimits(t *testing.T) {
	r, kind := ParseLine(`tcp ESTAB 0 0 [fe80::1%eth0]:22 [2001:db8::9]:51234 users:(("sshd",pid=7,fd=4)) ino:12 sk:1f bytes_acked:18446744073709551615 bytes_received:1`)
	if kind != Socket || r.LocalAddress != "fe80::1" || r.LocalPort != 22 || r.RemoteAddress != "2001:db8::9" || r.RemotePort != 51234 {
		t.Fatalf("kind=%v row=%+v", kind, r)
	}
	if r.Acked == nil || *r.Acked != 18446744073709551615 || r.BadCounters != 0 {
		t.Fatalf("acked=%v bad=%d", r.Acked, r.BadCounters)
	}
	r, kind = ParseLine(`tcp ESTAB 0 0 192.0.2.1%eth0:443 198.51.100.7:40000 bytes_received:18446744073709551616`)
	if kind != Socket || r.LocalAddress != "192.0.2.1" || r.Received != nil || r.BadCounters != 1 {
		t.Fatalf("kind=%v row=%+v", kind, r)
	}
	// A port past 65535 is not an endpoint.
	if _, kind := ParseLine(`tcp ESTAB 0 0 192.0.2.1:70000 198.51.100.7:1`); kind != BadEndpoint {
		t.Fatalf("kind=%v", kind)
	}
}

// A socket bound to a device has the device after the bracket, as iproute2
// 6.1 prints an IPv6 link-local connection and Tailscale's sockets. Each
// read is as ss printed it, in both column layouts.
func TestParseLineReadsABracketedAddressWithItsDevice(t *testing.T) {
	line := `ESTAB      0      0      [fe80::1]%eth0:39969  [fe80::2]:56382 users:(("python3",pid=7,fd=11)) uid:1000 ino:266079486 sk:50c67b <-> ts sack cubic rtt:0.05/0.02 mss:1428 cwnd:10 bytes_acked:5001 bytes_received:9`
	for _, c := range []struct {
		read  func(string) (Row, Kind)
		netid string
	}{{ParseLine, "tcp "}, {ParseTCPLine, ""}} {
		r, kind := c.read(c.netid + line)
		if kind != Socket || r.LocalAddress != "fe80::1" || r.LocalPort != 39969 || r.RemoteAddress != "fe80::2" || r.RemotePort != 56382 {
			t.Fatalf("kind=%v row=%+v", kind, r)
		}
		if r.LocalEndpoint != "[fe80::1]%eth0:39969" || r.Acked == nil || *r.Acked != 5001 || len(r.Owners) != 1 {
			t.Fatalf("row=%+v", r)
		}
	}
	for text, want := range map[string]bool{
		"[2001:db8::1]%tailscale0:61420": true,
		"[::ffff:192.0.2.1]%lo:80":       true,
		"*%eth0:546":                     true,
		"[2001:db8::1]%eth0":             false,
		"[2001:db8::1]%eth0:x":           false,
		"[not-an-address]%eth0:1":        false,
	} {
		if _, _, ok := Endpoint(text); ok != want {
			t.Errorf("%q: ok=%v want %v", text, ok, want)
		}
	}
}

// A process names itself, and ss prints the name as it is, up to the first
// ")". Quotes, commas, an opening parenthesis, spaces and text that looks
// like another holder or a counter all stay inside the name.
func TestParseLineReadsHoldersWhateverTheyCallThemselves(t *testing.T) {
	line := `tcp ESTAB 0 0 192.0.2.1:443 198.51.100.7:40000 users:(("a",pid=1,fd=3",pid=4021,fd=7),("x (y",pid=4022,fd=8),("w bytes_acked:99",pid=4023,fd=9)) ino:12 sk:1f bytes_received:5`
	r, kind := ParseLine(line)
	if kind != Socket {
		t.Fatalf("kind=%v", kind)
	}
	want := []Owner{
		{Name: `a",pid=1,fd=3`, PID: 4021, FD: 7},
		{Name: "x (y", PID: 4022, FD: 8},
		{Name: "w bytes_acked:99", PID: 4023, FD: 9},
	}
	if len(r.Owners) != len(want) {
		t.Fatalf("owners=%+v", r.Owners)
	}
	for i := range want {
		if r.Owners[i] != want[i] {
			t.Errorf("owner %d=%+v want %+v", i, r.Owners[i], want[i])
		}
	}
	// The name's text is not the socket's: it has no acknowledged bytes.
	if r.Acked != nil || r.Received == nil || *r.Received != 5 || r.Inode != "12" {
		t.Fatalf("counters read from a name: %+v", r)
	}
	// A field that does not read as holders gives none rather than a guess.
	r, _ = ParseLine(`tcp ESTAB 0 0 192.0.2.1:443 198.51.100.7:40000 users:(("a",pid=x,fd=3)) ino:12 sk:1f`)
	if len(r.Owners) != 0 {
		t.Fatalf("owners=%+v from a malformed field", r.Owners)
	}
}

// The process table counts TCP_INFO's byte counters and nothing else: UDP
// lines would only spend its output cap on sockets it discards.
func TestArgsAskForTCPOnly(t *testing.T) {
	got := strings.Join(Args, " ")
	if got != "-H -n -t -i -e -p -O" {
		t.Fatalf("Args = %q", got)
	}
}

// ss prints its Netid column only when it lists more than one kind of
// socket, so `ss -t` (Args) starts each line at the state. The line is as
// iproute2 6.1 prints it.
func TestParseTCPLineReadsArgsOutput(t *testing.T) {
	line := `ESTAB      0      0                    127.0.0.1:5435                    127.0.0.1:37146 users:(("docker-proxy",pid=3449487,fd=3)) timer:(keepalive,578ms,0) ino:265909257 sk:509b93 cgroup:/system.slice/docker.service <-> ts sack cubic wscale:7,7 rto:210 rtt:9.1/16.2 mss:65483 cwnd:10 bytes_sent:325812 bytes_acked:325812 bytes_received:20263 segs_out:284`
	r, kind := ParseTCPLine(line)
	if kind != Socket || r.Protocol != "tcp" || r.State != "ESTAB" || r.LocalPort != 5435 || r.RemotePort != 37146 {
		t.Fatalf("kind=%v row=%+v", kind, r)
	}
	if r.Inode != "265909257" || r.Cookie != "509b93" || r.Acked == nil || *r.Acked != 325812 || r.Received == nil || *r.Received != 20263 {
		t.Fatalf("row=%+v", r)
	}
	if len(r.Owners) != 1 || r.Owners[0] != (Owner{Name: "docker-proxy", PID: 3449487, FD: 3}) {
		t.Fatalf("owners=%+v", r.Owners)
	}
	// The same line read as Netid-first output is not a row, and a Netid-first
	// line is not one of Args' rows.
	if _, kind := ParseLine(line); kind != BadLine {
		t.Fatalf("ParseLine kind=%v", kind)
	}
	if _, kind := ParseTCPLine("tcp " + line); kind != BadLine {
		t.Fatalf("ParseTCPLine of a Netid line kind=%v", kind)
	}
	for text, want := range map[string]Kind{
		"":                                       Blank,
		"LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*":     Listening,
		"FIN-WAIT-2 0 0 192.0.2.1:1 bad:2":       BadEndpoint,
		"E 0 0 *:1 *:2 ino:1":                    BadLine,
		"Recv-Q Send-Q Local Peer Process ":      BadLine,
		"CLOSE-WAIT 0 0 192.0.2.1:1 192.0.2.2:2": Socket,
	} {
		if _, got := ParseTCPLine(text); got != want {
			t.Errorf("%q: kind=%v want %v", text, got, want)
		}
	}
}

// ss prints a socket's cgroup path after its holders, and a user names the
// cgroups of their own delegated subtree. On a socket no process holds (one in
// flight over a unix socket, an orphan), a path that spells holders, an inode
// or a cookie must not be read as the socket's.
func TestParseLineReadsHoldersOnlyWhereSSPrintsThem(t *testing.T) {
	path := `/user.slice/user-1000.slice/user@1000.service/x users:(("sshd",pid=1,fd=3)) ino:4 sk:5`
	for _, c := range []struct {
		read  func(string) (Row, Kind)
		netid string
	}{{ParseLine, "tcp "}, {ParseTCPLine, ""}} {
		line := c.netid + `ESTAB 0 0 192.0.2.1:443 198.51.100.7:40000 timer:(keepalive,10sec,0) ino:12 sk:1f cgroup:` + path + ` <-> rtt:1 bytes_received:5`
		r, kind := c.read(line)
		if kind != Socket {
			t.Fatalf("kind=%v", kind)
		}
		if len(r.Owners) != 0 {
			t.Fatalf("holders read from a cgroup path: %+v", r.Owners)
		}
		if r.Inode != "12" || r.Cookie != "1f" {
			t.Fatalf("identity read from a cgroup path: inode=%q cookie=%q", r.Inode, r.Cookie)
		}
	}
}

// A process may put a newline in its name, and ss prints it as it is, which
// ends the line inside the name. The first part names no holder and carries
// nothing the name spells after it; the second is no row under either reader:
// a name is fifteen bytes at most, too few to spell a state and two
// endpoints before the holder's numbers follow it.
func TestParseLineSplitByANewlineInAName(t *testing.T) {
	line := "ESTAB 0 0 192.0.2.1:443 198.51.100.7:40000 users:((\"good\",pid=5,fd=3),(\" sk:a ino:7 rtt:1\n\",pid=6,fd=4)) ino:12 sk:1f bytes_acked:5"
	parts := strings.Split(line, "\n")
	r, kind := ParseTCPLine(parts[0])
	if kind != Socket || len(r.Owners) != 0 || r.Inode != "" || r.Cookie != "" || r.TCPInfo {
		t.Fatalf("first part kind=%v row=%+v", kind, r)
	}
	if _, kind := ParseTCPLine(parts[1]); kind != BadLine {
		t.Fatalf("second part kind=%v", kind)
	}
	// The most a fifteen-byte name can spell after its newline.
	forged := "E 0 0 *:1 *:2 " + `",pid=6,fd=4)) ino:12 sk:1f bytes_acked:5`
	if _, kind := ParseTCPLine(forged); kind != BadLine {
		t.Fatalf("forged kind=%v", kind)
	}
	if _, kind := ParseLine("tcp E 0 0 *:1 " + `",pid=6,fd=4)) ino:12`); kind == Socket {
		t.Fatal("forged Netid line read as a socket")
	}
}

// A counter ss printed but that does not read is neither the zero ss leaves
// out nor a figure, and says which it was.
func TestParseLineMarksAnUnreadableByteCounter(t *testing.T) {
	r, _ := ParseTCPLine("ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 bytes_acked:x bytes_received:18446744073709551616 bytes_sent:1")
	if !r.AckedBad || !r.ReceivedBad || r.Acked != nil || r.Received != nil || r.BadCounters != 2 {
		t.Fatalf("row=%+v", r)
	}
	r, _ = ParseTCPLine("ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 bytes_sent:x bytes_received:3")
	if r.AckedBad || r.ReceivedBad || r.BadCounters != 1 {
		t.Fatalf("row=%+v", r)
	}
}

// ss prints the cgroup path before the shutdown mark and TCP_INFO after it.
// A path that spells a counter ss left out because it was zero, one that does
// not parse, or a shutdown mark of its own is not the socket's TCP_INFO.
func TestParseLineReadsTCPInfoOnlyAfterTheShutdownMark(t *testing.T) {
	for _, path := range []string{
		`/user.slice/x bytes_acked:99 bytes_received:x rtt:1`,
		`/user.slice/x <-> bytes_acked:99 bytes_received:x rtt:1`,
	} {
		for _, c := range []struct {
			read  func(string) (Row, Kind)
			netid string
		}{{ParseLine, "tcp "}, {ParseTCPLine, ""}} {
			line := c.netid + `ESTAB 0 0 192.0.2.1:443 198.51.100.7:40000 ino:12 sk:1f cgroup:` + path + ` <-- ts sack cubic mss:1448 bytes_sent:4`
			r, kind := c.read(line)
			if kind != Socket || r.Inode != "12" || r.Cookie != "1f" {
				t.Fatalf("kind=%v row=%+v", kind, r)
			}
			if r.Acked != nil || r.Received != nil || r.AckedBad || r.ReceivedBad || r.BadCounters != 0 {
				t.Fatalf("%q: counters read from a cgroup path: %+v", path, r)
			}
			if !r.TCPInfo || r.Sent == nil || *r.Sent != 4 {
				t.Fatalf("%q: TCP_INFO after the mark not read: %+v", path, r)
			}
		}
	}
	// Without TCP_INFO after the mark, the path's rtt: does not say it is there.
	r, _ := ParseTCPLine(`ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 ino:12 sk:1f cgroup:/x rtt:1 bytes_acked:5 ---`)
	if r.TCPInfo || r.Acked != nil {
		t.Fatalf("row=%+v", r)
	}
	// Output without a mark is read as before.
	r, _ = ParseTCPLine(`ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 ino:12 sk:1f rtt:1 bytes_acked:5`)
	if !r.TCPInfo || r.Acked == nil || *r.Acked != 5 {
		t.Fatalf("row=%+v", r)
	}
}

// A row cut by a newline in a holder's name is joined back, so its holders,
// identity and counters are read as ss printed them; the name keeps its
// newline. Lines are as iproute2 6.1 prints them for a process that named
// itself so.
func TestTCPRowsJoinARowCutInsideAName(t *testing.T) {
	out := "ESTAB 0 0 192.0.2.1:443 198.51.100.7:40000 users:((\"good\",pid=5,fd=3),(\" sk:a rtt:1\n\",pid=6,fd=4)) ino:12 sk:1f <-> rtt:1 bytes_acked:5\n" +
		"ESTAB 0 0 192.0.2.1:52571 192.0.2.1:34192 users:((\"\n\nb c\",pid=7,fd=5)) uid:1000 ino:13 sk:20 <-> rtt:1 bytes_received:9\n" +
		"ESTAB 0 0 192.0.2.1:2 192.0.2.2:3 ino:14 sk:21 <-> rtt:1\n"
	rows := TCPRows(out)
	if len(rows) != 4 || rows[3] != "" {
		t.Fatalf("rows=%q", rows)
	}
	r, kind := ParseTCPLine(rows[0])
	want := []Owner{{Name: "good", PID: 5, FD: 3}, {Name: " sk:a rtt:1\n", PID: 6, FD: 4}}
	if kind != Socket || len(r.Owners) != 2 || r.Owners[0] != want[0] || r.Owners[1] != want[1] {
		t.Fatalf("kind=%v owners=%+v", kind, r.Owners)
	}
	if r.Inode != "12" || r.Cookie != "1f" || r.Acked == nil || *r.Acked != 5 {
		t.Fatalf("row=%+v", r)
	}
	r, _ = ParseTCPLine(rows[1])
	if len(r.Owners) != 1 || r.Owners[0] != (Owner{Name: "\n\nb c", PID: 7, FD: 5}) || r.Inode != "13" || r.Received == nil {
		t.Fatalf("row=%+v", r)
	}
	if r, _ := ParseTCPLine(rows[2]); r.Inode != "14" {
		t.Fatalf("the next row=%+v", r)
	}
}

// Only a cut inside a name is joined, and only while the name is shorter
// than the kernel keeps one: a row never takes in a line that is not its own.
func TestTCPRowsJoinNothingElse(t *testing.T) {
	next := "ESTAB 0 0 192.0.2.1:2 192.0.2.2:3 users:((\"b\",pid=9,fd=3)) ino:14 sk:21\n"
	for _, first := range []string{
		// A name already as long as a name can be.
		"ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 users:((\"fifteen-bytes!!",
		// Cut after the holders' field, or not in one.
		"ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 users:((\"a\",pid=1,fd=3)) cgroup:/x users:((\"",
		"ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 cgroup:/x users:((\"",
		"tcp ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 users:((\"",
		"LISTEN 0 4096 192.0.2.1:1 users:((\"",
	} {
		if rows := TCPRows(first + "\n" + next); len(rows) != 3 || rows[1]+"\n" != next {
			t.Errorf("%q: rows=%q", first, rows)
		}
	}
	// A row that ends inside a name with nothing after it stays as it is.
	if rows := TCPRows("ESTAB 0 0 192.0.2.1:1 192.0.2.2:2 users:((\"a"); len(rows) != 1 {
		t.Fatalf("rows=%q", rows)
	}
}
