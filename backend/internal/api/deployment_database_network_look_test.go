package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// databaseNetworkDaemon is an Engine with one database, its environment's
// network and one application, that counts what it is asked.
type databaseNetworkDaemon struct {
	mu       sync.Mutex
	lists    int
	inspects int
	changes  []string
	// joined is the names each container answers to on the network.
	joined map[string][]string
	// squatter is a third container answering to the database's name.
	squatter bool
	env      int64
}

func (d *databaseNetworkDaemon) reset() {
	d.mu.Lock()
	d.lists, d.inspects, d.changes = 0, 0, nil
	d.mu.Unlock()
}

func (d *databaseNetworkDaemon) counted() (lists, inspects int, changes []string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.lists, d.inspects, d.changes
}

func (d *databaseNetworkDaemon) networks(id string) map[string]any {
	out := map[string]any{"bridge": map[string]any{"NetworkID": "bridge-id"}}
	if aliases, ok := d.joined[id]; ok {
		out["jd-net"] = map[string]any{"NetworkID": "net-id", "Aliases": aliases}
	}
	return out
}

func (d *databaseNetworkDaemon) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	d.mu.Lock()
	defer d.mu.Unlock()
	path := r.URL.Path
	managed := map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": fmt.Sprint(d.env)}
	w.Header().Set("Content-Type", "application/json")
	switch {
	case strings.HasSuffix(path, "/_ping"):
		w.Header().Set("Api-Version", "1.47")
	case strings.HasSuffix(path, "/containers/json"):
		d.lists++
		list := []map[string]any{
			{"Id": "db", "Names": []string{"/app-db"}, "Image": "postgres:17", "State": "running", "Status": "Up 3 days",
				"Ports":           []map[string]any{{"IP": "127.0.0.1", "PrivatePort": 5432, "PublicPort": 5432, "Type": "tcp"}},
				"NetworkSettings": map[string]any{"Networks": d.networks("db")}},
			{"Id": "old", "Names": []string{"/old-db"}, "Image": "postgres:17", "State": "exited", "Status": "Exited (0) 3 days ago",
				"NetworkSettings": map[string]any{"Networks": map[string]any{}}},
			{"Id": "app", "Names": []string{"/app"}, "Image": "app:1", "State": "running", "Status": "Up 3 days", "Labels": managed,
				"NetworkSettings": map[string]any{"Networks": d.networks("app")}},
		}
		if d.squatter {
			list = append(list, map[string]any{"Id": "squatter", "Names": []string{"/squatter"}, "Image": "other:1", "State": "running", "Status": "Up",
				"NetworkSettings": map[string]any{"Networks": d.networks("squatter")}})
		}
		_ = json.NewEncoder(w).Encode(list)
	case strings.Contains(path, "/networks/jd-net/"):
		var body struct {
			Container      string
			EndpointConfig struct{ Aliases []string }
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if strings.HasSuffix(path, "/connect") {
			d.joined[body.Container] = body.EndpointConfig.Aliases
			d.changes = append(d.changes, "connect "+body.Container)
		} else {
			delete(d.joined, body.Container)
			d.changes = append(d.changes, "disconnect "+body.Container)
		}
	case strings.HasSuffix(path, "/networks/jd-net"):
		_ = json.NewEncoder(w).Encode(map[string]any{"Name": "jd-net", "Id": "net-id", "Driver": "bridge", "Labels": map[string]string{
			"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": fmt.Sprint(d.env), "io.just-dashboard.database-network": "owner",
		}})
	case strings.HasSuffix(path, "/json"):
		d.inspects++
		parts := strings.Split(path, "/")
		id := parts[len(parts)-2]
		names := map[string]string{"db": "/app-db", "app": "/app", "squatter": "/squatter"}
		images := map[string]string{"db": "postgres:17", "app": "app:1", "squatter": "other:1"}
		config := map[string]any{"Image": images[id]}
		if id == "app" {
			config["Labels"] = managed
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Id": id, "Name": names[id], "Config": config,
			"State": map[string]any{"Status": "running", "Running": true}, "HostConfig": map[string]any{"NetworkMode": "bridge"},
			"NetworkSettings": map[string]any{"Networks": d.networks(id)}})
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func databaseNetworkFixture(t *testing.T) (*Server, *databaseNetworkDaemon, *deploymentDatabaseNetworks) {
	t.Helper()
	s := testServer(t)
	_, environmentID, _ := insertDeploymentConfigurationAPI(t, s)
	daemon := &databaseNetworkDaemon{env: environmentID, joined: map[string][]string{"db": {"db-1.jd.internal"}, "app": {}}}
	engine := httptest.NewServer(daemon)
	t.Cleanup(engine.Close)
	s.modules.docker = dockerx.New("tcp" + strings.TrimPrefix(engine.URL, "http"))
	sealed, err := s.Sealer.Seal("postgres://app:pw@127.0.0.1:5432/app")
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO db_connections(id,name,driver,dsn_enc,created_at) VALUES(1,'app-db','postgres',?,1)`, []any{sealed}},
		{`INSERT INTO deploy_database_networks(environment_id,network_name,network_id,owner_key,created_at) VALUES(?,'jd-net','net-id','owner',1)`, []any{environmentID}},
		{`INSERT INTO deploy_database_bindings(environment_id,connection_id,container_name,container_id,status,checked_at) VALUES(?,1,'app-db','db','connected',1)`, []any{environmentID}},
	} {
		if _, err := s.Store.DB.Exec(q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	return s, daemon, &deploymentDatabaseNetworks{server: s}
}

func TestADatabaseNetworkInPlaceIsLookedAtWithOneListing(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	if err := networks.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	lists, inspects, changes := daemon.counted()
	if lists != 1 || inspects != 2 || len(changes) != 0 {
		t.Fatalf("%d listings, %d inspections, changes %v; want 1, 2 and none", lists, inspects, changes)
	}
	var status string
	var checked int64
	if err := s.Store.DB.QueryRow(`SELECT status,checked_at FROM deploy_database_bindings`).Scan(&status, &checked); err != nil {
		t.Fatal(err)
	}
	if status != "connected" || time.Since(time.Unix(checked, 0)) > time.Minute {
		t.Fatalf("status %q checked at %d", status, checked)
	}
}

func TestAnUnjoinedApplicationAndALostDatabaseNameArePutBack(t *testing.T) {
	_, daemon, networks := databaseNetworkFixture(t)
	delete(daemon.joined, "app")
	if err := networks.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, _, changes := daemon.counted(); strings.Join(changes, ",") != "connect app" {
		t.Fatalf("changes %v, want the application joined", changes)
	}
	daemon.reset()
	// Docker recreate keeps the network and may leave its aliases out.
	daemon.joined["db"] = []string{"app-db"}
	if err := networks.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if _, _, changes := daemon.counted(); strings.Join(changes, ",") != "disconnect db,connect db" || !strings.Contains(strings.Join(daemon.joined["db"], ","), "db-1.jd.internal") {
		t.Fatalf("changes %v, the database answers to %v", changes, daemon.joined["db"])
	}
	daemon.reset()
	if err := networks.Reconcile(t.Context()); err != nil {
		t.Fatal(err)
	}
	if lists, _, changes := daemon.counted(); lists != 1 || len(changes) != 0 {
		t.Fatalf("after the repair: %d listings, changes %v", lists, changes)
	}
}

func TestAnotherContainerUnderTheDatabasesNameIsRefused(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	daemon.squatter = true
	daemon.joined["squatter"] = []string{"db-1.jd.internal"}
	if err := networks.Reconcile(t.Context()); err == nil {
		t.Fatal("two containers under one name passed")
	}
	var status, detail string
	if err := s.Store.DB.QueryRow(`SELECT status,detail FROM deploy_database_bindings`).Scan(&status, &detail); err != nil {
		t.Fatal(err)
	}
	if status != "unavailable" || !strings.Contains(detail, "already used by another container") {
		t.Fatalf("status %q, detail %q", status, detail)
	}
}

func TestTheDatabaseNetworkLoopLeavesAQuietDockerAlone(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	events := uint64(1)
	quiet := &dockerQuiet{changes: func() (uint64, bool) { return events, true }, every: time.Hour, retry: time.Hour}
	passes := safego.NewPasses(s.Log, "test")
	networks.pass(t.Context(), quiet, passes)
	daemon.reset()

	// Nothing happened: Docker is not asked, and the rows still say when the
	// binding was last known to be right.
	if _, err := s.Store.DB.Exec(`UPDATE deploy_database_bindings SET checked_at=1`); err != nil {
		t.Fatal(err)
	}
	networks.confirmed = time.Time{}
	for range 5 {
		networks.pass(t.Context(), quiet, passes)
	}
	if lists, inspects, _ := daemon.counted(); lists+inspects != 0 {
		t.Fatalf("a quiet Docker was asked %d listings and %d inspections", lists, inspects)
	}
	var checked int64
	if err := s.Store.DB.QueryRow(`SELECT checked_at FROM deploy_database_bindings`).Scan(&checked); err != nil {
		t.Fatal(err)
	}
	if time.Since(time.Unix(checked, 0)) > time.Minute {
		t.Fatal("an unchanged binding was left to go stale")
	}

	// An application leaves the network, and Docker says so.
	delete(daemon.joined, "app")
	events++
	networks.pass(t.Context(), quiet, passes)
	if _, _, changes := daemon.counted(); strings.Join(changes, ",") != "connect app" {
		t.Fatalf("after the event: changes %v", changes)
	}

	// A connection saved anew changes what the pass reads of the store.
	networks.pass(t.Context(), quiet, passes)
	daemon.reset()
	sealed, _ := s.Sealer.Seal("postgres://app:pw2@127.0.0.1:5432/app")
	if _, err := s.Store.DB.Exec(`UPDATE db_connections SET dsn_enc=?`, sealed); err != nil {
		t.Fatal(err)
	}
	networks.pass(t.Context(), quiet, passes)
	if lists, _, _ := daemon.counted(); lists != 1 {
		t.Fatalf("a changed connection was looked at with %d listings, want 1", lists)
	}
}

// What made a pass fail need not be an event of Docker's when it is over: a
// name that is free again, a daemon that answers again.
func TestAFailedDatabaseNetworkPassIsMadeAgainAtTheNextTick(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	quiet := networks.quiet()
	quiet.changes = func() (uint64, bool) { return 1, true }
	passes := safego.NewPasses(s.Log, "test")
	status := func() (status string) {
		t.Helper()
		if err := s.Store.DB.QueryRow(`SELECT status FROM deploy_database_bindings`).Scan(&status); err != nil {
			t.Fatal(err)
		}
		return status
	}
	daemon.squatter = true
	daemon.joined["squatter"] = []string{"db-1.jd.internal"}
	networks.pass(t.Context(), quiet, passes)
	if got := status(); got != "unavailable" {
		t.Fatalf("status %q", got)
	}
	daemon.squatter = false
	networks.pass(t.Context(), quiet, passes)
	if got := status(); got != "connected" {
		t.Fatalf("a tick later: %q", got)
	}
	daemon.reset()
	networks.pass(t.Context(), quiet, passes)
	if lists, _, _ := daemon.counted(); lists != 0 {
		t.Fatalf("a pass that worked was made again with %d listings", lists)
	}
}
