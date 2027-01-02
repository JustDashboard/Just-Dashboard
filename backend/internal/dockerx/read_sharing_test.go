package dockerx

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/docker/docker/client"
)

func readFixture(t *testing.T) (*Client, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	var lists, inspections atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v1.47/containers/json":
			lists.Add(1)
			fmt.Fprint(w, `[{"Id":"db","Names":["/db"],"Image":"postgres:16","State":"running"}]`)
		case "/v1.47/containers/db/json":
			inspections.Add(1)
			fmt.Fprint(w, `{"Id":"db","Name":"/db","Config":{},"State":{"StartedAt":"2026-09-01T00:00:00Z"},"HostConfig":{}}`)
		case "/v1.47/containers/db/stats":
			fmt.Fprint(w, `{"read":"2026-09-27T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":100},"system_cpu_usage":1000,"online_cpus":4}}`)
		case "/v1.47/info":
			fmt.Fprint(w, `{"MemTotal":8589934592,"NCPU":4}`)
		case "/v1.47/system/df":
			fmt.Fprint(w, `{"Containers":[]}`)
		default:
			t.Errorf("unexpected daemon request: %s", r.URL)
			w.WriteHeader(404)
		}
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	owner := &Client{cli: api}
	t.Cleanup(func() { _ = owner.Close() })
	return owner, &lists, &inspections
}

func TestRequestSnapshotSharesDiscoveryAndStartsFreshNextRequest(t *testing.T) {
	c, lists, inspections := readFixture(t)
	ctx := c.WithReadSnapshot(t.Context())
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			items, err := c.ListContainers(ctx, false)
			if err != nil || len(items) != 1 {
				t.Errorf("list: %v, %v", items, err)
				return
			}
			detail, err := c.Inspect(ctx, items[0].ID)
			if err != nil || detail.Name != "db" {
				t.Errorf("inspect: %v, %v", detail, err)
			}
		})
	}
	wg.Wait()
	if lists.Load() != 1 || inspections.Load() != 1 {
		t.Fatalf("lists=%d, inspections=%d", lists.Load(), inspections.Load())
	}
	if _, err := c.ListContainers(c.WithReadSnapshot(t.Context()), false); err != nil {
		t.Fatal(err)
	}
	if lists.Load() != 2 || inspections.Load() != 2 {
		t.Fatal("a new request reused stale discovery")
	}
	ctx, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := c.ListContainers(ctx, false); err == nil {
		t.Fatal("canceled reader ignored cancellation")
	}
}

