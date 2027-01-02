package api

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	cerrdefs "github.com/containerd/errdefs"
)

type deploymentDatabaseNetworks struct {
	server *Server
	mu     sync.Mutex
	cancel context.CancelFunc
	done   chan struct{}
	// poolerFaults is why a pooler could not be joined to an environment's
	// network, by environment and connection, while it cannot.
	poolerFaults map[[2]int64]string
	// A join can fail outside the loop, during deployment, or for the
	// pooler alone. Neither necessarily changes Docker or bindingState.
	retryBinding atomic.Bool
}

type deploymentDatabaseNetwork struct {
	EnvironmentID  int64
	Name, OwnerKey string
	// Only the read-only look reuses the ownership check's endpoints.
	// A repair reads them afresh before changing an alias.
	endpoints map[string]string
}
type deploymentDatabaseBinding struct {
	ConnectionID                                      int64
	Name, ComposeProject, ComposeService, ContainerID string
}

func databaseURLConnectionIDs(variables map[string]string) ([]int64, error) {
	ids := []int64{}
	for _, value := range variables {
		u, err := url.Parse(value)
		if err != nil || !strings.HasSuffix(strings.ToLower(u.Hostname()), ".jd.internal") {
			continue
		}
		host := strings.ToLower(u.Hostname())
		if dataCopyHostRE.MatchString(host) {
			return nil, errors.New("a data copy is a throwaway removed when it expires, and production never runs against it: point the variable at the database itself, or restore the copy's point into it from the database's Backups page")
		}
		// A preview's database branch is joined through its own network
		// (previewBranchConnectionIDs), never bound like a database.
		if deploy.PreviewBranchHostConnection(host) > 0 {
			continue
		}
		// The pooler's name is the database's with -pool, and joins the same
		// network through the same binding.
		id, err := strconv.ParseInt(strings.TrimSuffix(strings.TrimSuffix(strings.TrimPrefix(host, "db-"), ".jd.internal"), "-pool"), 10, 64)
		if err != nil || id <= 0 || (host != databaseDNSName(id) && host != poolerDNSName(id)) {
			return nil, errors.New("invalid managed database hostname")
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids, nil
}

// previewBranchConnectionIDs are the connections whose branch a runtime's
// variables reach by the branch's own name.
func previewBranchConnectionIDs(variables map[string]string) []int64 {
	ids := []int64{}
	for _, value := range variables {
		u, err := url.Parse(value)
		if err != nil {
			continue
		}
		if id := deploy.PreviewBranchHostConnection(u.Hostname()); id > 0 && !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}

func (o *deploymentDatabaseNetworks) NetworksForRuntime(ctx context.Context, environmentID int64, plan deploy.RuntimePlanConfig, variables map[string]string) ([]string, error) {
	ids, err := databaseURLConnectionIDs(variables)
	if err != nil {
		return nil, err
	}
	// A preview's branch is already on the preview's database network; the
	// preview joins that network and binds nothing of production's.
	branchNetworks := []string{}
	for _, id := range previewBranchConnectionIDs(variables) {
		if plan.HostNetwork {
			return nil, errors.New("host-network workloads cannot reach a database branch")
		}
		name, err := o.previewBranchNetwork(ctx, environmentID, id)
		if err != nil {
			return nil, err
		}
		if !slices.Contains(branchNetworks, name) {
			branchNetworks = append(branchNetworks, name)
		}
	}
	if len(ids) == 0 {
		if len(branchNetworks) == 0 {
			return nil, nil
		}
		return branchNetworks, nil
	}
	if plan.HostNetwork {
		return nil, errors.New("host-network workloads need the host database URL")
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	for _, id := range ids {
		conn, dsn, err := o.server.dbConnRow(ctx, id)
		if err != nil {
			return nil, err
		}
		if err := o.checkEnvironmentIsolation(ctx, environmentID, conn, dsn); err != nil {
			return nil, err
		}
	}
	network, err := o.network(ctx, environmentID, true)
	if err != nil {
		return nil, err
	}
	pooled := pooledDatabaseIDs(variables)
	for _, id := range ids {
		if err := o.bind(ctx, network, id, pooled[id]); err != nil {
			return nil, err
		}
	}
	return []string{network.Name}, nil
}

func (o *deploymentDatabaseNetworks) network(ctx context.Context, environmentID int64, create bool) (deploymentDatabaseNetwork, error) {
	n := deploymentDatabaseNetwork{EnvironmentID: environmentID}
	err := o.server.Store.DB.QueryRowContext(ctx, `SELECT network_name,owner_key FROM deploy_database_networks WHERE environment_id=?`, environmentID).Scan(&n.Name, &n.OwnerKey)
	if errors.Is(err, sql.ErrNoRows) && create {
		if lookOf(ctx) != nil {
			return n, errOutOfPlace
		}
		var present int
		if err := o.server.Store.DB.QueryRowContext(ctx, `SELECT 1 FROM deploy_environments WHERE id=?`, environmentID).Scan(&present); err != nil {
			return n, deploy.ErrEnvironmentNotFound
		}
		n.OwnerKey = rand.Text()
		n.Name = fmt.Sprintf("jd-e%d-db-%s", environmentID, strings.ToLower(n.OwnerKey[:12]))
		_, err = o.server.Store.DB.ExecContext(ctx, `INSERT INTO deploy_database_networks(environment_id,network_name,owner_key,created_at) VALUES(?,?,?,?)`, environmentID, n.Name, n.OwnerKey, time.Now().UTC().Unix())
	}
	if err != nil {
		return n, err
	}
	if o.server.modules.docker == nil {
		return n, deploy.ErrRuntimeUnavailable
	}
	observed, err := o.server.modules.docker.InspectNetwork(ctx, n.Name)
	if cerrdefs.IsNotFound(err) && create {
		if lookOf(ctx) != nil {
			return n, errOutOfPlace
		}
		_, err = o.server.modules.docker.CreateNetwork(ctx, dockerx.NetworkSpec{Name: n.Name, Driver: "bridge", Labels: map[string]string{
			"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": strconv.FormatInt(environmentID, 10), "io.just-dashboard.database-network": n.OwnerKey,
		}})
		o.record(ctx, "deploy.database.network", environmentID, 0, "", err)
		if err == nil {
			observed, err = o.server.modules.docker.InspectNetwork(ctx, n.Name)
		}
	}
	if err != nil {
		return n, err
	}
	if observed.Name != n.Name || observed.Driver != "bridge" || observed.Internal || observed.Labels["io.just-dashboard.database-network"] != n.OwnerKey || observed.Labels["io.just-dashboard.environment-id"] != strconv.FormatInt(environmentID, 10) || observed.Labels["io.just-dashboard.managed"] != "true" {
		return n, errors.New("database network ownership does not match")
	}
	if lookOf(ctx) != nil {
		n.endpoints = make(map[string]string, len(observed.Containers))
		for id, endpoint := range observed.Containers {
			n.endpoints[id] = endpoint.Name
		}
	}
	_, err = o.server.Store.DB.ExecContext(ctx, `UPDATE deploy_database_networks SET network_id=? WHERE environment_id=? AND network_id<>?`, observed.ID, environmentID, observed.ID)
	return n, err
}

func (o *deploymentDatabaseNetworks) bind(ctx context.Context, network deploymentDatabaseNetwork, connectionID int64, pooled bool) error {
	s := o.server
	conn, dsn, err := s.dbConnRow(ctx, connectionID)
	if err != nil {
		return errors.New("linked database connection is unavailable")
	}
	if err := o.checkEnvironmentIsolation(ctx, network.EnvironmentID, conn, dsn); err != nil {
		return err
	}
	info, err := dbx.ParseDSN(conn.Driver, dsn)
	if err != nil || !databaseLoopback(info.Host) {
		return errors.New("managed database hostname no longer identifies a local container")
	}
	detail, _, err := s.databaseContainer(ctx, conn, info)
	if err != nil {
		return err
	}
	var kind string
	if err := s.Store.DB.QueryRowContext(ctx, `SELECT kind FROM deploy_environments WHERE id=?`, network.EnvironmentID).Scan(&kind); err != nil {
		return err
	}
	// A preview or staging may explicitly link its own database, but cannot
	// join one already serving production under another saved connection
	// identity.
	var crossKind int
	if err := s.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM deploy_database_bindings b JOIN deploy_environments e ON e.id=b.environment_id
		WHERE b.environment_id<>? AND (b.connection_id=? OR b.container_name=? OR b.container_id=?) AND (e.kind IN ('preview','staging') OR ? IN ('preview','staging'))`, network.EnvironmentID, connectionID, strings.TrimPrefix(detail.Name, "/"), detail.ID, kind).Scan(&crossKind); err != nil {
		return err
	}
	if crossKind > 0 {
		if kind == string(deploy.EnvironmentStaging) {
			return errors.New("staging and production need separate database containers")
		}
		return errors.New("preview and production environments need separate database containers")
	}
	var binding deploymentDatabaseBinding
	err = s.Store.DB.QueryRowContext(ctx, `SELECT connection_id,container_name,compose_project,compose_service,container_id FROM deploy_database_bindings WHERE environment_id=? AND connection_id=?`, network.EnvironmentID, connectionID).
		Scan(&binding.ConnectionID, &binding.Name, &binding.ComposeProject, &binding.ComposeService, &binding.ContainerID)
	if errors.Is(err, sql.ErrNoRows) {
		if lookOf(ctx) != nil {
			return errOutOfPlace
		}
		binding = deploymentDatabaseBinding{ConnectionID: connectionID, Name: strings.TrimPrefix(detail.Name, "/"), ComposeProject: detail.ComposeStack, ComposeService: detail.ComposeSvc}
		_, err = s.Store.DB.ExecContext(ctx, `INSERT INTO deploy_database_bindings(environment_id,connection_id,container_name,compose_project,compose_service) VALUES(?,?,?,?,?)`, network.EnvironmentID, connectionID, binding.Name, binding.ComposeProject, binding.ComposeService)
	}
	if err != nil {
		return err
	}
	if !databaseBindingMatches(binding, detail) {
		return errors.New("the saved database port belongs to a different container; reconnect the database explicitly")
	}
	if err := o.attachDatabase(ctx, network, binding, detail); err != nil {
		if lookOf(ctx) != nil {
			return err
		}
		o.markUnavailable(ctx, network.EnvironmentID, connectionID, err)
		return err
	}
	// The pooler is the database's extra, not its binding: one that cannot be
	// joined is recorded on its own, and ${{database.N}} keeps working.
	rec, poolerErr := s.poolerRecord(ctx, connectionID)
	if poolerErr == nil && rec != nil {
		poolerErr = o.attachPooler(ctx, network, rec)
	}
	if poolerErr != nil && lookOf(ctx) != nil {
		return poolerErr
	}
	o.notePooler(ctx, network.EnvironmentID, connectionID, poolerErr)
	_, err = s.Store.DB.ExecContext(ctx, `UPDATE deploy_database_bindings SET container_id=?,container_name=?,status='connected',detail='',checked_at=? WHERE environment_id=? AND connection_id=?`, detail.ID, strings.TrimPrefix(detail.Name, "/"), time.Now().UTC().Unix(), network.EnvironmentID, connectionID)
	// A saved runtime URL can outlive the pooler it names.
	if err == nil && pooled {
		if poolerErr != nil {
			return fmt.Errorf("the connection pooler could not be joined to the environment's network: %w", poolerErr)
		}
		if rec == nil {
			return errors.New("this database has no connection pooler")
		}
	}
	return err
}

func databaseBindingMatches(binding deploymentDatabaseBinding, detail *dockerx.ContainerDetail) bool {
	if binding.ContainerID != "" && binding.ContainerID == detail.ID {
		return true
	}
	if binding.ComposeProject != "" || binding.ComposeService != "" {
		return binding.ComposeProject != "" && binding.ComposeService != "" && detail.ComposeStack == binding.ComposeProject && detail.ComposeSvc == binding.ComposeService
	}
	return binding.Name == strings.TrimPrefix(detail.Name, "/")
}

func (o *deploymentDatabaseNetworks) attachDatabase(ctx context.Context, network deploymentDatabaseNetwork, binding deploymentDatabaseBinding, detail *dockerx.ContainerDetail) error {
	alias := databaseDNSName(binding.ConnectionID)
	taken, err := o.aliasTaken(ctx, network, alias, detail.ID, binding.ContainerID)
	if err != nil {
		return err
	}
	if taken {
		return errors.New("the database alias is already used by another container")
	}
	if binding.ContainerID != "" && binding.ContainerID != detail.ID {
		if lookOf(ctx) != nil {
			return errOutOfPlace
		}
		old, err := o.server.modules.docker.Inspect(ctx, binding.ContainerID)
		if err != nil && !cerrdefs.IsNotFound(err) {
			return err
		}
		if err == nil {
			for _, endpoint := range old.NetworkList {
				if endpoint.Name == network.Name && slices.Contains(endpoint.Aliases, alias) {
					if old.State == "running" {
						return errors.New("the previous database container is still running on the managed alias")
					}
					err := o.server.modules.docker.DisconnectNetwork(ctx, network.Name, old.ID, false)
					o.record(ctx, "deploy.database.detach", network.EnvironmentID, binding.ConnectionID, old.ID, err)
					if err != nil {
						return err
					}
				}
			}
		}
	}
	aliases := []string{alias}
	for _, endpoint := range detail.NetworkList {
		if endpoint.Name == network.Name {
			if slices.Contains(endpoint.Aliases, alias) {
				return nil
			}
			if lookOf(ctx) != nil {
				return errOutOfPlace
			}
			aliases = append(aliases, endpoint.Aliases...)
			// Docker recreate preserves the network but may omit its aliases.
			// Only this environment-owned endpoint is replaced.
			err := o.server.modules.docker.DisconnectNetwork(ctx, network.Name, detail.ID, false)
			o.record(ctx, "deploy.database.detach", network.EnvironmentID, binding.ConnectionID, detail.ID, err)
			if err != nil {
				return err
			}
		}
	}
	if lookOf(ctx) != nil {
		return errOutOfPlace
	}
	err = o.server.modules.docker.ConnectNetwork(ctx, network.Name, detail.ID, aliases)
	o.record(ctx, "deploy.database.attach", network.EnvironmentID, binding.ConnectionID, detail.ID, err)
	return err
}

func (o *deploymentDatabaseNetworks) ResolveVariable(ctx context.Context, environmentID int64, revision int, target string) (string, error) {
	var id int64
	candidates, format, database, pooled := databaseReferenceTarget(target)
	for _, candidate := range candidates {
		if parsed, err := strconv.ParseInt(candidate, 10, 64); err == nil && parsed > 0 {
			id = parsed
			break
		}
		if err := o.server.Store.DB.QueryRowContext(ctx, `SELECT id FROM db_connections WHERE name=?`, candidate).Scan(&id); err == nil {
			break
		}
	}
	if id <= 0 {
		return "", errors.New("database reference target was not found")
	}
	conn, dsn, err := o.server.dbConnRow(ctx, id)
	if err != nil {
		return "", errors.New("database reference could not be opened")
	}
	// A preview holding a branch of the database reads the branch: its own
	// copy, on its own network, with its own sign-in.
	if branchURL, branched, err := o.server.previewBranchURL(ctx, environmentID, id); branched {
		if err != nil {
			return "", err
		}
		if pooled {
			return "", fmt.Errorf("a database branch has no connection pooler: read ${{database.%d}} in the preview", id)
		}
		if format != "" && format != "url" || database != "" {
			return deploy.ConnectionStringForFormat(branchURL, format, database)
		}
		return branchURL, nil
	}
	if err := o.checkEnvironmentIsolation(ctx, environmentID, conn, dsn); err != nil {
		return "", err
	}
	var raw string
	if err := o.server.Store.DB.QueryRowContext(ctx, `SELECT config_json FROM deploy_runtime_plans WHERE environment_id=? AND revision=?`, environmentID, revision).Scan(&raw); err != nil {
		return "", err
	}
	var plan deploy.RuntimePlanConfig
	if json.Unmarshal([]byte(raw), &plan) != nil {
		return "", deploy.ErrInvalidPlan
	}
	switch {
	case pooled:
		place := "container"
		if plan.HostNetwork {
			place = "host"
		}
		dsn, err = o.server.poolerConnectionURL(ctx, conn, dsn, place)
	case !plan.HostNetwork:
		dsn, err = o.server.databaseApplicationURL(ctx, conn, dsn)
	default:
		// On the host's network the address is the saved one, but the program
		// is still in a container with no copy of the authority's file.
		dsn = o.server.applicationDSN(ctx, conn, dsn)
	}
	if err != nil {
		return "", err
	}
	if format != "" && format != "url" || database != "" {
		return deploy.ConnectionStringForFormat(dsn, format, database)
	}
	return dsn, nil
}

// databaseReferenceTarget reads the target of a ${{database.…}} reference:
// what the connection may be named by — its id, or its name with or without
// ".url" — in the order to try them, and what is asked of it. The deployment
// runtime resolves a reference through it, and the server map draws the line
// from a deployment to the database its variables refer to by the same reading.
func databaseReferenceTarget(target string) (candidates []string, format, database string, pooled bool) {
	// 5.pooled, 5.pooled.jdbc: the same reference, through the connection's
	// pooler. The rest of it is read as it always was.
	if match := pooledReferenceRE.FindStringSubmatch(target); match != nil {
		target, pooled = match[1]+match[2], true
	}
	if match := databaseReferenceShapeRE.FindStringSubmatch(target); match != nil {
		target, format, database = match[1], match[2], match[3]
	}
	return []string{target, strings.TrimSuffix(target, ".url")}, format, database, pooled
}

// databaseReferenceShapeRE reads a database reference that asks for a
// connection shape, and optionally another database on the same server:
// 5.jdbc, 5.adonet, 5.url.app_cache. Only a numeric id takes a suffix, so a
// connection name that contains dots is never misread.
var databaseReferenceShapeRE = regexp.MustCompile(`^([0-9]+)\.(url|jdbc-mariadb|jdbc|adonet|mysql2)(?:\.([A-Za-z0-9_]{1,63}))?$`)

// pooledReferenceRE reads the pooled form of a reference: the connection's id,
// ".pooled", and whatever shape the plain reference would have asked for.
var pooledReferenceRE = regexp.MustCompile(`^([0-9]+)\.pooled((?:\.[A-Za-z0-9_-]+)*)$`)

// attachPooler joins the connection's pooler, when it has one, to the
// environment's network under its own name, beside the database. It is part of
// binding the database, so a pooler that is replaced or whose attachment is
// lost is put back by the same pass that repairs the database's.
func (o *deploymentDatabaseNetworks) attachPooler(ctx context.Context, network deploymentDatabaseNetwork, rec *poolerRecord) error {
	connectionID := rec.ConnectionID
	docker := o.server.modules.docker
	detail, err := docker.Inspect(ctx, rec.Container)
	if cerrdefs.IsNotFound(err) {
		return errors.New("the configured pooler container is missing")
	}
	if err != nil {
		return err
	}
	if detail.Labels[poolerLabel] != strconv.FormatInt(connectionID, 10) {
		return errors.New("the pooler container's ownership does not match this database")
	}
	alias := poolerDNSName(connectionID)
	taken, err := o.aliasTaken(ctx, network, alias, detail.ID)
	if err != nil {
		return err
	}
	if taken {
		return errors.New("the pooler alias is already used by another container")
	}
	aliases := []string{alias}
	joined := false
	for _, endpoint := range detail.NetworkList {
		if endpoint.Name != network.Name {
			continue
		}
		if slices.Contains(endpoint.Aliases, alias) {
			return nil
		}
		joined = true
		aliases = append(aliases, endpoint.Aliases...)
		break
	}
	if lookOf(ctx) != nil {
		return errOutOfPlace
	}
	if joined {
		if err := docker.DisconnectNetwork(ctx, network.Name, detail.ID, false); err != nil {
			return err
		}
	}
	if err := docker.ConnectNetwork(ctx, network.Name, detail.ID, aliases); err != nil {
		return err
	}
	o.record(ctx, "deploy.database.pooler.attach", network.EnvironmentID, connectionID, detail.ID, nil)
	return nil
}

// notePooler keeps the outcome of joining a pooler to an environment's network,
// and puts a failure on the audit trail once per distinct cause: the pass that
// repairs bindings runs every few seconds, and a pooler that stays unjoinable
// would otherwise write a line each time. Called under the adapter's lock.
func (o *deploymentDatabaseNetworks) notePooler(ctx context.Context, environmentID, connectionID int64, cause error) {
	key := [2]int64{environmentID, connectionID}
	if cause == nil {
		delete(o.poolerFaults, key)
		return
	}
	// Repeated faults need another attempt even when the audit is unchanged.
	o.retryBinding.Store(true)
	if o.poolerFaults == nil {
		o.poolerFaults = map[[2]int64]string{}
	}
	if o.poolerFaults[key] == cause.Error() {
		return
	}
	o.poolerFaults[key] = cause.Error()
	o.record(ctx, "deploy.database.pooler.attach", environmentID, connectionID, "", cause)
}

// pooledDatabaseIDs are the connections whose pooler a set of variables reads,
// by the hostnames in them.
func pooledDatabaseIDs(variables map[string]string) map[int64]bool {
	ids := map[int64]bool{}
	for _, value := range variables {
		u, err := url.Parse(value)
		if err != nil {
			continue
		}
		host := strings.ToLower(u.Hostname())
		if id, err := strconv.ParseInt(strings.TrimSuffix(strings.TrimPrefix(host, "db-"), "-pool.jd.internal"), 10, 64); err == nil && id > 0 && host == poolerDNSName(id) {
			ids[id] = true
		}
	}
	return ids
}

// markUnavailable records why a binding could not be repaired, beside the
// status the settings page already reads.
//
// The reason was previously computed on every reconciliation pass and dropped,
// which left one sentence for every cause: check that the container is
// running. These are the adapter's own refusals — a replaced container that no
// longer matches the saved identity, an alias another container has taken, a
// network namespace that cannot join a bridge — and an operator who cannot see
// which one applies cannot act on any of them.
//
// Bounded, because a Docker error is not written to a length this column
// should hold, and it is a refusal rather than a credential: the same sentence
// the API already returns from the routes that perform these operations.
func (o *deploymentDatabaseNetworks) markUnavailable(ctx context.Context, environmentID, connectionID int64, cause error) {
	o.retryBinding.Store(true)
	detail := ""
	if cause != nil {
		detail = cause.Error()
		// On a rune boundary: a byte slice through a multi-byte character
		// would store text no reader can decode.
		if len(detail) > 300 {
			detail = strings.ToValidUTF8(detail[:300], "")
		}
	}
	_, _ = o.server.Store.DB.ExecContext(ctx, `UPDATE deploy_database_bindings SET status='unavailable',detail=?,checked_at=? WHERE environment_id=? AND connection_id=?`,
		detail, time.Now().UTC().Unix(), environmentID, connectionID)
}

func (o *deploymentDatabaseNetworks) record(ctx context.Context, action string, environmentID, connectionID int64, containerID string, err error) {
	raw, _ := json.Marshal(map[string]any{"environmentId": environmentID, "connectionId": connectionID, "containerId": containerID})
	o.server.Audit.Record(ctx, audit.Entry{Actor: "system", Action: action, Target: strconv.FormatInt(environmentID, 10), Success: err == nil, Detail: string(raw)})
}

func (o *deploymentDatabaseNetworks) Reconcile(ctx context.Context) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	rows, err := o.server.Store.DB.QueryContext(ctx, `SELECT environment_id,connection_id FROM deploy_database_bindings ORDER BY environment_id,connection_id`)
	if err != nil {
		return err
	}
	type item struct{ environmentID, connectionID int64 }
	items := []item{}
	for rows.Next() {
		var v item
		if err := rows.Scan(&v.environmentID, &v.connectionID); err != nil {
			rows.Close()
			return err
		}
		items = append(items, v)
	}
	readErr := rows.Err()
	rows.Close()
	if readErr != nil {
		return readErr
	}
	var errs []error
	looking := o.look(ctx)
	defer func() { looking.end() }()
	for _, v := range items {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if o.inPlace(looking.ctx, v.environmentID, v.connectionID) {
			continue
		}
		// What was read for the look is from before the repair, so the
		// bindings after it are looked at anew.
		looking.end()
		looking = o.look(ctx)
		opCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		n, err := o.network(opCtx, v.environmentID, true)
		if err == nil {
			err = o.bind(opCtx, n, v.connectionID, false)
		}
		if err == nil {
			err = o.attachApplications(opCtx, n)
		}
		cancel()
		if err != nil {
			errs = append(errs, fmt.Errorf("environment %d database %d needs reconnection", v.environmentID, v.connectionID))
			o.markUnavailable(ctx, v.environmentID, v.connectionID, err)
		}
	}
	return errors.Join(errs...)
}

func (o *deploymentDatabaseNetworks) attachApplications(ctx context.Context, network deploymentDatabaseNetwork) error {
	containers, err := databaseNetworkContainers(ctx, o.server.modules.docker)
	if err != nil {
		return err
	}
	environment := strconv.FormatInt(network.EnvironmentID, 10)
	for _, container := range containers {
		if container.Labels["io.just-dashboard.managed"] != "true" || container.Labels["io.just-dashboard.environment-id"] != environment {
			continue
		}
		// A rehearsal's copy and its task are on a network of their own with
		// no way out, and joining them to this one would put production's
		// database beside the copy under the same name; a data copy joined
		// this network when it was made, under a name of its own. Neither is
		// an application of the environment's.
		if container.Labels[rehearsalLabel] != "" || slices.Contains(container.Networks, network.Name) {
			continue
		}
		detail, err := o.server.modules.docker.Inspect(ctx, container.ID)
		if err != nil {
			return err
		}
		found := false
		for _, endpoint := range detail.NetworkList {
			if endpoint.Name == network.Name {
				found = true
			}
		}
		if found {
			continue
		}
		if detail.NetworkMode == "host" || detail.NetworkMode == "none" || strings.HasPrefix(detail.NetworkMode, "container:") {
			continue
		}
		if lookOf(ctx) != nil {
			return errOutOfPlace
		}
		err = o.server.modules.docker.ConnectNetwork(ctx, network.Name, detail.ID, nil)
		o.record(ctx, "deploy.database.application.attach", network.EnvironmentID, 0, detail.ID, err)
		if err != nil {
			return err
		}
	}
	return nil
}

// quiet lets the loop skip a pass nothing calls for. One that failed is made
// again at the next tick, as it was when every tick made one: an application
// may be waiting for its database.
func (o *deploymentDatabaseNetworks) quiet() *dockerQuiet {
	// A stopped container can join or leave without an event. Leave room
	// for a five-second tick and a real check before links go stale at 30s.
	return o.server.dockerQuiet(20*time.Second, 0)
}

func (o *deploymentDatabaseNetworks) Start(ctx context.Context) {
	if o == nil || o.cancel != nil {
		return
	}
	ctx, o.cancel = context.WithCancel(ctx)
	o.done = make(chan struct{})
	safego.Go(ctx, o.server.Log, "database network reconciler", func(ctx context.Context) {
		// Each binding that cannot be reconnected is marked on its own row
		// (markUnavailable); the log gets the pass as a whole, when it starts
		// failing, when what fails changes and when it works again.
		passes := safego.NewPasses(o.server.Log, "database network reconciler")
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		quiet := o.quiet()
		for {
			o.pass(ctx, quiet, passes)
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}, safego.Close(o.done))
}
func (o *deploymentDatabaseNetworks) Stop() {
	if o == nil || o.cancel == nil {
		return
	}
	o.cancel()
	<-o.done
	o.cancel = nil
}

func (o *deploymentDatabaseNetworks) RemoveRuntimeNetworks(ctx context.Context, environmentID int64) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	return o.removeRuntimeNetworks(ctx, environmentID, "")
}

func (o *deploymentDatabaseNetworks) removeRuntimeNetworks(ctx context.Context, environmentID int64, expectedNetworkID string) error {
	// A copy of a release's data is an endpoint on this network that is no
	// application's: it is a throwaway and goes first.
	if err := o.server.modules.dataCopies.removeEnvironmentCopies(ctx, environmentID); err != nil {
		return fmt.Errorf("the environment's data copies could not be removed: %w", err)
	}
	// So is a preview's database branch, which lives as long as the preview.
	if err := o.server.modules.previewBranches.removeEnvironmentBranches(ctx, environmentID); err != nil {
		return fmt.Errorf("the preview's database branches could not be removed: %w", err)
	}
	n, err := o.network(ctx, environmentID, false)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil && !cerrdefs.IsNotFound(err) {
		return err
	}
	if err == nil {
		// The builder the environment's builds reached its databases from
		// goes first, with its cache: one a stopped dashboard left running
		// is an endpoint on the network. It exists only beside the network,
		// which a build's own NetworksForRuntime made.
		if err := o.server.modules.docker.RemoveNetworkedBuilderState(ctx, dockerx.NetworkedBuilderName(n.Name)); err != nil {
			return fmt.Errorf("the environment's build cache could not be removed: %w", err)
		}
		observed, err := o.server.modules.docker.InspectNetwork(ctx, n.Name)
		if err != nil {
			return err
		}
		if expectedNetworkID != "" && observed.ID != expectedNetworkID {
			return deploy.ErrRemovalPlanChanged
		}
		var ids []string
		for id := range observed.Containers {
			var allowed int
			if err := o.server.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM deploy_database_bindings WHERE environment_id=? AND container_id=?`, environmentID, id).Scan(&allowed); err != nil {
				return err
			}
			var pooler int
			if err := o.server.Store.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM db_poolers p JOIN deploy_database_bindings b ON b.connection_id=p.connection_id WHERE b.environment_id=? AND p.container_id=?`, environmentID, id).Scan(&pooler); err != nil {
				return err
			}
			if allowed+pooler == 0 {
				return errors.New("remove application containers before removing their database network")
			}
			ids = append(ids, id)
		}
		for _, id := range ids {
			err := o.server.modules.docker.DisconnectNetwork(ctx, n.Name, id, false)
			o.record(ctx, "deploy.database.detach", environmentID, 0, id, err)
			if err != nil {
				return err
			}
		}
		err = o.server.modules.docker.RemoveNetwork(ctx, n.Name)
		o.record(ctx, "deploy.database.network.remove", environmentID, 0, "", err)
		if err != nil && !cerrdefs.IsNotFound(err) {
			return err
		}
	}
	tx, err := o.server.Store.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `DELETE FROM deploy_database_bindings WHERE environment_id=?`, environmentID); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE deploy_database_networks SET network_id='' WHERE environment_id=?`, environmentID); err != nil {
		return err
	}
	return tx.Commit()
}

func (o *deploymentDatabaseNetworks) RemoveNetworkByID(ctx context.Context, networkID string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	var environmentID int64
	if err := o.server.Store.DB.QueryRowContext(ctx, `SELECT environment_id FROM deploy_database_networks WHERE network_id=?`, networkID).Scan(&environmentID); err != nil {
		return errors.New("managed database network was not found")
	}
	return o.removeRuntimeNetworks(ctx, environmentID, networkID)
}
