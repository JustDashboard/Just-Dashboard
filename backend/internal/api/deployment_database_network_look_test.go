package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// databaseNetworkDaemon is an Engine with one database, its environment's
// network and one application, that counts what it is asked.
type databaseNetworkDaemon struct {
	mu              sync.Mutex
	lists           int
	inspects        int
	networkInspects int
	changes         []string
	// joined is the names each container answers to on the network.
	joined map[string][]string
	// squatter is a third container answering to the database's name.
	squatter             bool
	squatterEndpointOnly bool
	squatterStatus       int
	failListing          int
	pooler               bool
	poolerOwner          string
	failPoolerJoin       bool
	env                  int64
}

func (d *databaseNetworkDaemon) reset() {
	d.mu.Lock()
	d.lists, d.inspects, d.networkInspects, d.changes = 0, 0, 0, nil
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
		if d.lists == d.failListing {
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": "container listing failed"})
			return
		}
		list := []map[string]any{
			{"Id": "db", "Names": []string{"/app-db"}, "Image": "postgres:17", "State": "running", "Status": "Up 3 days",
				"Ports":           []map[string]any{{"IP": "127.0.0.1", "PrivatePort": 5432, "PublicPort": 5432, "Type": "tcp"}},
				"NetworkSettings": map[string]any{"Networks": d.networks("db")}},
			{"Id": "old", "Names": []string{"/old-db"}, "Image": "postgres:17", "State": "exited", "Status": "Exited (0) 3 days ago",
				"NetworkSettings": map[string]any{"Networks": d.networks("old")}},
			{"Id": "app", "Names": []string{"/app"}, "Image": "app:1", "State": "running", "Status": "Up 3 days", "Labels": managed,
				"NetworkSettings": map[string]any{"Networks": d.networks("app")}},
		}
		if d.squatter {
			networks := d.networks("squatter")
			if d.squatterEndpointOnly {
				delete(networks, "jd-net")
			}
			list = append(list, map[string]any{"Id": "squatter", "Names": []string{"/squatter"}, "Image": "other:1", "State": "running", "Status": "Up",
				"NetworkSettings": map[string]any{"Networks": networks}})
		}
		if d.pooler {
			list = append(list, map[string]any{"Id": "pooler", "Names": []string{"/pooler"}, "Image": "pgbouncer:1", "State": "running", "Status": "Up",
				"NetworkSettings": map[string]any{"Networks": d.networks("pooler")}})
		}
		_ = json.NewEncoder(w).Encode(list)
	case strings.Contains(path, "/networks/jd-net/"):
		var body struct {
			Container      string
			EndpointConfig struct{ Aliases []string }
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if strings.HasSuffix(path, "/connect") {
			if body.Container == "pooler" && d.failPoolerJoin {
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]string{"message": "pooler join failed"})
				return
			}
			d.joined[body.Container] = body.EndpointConfig.Aliases
			d.changes = append(d.changes, "connect "+body.Container)
		} else {
			delete(d.joined, body.Container)
			d.changes = append(d.changes, "disconnect "+body.Container)
		}
	case strings.HasSuffix(path, "/networks/jd-net"):
		d.networkInspects++
		endpoints := map[string]any{}
		for id := range d.joined {
			if id == "old" || id == "squatter" && !d.squatter || id == "pooler" && !d.pooler {
				continue
			}
			endpoints[id] = map[string]string{"Name": id}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Name": "jd-net", "Id": "net-id", "Driver": "bridge", "Containers": endpoints, "Labels": map[string]string{
			"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": fmt.Sprint(d.env), "io.just-dashboard.database-network": "owner",
		}})
	case strings.HasSuffix(path, "/json"):
		d.inspects++
		parts := strings.Split(path, "/")
		id := parts[len(parts)-2]
		if id == "pooler" && !d.pooler {
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": "no such container"})
			return
		}
		if id == "squatter" && d.squatterStatus != 0 {
			w.WriteHeader(d.squatterStatus)
			_ = json.NewEncoder(w).Encode(map[string]string{"message": http.StatusText(d.squatterStatus)})
			return
		}
		names := map[string]string{"db": "/app-db", "app": "/app", "squatter": "/squatter", "pooler": "/pooler", "old": "/old-db"}
		images := map[string]string{"db": "postgres:17", "app": "app:1", "squatter": "other:1", "pooler": "pgbouncer:1", "old": "postgres:17"}
		config := map[string]any{"Image": images[id]}
		state := map[string]any{"Status": "running", "Running": true}
		switch id {
		case "app":
			config["Labels"] = managed
		case "pooler":
			config["Labels"] = map[string]string{poolerLabel: d.poolerOwner}
		case "old":
			state = map[string]any{"Status": "exited", "Running": false}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"Id": id, "Name": names[id], "Config": config,
			"State": state, "HostConfig": map[string]any{"NetworkMode": "bridge"},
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

func (d *databaseNetworkDaemon) addPooler(t *testing.T, s *Server) *poolerRecord {
	t.Helper()
	d.pooler = true
	d.poolerOwner = "1"
	rec := &poolerRecord{ConnectionID: 1, Container: "pooler", ContainerID: "pooler"}
	if err := s.savePoolerRecord(t.Context(), rec); err != nil {
		t.Fatal(err)
	}
	return rec
}

// Every tick hears the same event count. Only the repair itself can ask
// for another attempt when the binding and the event stream are unchanged.
func quietDatabaseNetworkLoop(t *testing.T, networks *deploymentDatabaseNetworks) func() {
	quiet := networks.quiet()
	quiet.changes = func() (uint64, bool) { return 1, true }
	passes := safego.NewPasses(networks.server.Log, "test")
	return func() { networks.pass(t.Context(), quiet, passes) }
}

func checkDatabaseBinding(t *testing.T, s *Server, wantStatus, wantDetail string) {
	t.Helper()
	var status, detail string
	if err := s.Store.DB.QueryRow(`SELECT status,detail FROM deploy_database_bindings`).Scan(&status, &detail); err != nil {
		t.Fatal(err)
	}
	if status != wantStatus || !strings.Contains(detail, wantDetail) || (wantDetail == "" && detail != "") {
		t.Fatalf("status %q, detail %q, want %q with %q", status, detail, wantStatus, wantDetail)
	}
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
	checkDatabaseBinding(t, s, "unavailable", "already used by another container")
}

func TestADatabaseAliasRepairChecksEndpointsBeforeTheListingCatchesUp(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	daemon.joined["db"] = []string{"app-db"}
	daemon.squatter, daemon.squatterEndpointOnly = true, true
	daemon.joined["squatter"] = []string{databaseDNSName(1)}
	tick := quietDatabaseNetworkLoop(t, networks)
	daemon.squatterStatus = http.StatusInternalServerError
	tick()
	checkDatabaseBinding(t, s, "unavailable", "inspect")
	daemon.squatterStatus = 0
	tick()
	checkDatabaseBinding(t, s, "unavailable", "already used")
	if _, _, changes := daemon.counted(); len(changes) != 0 {
		t.Fatalf("changed the database before checking the endpoint: %v", changes)
	}
	daemon.squatter = false
	tick()
	checkDatabaseBinding(t, s, "connected", "")
	if _, _, changes := daemon.counted(); !slices.Equal(changes, []string{"disconnect db", "connect db"}) {
		t.Fatalf("the alias was not repaired when free: %v", changes)
	}
}

func TestADatabaseAliasRepairRequiresTheListingAsWellAsTheEndpoints(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	daemon.joined["db"] = []string{"app-db"}
	// Discovery reads the database first. The alias check needs its own
	// listing because a stopped container has no active endpoint.
	daemon.failListing = 2
	if _, err := networks.NetworksForRuntime(t.Context(), daemon.env, deploy.RuntimePlanConfig{}, map[string]string{"URL": "postgres://db-1.jd.internal/app"}); err == nil {
		t.Fatal("repair used the network's endpoints alone")
	}
	checkDatabaseBinding(t, s, "unavailable", "listing failed")
	if _, _, changes := daemon.counted(); len(changes) != 0 {
		t.Fatalf("changed the database without a listing: %v", changes)
	}
}

func TestAnUnreadableDatabaseNetworkMemberBlocksConfirmationAndRepair(t *testing.T) {
	for _, missingAlias := range []bool{false, true} {
		t.Run(fmt.Sprintf("missing alias %v", missingAlias), func(t *testing.T) {
			s, daemon, networks := databaseNetworkFixture(t)
			if missingAlias {
				daemon.joined["db"] = []string{"app-db"}
			}
			daemon.squatter = true
			daemon.joined["squatter"] = []string{databaseDNSName(1)}
			daemon.squatterStatus = http.StatusInternalServerError
			tick := quietDatabaseNetworkLoop(t, networks)
			tick()
			checkDatabaseBinding(t, s, "unavailable", "inspect")
			// The daemon answers again without an event. The name was taken.
			daemon.squatterStatus = 0
			tick()
			checkDatabaseBinding(t, s, "unavailable", "already used")
			if _, _, changes := daemon.counted(); len(changes) != 0 {
				t.Fatalf("changed the network before ruling out a conflict: %v", changes)
			}
			// A member removed between listing and inspect owns no name.
			daemon.squatterStatus = http.StatusNotFound
			tick()
			checkDatabaseBinding(t, s, "connected", "")
			if !slices.Contains(daemon.joined["db"], databaseDNSName(1)) {
				t.Fatal("the database did not get its name back")
			}
			daemon.reset()
			tick()
			if lists, _, _ := daemon.counted(); lists != 0 {
				t.Fatalf("a vanished member kept the loop retrying: %d listings", lists)
			}
		})
	}
}

func TestADatabaseNetworkInspectionFaultDuringDeploymentIsRetried(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	tick := quietDatabaseNetworkLoop(t, networks)
	tick()
	daemon.squatter = true
	daemon.joined["squatter"] = []string{databaseDNSName(1)}
	daemon.squatterStatus = http.StatusInternalServerError
	if _, err := networks.NetworksForRuntime(t.Context(), daemon.env, deploy.RuntimePlanConfig{}, map[string]string{"URL": "postgres://db-1.jd.internal/app"}); err == nil {
		t.Fatal("deployment trusted an unreadable network member")
	}
	checkDatabaseBinding(t, s, "unavailable", "inspect")
	daemon.squatter = false
	tick()
	checkDatabaseBinding(t, s, "connected", "")
}

func TestAPoolerNetworkFailureIsRetriedWithoutLosingTheDatabase(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	daemon.addPooler(t, s)
	daemon.failPoolerJoin = true
	tick := quietDatabaseNetworkLoop(t, networks)
	key := [2]int64{daemon.env, 1}
	tick()
	if fault := networks.poolerFaults[key]; !strings.Contains(fault, "pooler join failed") {
		t.Fatalf("pooler fault %q", fault)
	}
	checkDatabaseBinding(t, s, "connected", "")
	daemon.failPoolerJoin = false
	tick()
	_, _, changes := daemon.counted()
	if !slices.Equal(changes, []string{"connect pooler"}) || !slices.Contains(daemon.joined["pooler"], poolerDNSName(1)) || networks.poolerFaults[key] != "" {
		t.Fatalf("next tick: changes %v, aliases %v, fault %q", changes, daemon.joined["pooler"], networks.poolerFaults[key])
	}
	daemon.reset()
	tick()
	if lists, inspects, _ := daemon.counted(); lists+inspects != 0 {
		t.Fatalf("a repaired pooler cost %d more listings and %d inspections", lists, inspects)
	}
}

func TestAPooledReferenceNeedsItsOwnContainerAndAnUncontestedAlias(t *testing.T) {
	for _, tc := range []struct {
		name        string
		fault       string
		breakPooler func(*databaseNetworkDaemon)
	}{
		{"missing", "missing", func(d *databaseNetworkDaemon) { d.pooler = false }},
		{"foreign", "ownership", func(d *databaseNetworkDaemon) { d.poolerOwner = "2" }},
		{"already joined with a competing alias", "already used", func(d *databaseNetworkDaemon) {
			d.squatter, d.squatterEndpointOnly = true, true
			d.joined["squatter"] = []string{poolerDNSName(1)}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s, daemon, networks := databaseNetworkFixture(t)
			daemon.addPooler(t, s)
			daemon.joined["pooler"] = []string{poolerDNSName(1)}
			tc.breakPooler(daemon)
			tick := quietDatabaseNetworkLoop(t, networks)
			key := [2]int64{daemon.env, 1}
			bind := func(host string) error {
				_, err := networks.NetworksForRuntime(t.Context(), daemon.env, deploy.RuntimePlanConfig{}, map[string]string{"URL": "postgres://" + host + "/app"})
				return err
			}
			tick()
			if fault := networks.poolerFaults[key]; !strings.Contains(fault, tc.fault) {
				t.Fatalf("pooler fault %q, want %q", fault, tc.fault)
			}
			if err := bind(databaseDNSName(1)); err != nil {
				t.Fatalf("direct reference: %v", err)
			}
			if err := bind(poolerDNSName(1)); err == nil || !strings.Contains(err.Error(), tc.fault) {
				t.Fatalf("pooled reference: %v", err)
			}
			checkDatabaseBinding(t, s, "connected", "")
			if _, _, changes := daemon.counted(); len(changes) != 0 {
				t.Fatalf("changed the network during the fault: %v", changes)
			}
			daemon.pooler, daemon.poolerOwner, daemon.squatter = true, "1", false
			tick()
			if fault := networks.poolerFaults[key]; fault != "" {
				t.Fatalf("fault after recovery without an event: %q", fault)
			}
			if err := bind(poolerDNSName(1)); err != nil {
				t.Fatalf("pooled reference after recovery: %v", err)
			}
		})
	}
}

func TestAPooledRuntimeAddressCannotOutliveItsPooler(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	_, err := networks.NetworksForRuntime(t.Context(), daemon.env, deploy.RuntimePlanConfig{}, map[string]string{"URL": "postgres://db-1-pool.jd.internal/app"})
	if err == nil || !strings.Contains(err.Error(), "no connection pooler") {
		t.Fatalf("pooled address without a configured pooler: %v", err)
	}
	checkDatabaseBinding(t, s, "connected", "")
}

func TestAPoolerNetworkFaultDuringDeploymentIsRetriedUntilItClears(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	daemon.addPooler(t, s)
	daemon.joined["pooler"] = []string{poolerDNSName(1)}
	tick := quietDatabaseNetworkLoop(t, networks)
	tick()
	if lists, _, changes := daemon.counted(); lists != 1 || len(changes) != 0 {
		t.Fatalf("healthy pooler: %d listings, changes %v", lists, changes)
	}
	if daemon.networkInspects != 1 {
		t.Fatalf("a healthy database and pooler inspected the same network %d times", daemon.networkInspects)
	}
	delete(daemon.joined, "pooler")
	daemon.failPoolerJoin = true
	bind := func(host string) error {
		_, err := networks.NetworksForRuntime(t.Context(), daemon.env, deploy.RuntimePlanConfig{}, map[string]string{"URL": "postgres://" + host + "/app"})
		return err
	}
	if err := bind(databaseDNSName(1)); err != nil {
		t.Fatalf("direct reference: %v", err)
	}
	if err := bind(poolerDNSName(1)); err == nil || !strings.Contains(err.Error(), "pooler could not be joined") {
		t.Fatalf("pooled reference: %v", err)
	}
	daemon.reset()
	tick()
	if lists, _, _ := daemon.counted(); lists == 0 {
		t.Fatal("the loop missed a pooler failure during deployment")
	}
	daemon.failPoolerJoin = false
	tick()
	if !slices.Contains(daemon.joined["pooler"], poolerDNSName(1)) {
		t.Fatal("a repeated fault stopped the retries")
	}
	var failures int
	if err := s.Store.DB.QueryRow(`SELECT count(*) FROM audit_log WHERE action='deploy.database.pooler.attach' AND success=0`).Scan(&failures); err != nil || failures != 1 {
		t.Fatalf("failed pooler audit entries = %d, want one: %v", failures, err)
	}
}

func TestAPoolerIsNotDetachedBeforeItsNetworkNameIsChecked(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	rec := daemon.addPooler(t, s)
	daemon.joined["pooler"] = []string{"existing"}
	daemon.squatter = true
	daemon.joined["squatter"] = []string{poolerDNSName(1)}
	daemon.squatterStatus = http.StatusInternalServerError
	network := deploymentDatabaseNetwork{EnvironmentID: daemon.env, Name: "jd-net"}
	if err := networks.attachPooler(t.Context(), network, rec); err == nil {
		t.Fatal("an unreadable member was taken as proof that the pooler's name was free")
	}
	if _, _, changes := daemon.counted(); len(changes) != 0 {
		t.Fatalf("changed the pooler's endpoint before ruling out a conflict: %v", changes)
	}
	daemon.squatter = false
	if err := networks.attachPooler(t.Context(), network, rec); err != nil {
		t.Fatal(err)
	}
	if got := daemon.joined["pooler"]; !slices.Equal(got, []string{poolerDNSName(1), "existing"}) {
		t.Fatalf("repaired pooler aliases %v", got)
	}
}

func TestTheDatabaseNetworkLoopLeavesAQuietDockerAlone(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	events, reliable := uint64(1), true
	quiet := &dockerQuiet{changes: func() (uint64, bool) { return events, reliable }, every: time.Hour, retry: time.Hour}
	passes := safego.NewPasses(s.Log, "test")
	networks.pass(t.Context(), quiet, passes)
	daemon.reset()

	// A skipped pass must not move the time of the last real observation.
	if _, err := s.Store.DB.Exec(`UPDATE deploy_database_bindings SET checked_at=1`); err != nil {
		t.Fatal(err)
	}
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
	if checked != 1 {
		t.Fatal("a skipped pass refreshed the binding without inspecting it")
	}

	// A disconnect event can arrive while Docker still lists the application
	// on the network. The listing catches up without a second event.
	events++
	reliable = false
	networks.pass(t.Context(), quiet, passes)
	if lists, _, changes := daemon.counted(); lists != 1 || len(changes) != 0 {
		t.Fatalf("during the disconnect: %d listings, changes %v", lists, changes)
	}
	delete(daemon.joined, "app")
	reliable = true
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

func TestTheDatabaseNetworkLoopChecksStoppedMembersWithoutAnEvent(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	quiet := networks.quiet()
	quiet.changes = func() (uint64, bool) { return 1, true }
	passes := safego.NewPasses(s.Log, "test")
	networks.pass(t.Context(), quiet, passes)
	// Docker checkpoints a stopped container's join without a network
	// event. Only the next listing and inspection can reveal this alias.
	daemon.joined["old"] = []string{databaseDNSName(1)}
	quiet.at = time.Now().Add(-25 * time.Second)
	networks.pass(t.Context(), quiet, passes)
	checkDatabaseBinding(t, s, "unavailable", "already used")
	delete(daemon.joined, "old")
	networks.pass(t.Context(), quiet, passes)
	checkDatabaseBinding(t, s, "connected", "")
}

// What made a pass fail need not be an event of Docker's when it is over: a
// name that is free again, a daemon that answers again.
func TestAFailedDatabaseNetworkPassIsMadeAgainAtTheNextTick(t *testing.T) {
	s, daemon, networks := databaseNetworkFixture(t)
	tick := quietDatabaseNetworkLoop(t, networks)
	daemon.squatter = true
	daemon.joined["squatter"] = []string{"db-1.jd.internal"}
	tick()
	checkDatabaseBinding(t, s, "unavailable", "already used")
	daemon.squatter = false
	tick()
	checkDatabaseBinding(t, s, "connected", "")
	daemon.reset()
	tick()
	if lists, _, _ := daemon.counted(); lists != 0 {
		t.Fatalf("a pass that worked was made again with %d listings", lists)
	}
}