func TestContainerViewersShareCollectionAndReleaseIt(t *testing.T) {
	c, lists, inspections := readFixture(t)
	var cancels []func()
	for range 5 {
		updates, cancel := c.SubscribeContainers()
		cancels = append(cancels, cancel)
		defer cancel()
		for _, kind := range []string{"containers", "stats"} {
			select {
			case update := <-updates:
				if update.Err != nil || update.Kind != kind {
					t.Fatalf("update: %+v", update)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("stream did not deliver")
			}
		}
	}
	if lists.Load() != 1 || inspections.Load() != 1 {
		t.Fatalf("five viewers collected %d inventories / %d inspections", lists.Load(), inspections.Load())
	}
	for _, cancel := range cancels {
		cancel()
	}
	c.feedMu.Lock()
	active := c.feed != nil
	c.feedMu.Unlock()
	if active {
		t.Fatal("sampler retained with no viewers")
	}
	updates, cancel := c.SubscribeContainers()
	defer cancel()
	select {
	case <-updates:
	case <-time.After(5 * time.Second):
		t.Fatal("replacement stream did not start")
	}
	if lists.Load() != 2 {
		t.Fatal("replacement stream replayed a previous visit")
	}
}

func TestInventorySharesOnlyOverlappingDisplayReads(t *testing.T) {
	var lists, inspections atomic.Int32
	entered, hold := make(chan struct{}), make(chan struct{})
	release := sync.OnceFunc(func() { close(hold) })
	defer release()
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1.47/containers/json":
			lists.Add(1)
			fmt.Fprint(w, `[{"Id":"db","Names":["/db"],"Image":"postgres:16","State":"running"}]`)
		case "/v1.47/containers/db/json":
			if inspections.Add(1) == 1 {
				close(entered)
				select {
				case <-hold:
				case <-r.Context().Done():
					return
				}
			}
			fmt.Fprint(w, `{"Id":"db","Config":{},"State":{"Health":{"Status":"healthy"}},"HostConfig":{}}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	ctx := cacheTestContext(t)
	first, cancel := context.WithCancel(ctx)
	defer cancel()
	left := make(chan error, 1)
	go func() {
		_, err := c.ListContainers(c.WithInventorySnapshot(ReadToShow(first, true)), true)
		left <- err
	}()
	awaitCacheSignal(t, entered)
	other := make(chan []Container, 1)
	go func() {
		list, err := c.sharedInventory(ctx)
		if err != nil {
			t.Errorf("feed: %v", err)
		}
		other <- list
	}()
	for {
		c.inventoryMu.Lock()
		joined := c.inventory != nil && c.inventory.readers == 2
		c.inventoryMu.Unlock()
		if joined {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("second display reader did not join")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	if err := <-left; err != context.Canceled {
		t.Fatalf("leaving reader: %v", err)
	}
	// A mutation precondition must run independently even during an inventory.
	if _, err := c.ListContainers(ctx, true); err != nil || lists.Load() != 2 || inspections.Load() != 2 {
		t.Fatalf("fresh read: err=%v lists=%d inspections=%d", err, lists.Load(), inspections.Load())
	}
	release()
	if got := <-other; len(got) != 1 || got[0].Health != "healthy" {
		t.Fatalf("feed lost the shared result: %+v", got)
	}
	if _, err := c.ListContainers(c.WithInventorySnapshot(ctx), true); err != nil || lists.Load() != 3 || inspections.Load() != 3 {
		t.Fatalf("later visitor: err=%v lists=%d inspections=%d", err, lists.Load(), inspections.Load())
	}
}

func TestBackupVolumeUsersShareTheStackInventoryWithoutDiskUsage(t *testing.T) {
	var lists, inspections atomic.Int32
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1.47/volumes":
			fmt.Fprint(w, `{"Volumes":[{"Name":"data","Driver":"local","Mountpoint":"/var/lib/docker/volumes/data/_data"}]}`)
		case "/v1.47/containers/json":
			lists.Add(1)
			fmt.Fprint(w, `[{"Id":"db","Names":["/db"],"State":"running","Image":"postgres:16","Labels":{"com.docker.compose.project":"shop"},"Mounts":[{"Type":"volume","Name":"data","Destination":"/db"}]}]`)
		case "/v1.47/containers/db/json":
			inspections.Add(1)
			fmt.Fprint(w, `{"Id":"db","Config":{},"State":{},"HostConfig":{}}`)
		default:
			t.Errorf("coverage asked for %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	ctx := c.WithInventorySnapshot(cacheTestContext(t))
	vols, err := c.BackupVolumes(ctx)
	if err != nil || len(vols) != 1 || len(vols[0].UsedBy) != 1 || vols[0].UsedBy[0].Name != "db" || vols[0].UsersUnread {
		t.Fatalf("volume users: %+v, %v", vols, err)
	}
	stacks, err := c.ListStacks(ctx, nil)
	if err != nil || len(stacks) != 1 || stacks[0].Name != "shop" || lists.Load() != 1 || inspections.Load() != 1 {
		t.Fatalf("stacks=%+v err=%v lists=%d inspections=%d", stacks, err, lists.Load(), inspections.Load())
	}
}

func TestInventoryLimitsConcurrentInspectionsAndKeepsListOrder(t *testing.T) {
	var active, calls atomic.Int32
	gate := make(chan struct{})
	release := sync.OnceFunc(func() { close(gate) })
	defer release()
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1.47/containers/json" {
			fmt.Fprint(w, "[")
			for i := 8; i > 0; i-- {
				if i != 8 {
					fmt.Fprint(w, ",")
				}
				fmt.Fprintf(w, `{"Id":"%d","Names":["/app%d"],"Image":"app:1","State":"running"}`, i, i)
			}
			fmt.Fprint(w, "]")
			return
		}
		calls.Add(1)
		n := active.Add(1)
		defer active.Add(-1)
		if n > 4 {
			t.Errorf("%d simultaneous inspections", n)
		}
		if n == 4 {
			release()
		}
		select {
		case <-gate:
		case <-r.Context().Done():
			return
		}
		fmt.Fprint(w, `{"State":{"Health":{"Status":"healthy"}},"Config":{},"HostConfig":{}}`)
	})
	list, err := c.sharedInventory(cacheTestContext(t))
	if err != nil || len(list) != 8 || calls.Load() != 8 {
		t.Fatalf("inventory=%d calls=%d err=%v", len(list), calls.Load(), err)
	}
	for i, row := range list {
		if row.Name != fmt.Sprintf("app%d", i+1) || row.Health != "healthy" {
			t.Fatalf("row %d: %+v", i, row)
		}
	}
}

func TestInventoryCancelsTheLastReadAndRetriesAfterFailure(t *testing.T) {
	var calls atomic.Int32
	started, stopped := make(chan struct{}), make(chan struct{})
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch calls.Add(1) {
		case 1:
			close(started)
			<-r.Context().Done()
			close(stopped)
		case 2:
			w.WriteHeader(http.StatusInternalServerError)
			fmt.Fprint(w, `{"message":"unavailable"}`)
		default:
			fmt.Fprint(w, "[]")
		}
	})
	ctx := cacheTestContext(t)
	first, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := c.sharedInventory(first); done <- err }()
	awaitCacheSignal(t, started)
	cancel()
	if err := <-done; err != context.Canceled {
		t.Fatalf("canceled reader: %v", err)
	}
	awaitCacheSignal(t, stopped)
	if _, err := c.sharedInventory(ctx); err == nil {
		t.Fatal("failed request was hidden")
	}
	if got, err := c.sharedInventory(ctx); err != nil || len(got) != 0 || calls.Load() != 3 {
		t.Fatalf("retry: %+v, %v, %d reads", got, err, calls.Load())
	}
}
