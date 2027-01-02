package api

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/safego"
	cerrdefs "github.com/containerd/errdefs"
)

// The pass that keeps databases joined to the applications linked to them ran
// every five seconds, and each binding of each pass listed the server's
// containers three times and inspected every one of them. Nearly every pass
// found what the last one had. It is now three steps, dearest last:
//
//   - pass checks the event stream and the store, with a time limit because
//     Docker can change stopped containers' networks without an event;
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
		err = o.bind(ctx, network, connectionID, false)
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
// the network. Docker can publish a live endpoint before the listing catches
// up. A stopped container, conversely, has no endpoint until it starts again.
// Neither source alone can establish that the name is free.
func (o *deploymentDatabaseNetworks) aliasTaken(ctx context.Context, network deploymentDatabaseNetwork, alias string, except ...string) (bool, error) {
	docker := o.server.modules.docker
	containers, err := databaseNetworkContainers(ctx, docker)
	if err != nil {
		return false, err
	}
	members := maps.Clone(network.endpoints)
	if members == nil {
		observed, err := docker.InspectNetwork(ctx, network.Name)
		if err != nil {
			return false, err
		}
		members = make(map[string]string, len(observed.Containers))
		for id, endpoint := range observed.Containers {
			members[id] = endpoint.Name
		}
	}
	for _, container := range containers {
		if slices.Contains(container.Networks, network.Name) {
			members[container.ID] = container.Name
		}
	}
	// A stable first failure keeps a repeated fault from looking new.
	for _, id := range slices.Sorted(maps.Keys(members)) {
		if slices.Contains(except, id) {
			continue
		}
		detail, err := docker.Inspect(ctx, id)
		if cerrdefs.IsNotFound(err) {
			continue
		}
		if err != nil || detail.ID != id || !slices.Contains(detail.Networks, network.Name) {
			return false, fmt.Errorf("could not inspect the database network aliases of %s", members[id])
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

// pass is one tick of the loop.
func (o *deploymentDatabaseNetworks) pass(ctx context.Context, quiet *dockerQuiet, passes *safego.Passes) {
	if o.retryBinding.Swap(false) {
		quiet.failedPass()
	}
	var state string
	if err := o.server.Store.PreparedRow(ctx, bindingState).Scan(&state); err == nil && !quiet.due(time.Now(), state) {
		return
	}
	err := o.Reconcile(ctx)
	if err != nil {
		quiet.failedPass()
	}
	passes.Report(ctx, err)
}
