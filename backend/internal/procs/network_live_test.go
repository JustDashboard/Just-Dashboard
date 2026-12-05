package procs

import (
	"context"
	"io"
	"net"
	"os"
	"syscall"
	"testing"
	"time"
)

// TestLiveNetworkRateAppears is a read-only check on a real host: it moves
// bytes over loopback inside this test process and expects the table to
// show them on the process's own row. It needs root (ss -p and the host's
// network namespace) and runs only when JD_PROCS_NET_LIVE=1.
func TestLiveNetworkRateAppears(t *testing.T) {
	if os.Getenv("JD_PROCS_NET_LIVE") != "1" {
		t.Skip("set JD_PROCS_NET_LIVE=1 and run as root to read the host's sockets")
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		conn, err := ln.Accept()
		if err == nil {
			_, _ = io.Copy(io.Discard, conn)
		}
	}()
	conn, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		chunk := make([]byte, 64<<10)
		for {
			select {
			case <-stop:
				return
			default:
			}
			_, _ = conn.Write(chunk)
			time.Sleep(10 * time.Millisecond)
		}
	}()
	table := NewTable()
	self := int32(os.Getpid())
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		start := time.Now()
		rows, err := table.Snapshot(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		took := time.Since(start)
		list := Select(rows, ListOptions{Order: ByNetwork})
		cov := list.NetCoverage
		t.Logf("scan %s, %d processes, coverage %+v", took, len(rows), cov)
		for _, row := range rows {
			if row.PID == self && row.NetReady && row.NetSendRate > 0 && row.NetRecvRate > 0 {
				t.Logf("this process: received %d B/s, sent %d B/s", row.NetRecvRate, row.NetSendRate)
				for _, g := range list.Groups {
					if g.NetReady {
						t.Logf("workload %s: received %d B/s, sent %d B/s (%s)", g.Key, g.NetRecvRate, g.NetSendRate, g.NetSource)
					}
				}
				return
			}
		}
		time.Sleep(2 * time.Second)
	}
	t.Fatal("the loopback transfer never appeared as a measured rate")
}

// TestLiveNetworkCost reports what the network reading adds to a scan on a
// real host: the scan's wall time with and without it, and the CPU the ss
// child takes. Read-only; root; JD_PROCS_NET_LIVE=1.
func TestLiveNetworkCost(t *testing.T) {
	if os.Getenv("JD_PROCS_NET_LIVE") != "1" {
		t.Skip("set JD_PROCS_NET_LIVE=1 and run as root to read the host's sockets")
	}
	const scans = 8
	measure := func(table *Table) (time.Duration, time.Duration) {
		var before, after syscall.Rusage
		_ = syscall.Getrusage(syscall.RUSAGE_CHILDREN, &before)
		var wall time.Duration
		for i := 0; i < scans; i++ {
			start := time.Now()
			if _, err := table.Snapshot(t.Context()); err != nil {
				t.Fatal(err)
			}
			wall += time.Since(start)
			// Let a read the scan did not wait for finish, and pass the
			// reuse window so every scan starts one.
			time.Sleep(netReuse + 200*time.Millisecond)
		}
		_ = syscall.Getrusage(syscall.RUSAGE_CHILDREN, &after)
		cpu := time.Duration(after.Utime.Nano()+after.Stime.Nano()-before.Utime.Nano()-before.Stime.Nano()) * time.Nanosecond
		return wall / scans, cpu / scans
	}
	off := NewTable()
	off.net.read = func(context.Context) (string, bool, string, error) { return "", false, "", errNamespaceUnreadable }
	// Alternate, so a change in the machine's load lands on both.
	var offWall, onWall, onCPU time.Duration
	for round := 0; round < 2; round++ {
		w, c := measure(NewTable())
		onWall, onCPU = onWall+w/2, onCPU+c/2
		w, _ = measure(off)
		offWall += w / 2
	}
	t.Logf("scan wall time without network %s, with %s; ss child CPU per reading %s", offWall, onWall, onCPU)
}
