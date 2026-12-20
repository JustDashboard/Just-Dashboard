package api

import (
	"context"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/sysinfo"
)

func TestSystemStreamsShareOnlyMatchingCadences(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var streams systemStreams
		count := func() collectSystem {
			var reads uint64
			return func(context.Context) (*sysinfo.Snapshot, error) {
				reads++
				return &sysinfo.Snapshot{Uptime: reads}, nil
			}
		}
		a, leaveA := streams.subscribe(time.Second, count())
		defer leaveA()
		b, leaveB := streams.subscribe(time.Second, count())
		defer leaveB()
		c, leaveC := streams.subscribe(2*time.Second, count())
		defer leaveC()
		synctest.Wait()
		if len(a)+len(b)+len(c) != 0 {
			t.Fatal("a priming read leaked to a socket")
		}
		time.Sleep(time.Second)
		synctest.Wait()
		first := <-a
		if first.snapshot.Uptime != 2 || first.snapshot != (<-b).snapshot || len(c) != 0 {
			t.Fatal("different cadences mixed or matching sockets sampled independently")
		}
		time.Sleep(2 * time.Second)
		synctest.Wait()
		if (<-a).snapshot.Uptime != 4 || (<-c).snapshot.Uptime != 2 {
			t.Fatal("a slow reader held up sampling or received an old frame")
		}
		leaveA()
		time.Sleep(time.Second)
		synctest.Wait()
		if (<-b).snapshot.Uptime != 5 {
			t.Fatal("closing one socket interrupted the other")
		}
		leaveB()
		d, leaveD := streams.subscribe(time.Second, count())
		defer leaveD()
		time.Sleep(time.Second)
		synctest.Wait()
		if (<-d).snapshot.Uptime != 2 {
			t.Fatal("the old collector survived its last subscriber")
		}
	})
}

func TestSystemStreamsSampleOnceForFiveDashboards(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var streams systemStreams
		var calls atomic.Int32
		collect := func(context.Context) (*sysinfo.Snapshot, error) {
			calls.Add(1)
			return &sysinfo.Snapshot{TS: time.Now()}, nil
		}
		var tabs [5]<-chan systemFrame
		for i := range tabs {
			frames, leave := streams.subscribe(2*time.Second, collect)
			defer leave()
			tabs[i] = frames
		}
		synctest.Wait()
		for range 30 {
			time.Sleep(2 * time.Second)
			synctest.Wait()
			for _, frames := range tabs {
				if len(frames) != 1 || !(<-frames).snapshot.TS.Equal(time.Now()) {
					t.Fatal("a dashboard missed its tick")
				}
			}
		}
		if got := calls.Load(); got != 31 {
			t.Fatalf("got %d samples, want one priming read and 30 live readings", got)
		}
	})
}
