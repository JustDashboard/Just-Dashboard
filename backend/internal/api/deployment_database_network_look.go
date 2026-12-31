package api

import (
	"context"
	"errors"
	"slices"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
)

// The pass that keeps databases joined to the applications linked to them ran
// every five seconds, and each binding of each pass listed the server's
// containers three times and inspected every one of them. Nearly every pass
// found what the last one had. It is now three steps, dearest last:
//
//   - pass asks whether anything could have changed since the last look, from
//     the event stream and the store, and does nothing when nothing did;
//   - Reconcile looks at every binding from one listing they share;
//   - only a binding the look found out of place, or could not vouch for, is
//     repaired, by the same code reading Docker for itself.

// databaseLook is what one pass read of Docker to look at every binding with.
// The functions that repair a binding take it from the context, and return
// errOutOfPlace where they would change something: a shared read decides that
// nothing is wrong, never what to do about it.
type databaseLook struct {
	ctx        context.Context
	end        context.CancelFunc
	containers func() ([]dockerx.Container, error)
}

type databaseLookKey struct{}

var errOutOfPlace = errors.New("a linked database is not joined as it should be")

func lookOf(ctx context.Context) *databaseLook {
	look, _ := ctx.Value(databaseLookKey{}).(*databaseLook)
	return look
}

func (o *deploymentDatabaseNetworks) look(ctx context.Context) *databaseLook {
	docker := o.server.modules.docker
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	look := &databaseLook{end: cancel}
	look.ctx = docker.WithReadSnapshot(context.WithValue(ctx, databaseLookKey{}, look))
	look.containers = sync.OnceValues(func() ([]dockerx.Container, error) {
		return docker.ListContainerSummaries(look.ctx, true)
	})
	return look
}

// inPlace says whether a binding is as it should be: the network the
// environment's own, the database and its pooler on it under their names, and
// every application of the environment joined.
func (o *deploymentDatabaseNetworks) inPlace(ctx context.Context, environmentID, connectionID int64) bool {
	network, err := o.network(ctx, environmentID, true)
	if err == nil {
		err = o.bind(ctx, network, connectionID)
	}
	if err == nil {
		err = o.attachApplications(ctx, network)
	}
	return err == nil
}

// databaseNetworkContainers is every container of the server, stopped ones
// included: the look's when there is one, and otherwise Docker's of this
// moment.
func databaseNetworkContainers(ctx context.Context, docker *dockerx.Client) ([]dockerx.Container, error) {
	if look := lookOf(ctx); look != nil {
		return look.containers()
	}
	return docker.ListContainerSummaries(ctx, true)
}

// aliasTaken says whether a container other than except answers to a name on
// the network. A stopped container that names the network counts: it takes
// the name back when it starts. One that cannot be inspected has names nobody
// knows, and is passed over.
func (o *deploymentDatabaseNetworks) aliasTaken(ctx context.Context, network deploymentDatabaseNetwork, alias string, except ...string) (bool, error) {
	containers, err := databaseNetworkContainers(ctx, o.server.modules.docker)
	if err != nil {
		return false, err
	}
	for _, container := range containers {
		if slices.Contains(except, container.ID) || !slices.Contains(container.Networks, network.Name) {
			continue
		}
		detail, err := o.server.modules.docker.Inspect(ctx, container.ID)
		if err != nil {
			continue
		}
		for _, endpoint := range detail.NetworkList {
			if endpoint.Name == network.Name && slices.Contains(endpoint.Aliases, alias) {
				return true, nil
			}
		}
	}
	return false, nil
}

// bindingState is everything a pass reads of the store, as one string: the
// bindings and their networks, the connections and poolers they are about, and
// what the isolation rule asks of other environments. Sealed values stay
// sealed; the string is compared and never kept anywhere but here.
const bindingState = `SELECT
  COALESCE((SELECT group_concat(environment_id||'/'||connection_id||'/'||container_name||'/'||compose_project||'/'||compose_service) FROM deploy_database_bindings),'') ||'|'||
  COALESCE((SELECT group_concat(environment_id||'/'||network_name||'/'||owner_key) FROM deploy_database_networks),'') ||'|'||
  COALESCE((SELECT group_concat(connection_id||'/'||container_name) FROM db_poolers),'') ||'|'||
  COALESCE((SELECT group_concat(id||'/'||name||'/'||driver||'/'||dsn_enc) FROM db_connections),'') ||'|'||
  COALESCE((SELECT group_concat(id||'/'||kind) FROM deploy_environments),'') ||'|'||
  COALESCE((SELECT group_concat(environment_id||'/'||resource_id) FROM deploy_dependencies
    WHERE release_id=0 AND (kind='database' OR resource_kind='database_connection')),'')`

// bindingsConfirmed is how often an unchanged pass says so on the rows: the
// pages call a binding stale once its last check is thirty seconds old.
const bindingsConfirmed = 15 * time.Second

// pass is one tick of the loop.
func (o *deploymentDatabaseNetworks) pass(ctx context.Context, quiet *dockerQuiet, passes *safego.Passes) {
	now := time.Now()
	var state string
	if err := o.server.Store.PreparedRow(ctx, bindingState).Scan(&state); err == nil && !quiet.due(now, state) {
		if now.Sub(o.confirmed) >= bindingsConfirmed {
			// Docker has reported nothing since these were looked at, so what
			// was found then is found now.
			o.confirmed = now
			_, _ = o.server.Store.Bulk().ExecContext(ctx, `UPDATE deploy_database_bindings SET checked_at=? WHERE status IN ('connected','unavailable')`, now.UTC().Unix())
		}
		return
	}
	o.confirmed = now
	err := o.Reconcile(ctx)
	if err != nil {
		quiet.failedPass()
	}
	passes.Report(ctx, err)
}
