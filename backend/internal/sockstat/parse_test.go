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
