package api

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	basestore "github.com/Wayy01/Just-Dashboard/backend/internal/store"
)

type deploymentResourceRemover struct {
	docker   *dockerx.Client
	proxy    *proxysvc.Service
	backups  *backups.Store
	store    *basestore.Store
	files    *files.Service
	networks *deploymentDatabaseNetworks
	// forget removes a connection's row with everything kept about it, on
	// behalf of actor: the same forgetting the Databases routes do, so a
	// connection removed with its deployment is not connected again by the
	// next sync.
	forget func(ctx context.Context, id int64, actor string) (forgottenConnection, error)
	actor  string
	// ignored are the found servers that forgetting put on discovery's ignore
	// list, for the audit entry of the request that removed them.
	ignored []string
	// byLabel is what a stack's removal took by its project's label rather
	// than through compose (removeComposeStack), for the same audit entry.
	byLabel []composeByLabel
}

// composeByLabel is one stack's share of byLabel.
type composeByLabel struct {
	Project string `json:"project"`
	dockerx.ComposeTakenDown
}

func newDeploymentResourceRemover(s *Server, actor string) *deploymentResourceRemover {
	return &deploymentResourceRemover{
		docker: s.modules.docker, proxy: s.modules.proxy, backups: s.modules.backupStore,
		store: s.Store, files: files.New(s.Cfg.DeployRoots), networks: s.modules.deployDatabases,
		forget: s.forgetConnection, actor: actor,
	}
}

// composeProject is how a deployment's stack is taken down: as its
// containers record compose ran it (dockerx.StackProject) while Docker holds
// some, else by the project's name in its folder. The target's id is the
// project's name. `down` run in the folder with no name took down whatever
// compose names after the folder, which is not the deployment's project: it
// removed nothing and reported success while the containers ran on, or took
// down a stack somebody had started by hand in that checkout.
func (r *deploymentResourceRemover) composeProject(ctx context.Context, target deploy.RemovalTarget) dockerx.ComposeProject {
	if stacks, err := r.docker.ListStacks(ctx, nil); err == nil {
		for i := range stacks {
			if stacks[i].Name != target.ResourceID || stacks[i].Containers == 0 {
				continue
			}
			if live := dockerx.StackProject(&stacks[i]); live.Check() == nil {
				return live
			}
			break
		}
	}
	return dockerx.ComposeProject{Name: target.ResourceID, Dir: target.WorkingDirectory}
}

// removeComposeStack takes a deployment's stack down by compose, as its
// containers record it was run (composeProject), and then by the project's
// label for whatever compose did not reach (dockerx.TakeDownComposeByLabel).
// Compose cannot read a project whose folder or files are gone, nor one whose
// files want a variable only the deployment held (its --env-file was a
// temporary one), and it leaves a network it no longer declares; Docker
// still has all of it under the project's label. A `down` that failed was
// counted as removed while the containers ran on: it is a removal only once
// nothing of the project is left but its volumes, which stay either way.
//
// A compose project is only its name, so before anything runs every
// container under it must be the deployment's (`io.just-dashboard.managed`
// and its environment's id, which the release's override puts on each): a
// stack somebody started by hand under the same name, or the dashboard's own
// under a name it was given, would be taken down with it. Such a project is
// refused, naming what is not the deployment's.
func (r *deploymentResourceRemover) removeComposeStack(ctx context.Context, target deploy.RemovalTarget) error {
	environment, ok := deploymentProjectEnvironment(target.ResourceID)
	if !ok {
		return fmt.Errorf("%q is not a deployment's compose project", target.ResourceID)
	}
	owner := map[string]string{"io.just-dashboard.managed": "true", "io.just-dashboard.environment-id": environment}
	members, err := r.docker.ListContainersWithLabels(ctx, map[string]string{"com.docker.compose.project": target.ResourceID})
	if err != nil {
		return err
	}
	foreign := []string{}
	for _, member := range members {
		if member.ComposeStack == target.ResourceID &&
			(member.Labels["io.just-dashboard.managed"] != "true" || member.Labels["io.just-dashboard.environment-id"] != environment) {
			foreign = append(foreign, strings.TrimPrefix(member.Name, "/"))
		}
	}
	if len(foreign) > 0 {
		return fmt.Errorf("%s also names containers no deployment made (%s); nothing was taken down",
			target.ResourceID, strings.Join(foreign, ", "))
	}
	res, composeErr := r.docker.RunCompose(ctx, r.composeProject(ctx, target), dockerx.ComposeDown, "")
	if composeErr == nil && res.ExitCode != 0 {
		composeErr = fmt.Errorf("compose down exited with status %d", res.ExitCode)
	}
	left, err := r.docker.TakeDownComposeByLabel(ctx, target.ResourceID, owner)
	if len(left.Containers)+len(left.Networks) > 0 {
		r.byLabel = append(r.byLabel, composeByLabel{Project: target.ResourceID, ComposeTakenDown: left})
	}
	if err != nil {
		if composeErr != nil {
			return fmt.Errorf("%w; by its labels: %w", composeErr, err)
		}
		return err
	}
	return nil
}

func (r *deploymentResourceRemover) RemoveManagedResource(ctx context.Context, target deploy.RemovalTarget) error {
	switch target.Kind {
	case "deployment_database_network":
		if r.networks == nil {
			return deploy.Unavailable(errors.New("managed database networks are unavailable"))
		}
		return r.networks.RemoveNetworkByID(ctx, target.ResourceID)
	case "docker_container":
		if r.docker == nil {
			return deploy.Unavailable(errors.New("Docker is unavailable"))
		}
		return r.docker.RemoveContainer(ctx, target.ResourceID, false, false)
	case "compose_stack":
		if r.docker == nil {
			return deploy.Unavailable(errors.New("Docker is unavailable"))
		}
		if target.WorkingDirectory == "" {
			return deploy.Unavailable(errors.New("Compose working directory is unavailable"))
		}
		return r.removeComposeStack(ctx, target)
	case "proxy_site":
		if r.proxy == nil {
			return deploy.Unavailable(errors.New("Proxy is unavailable"))
		}
		return r.proxy.DeleteSite(ctx, target.ResourceID)
	case "docker_volume":
		if r.docker == nil {
			return deploy.Unavailable(errors.New("Docker is unavailable"))
		}
		return r.docker.RemoveVolume(ctx, target.ResourceID, false)
	case "bind_path":
		if r.files == nil {
			return deploy.Unavailable(errors.New("deployment path guard is unavailable"))
		}
		return r.files.Delete(target.ResourceID, true)
	case "docker_image":
		if r.docker == nil {
			return deploy.Unavailable(errors.New("Docker is unavailable"))
		}
		_, err := r.docker.RemoveImage(ctx, target.ResourceID, false, false)
		return err
	case "backup_job":
		if r.backups == nil {
			return deploy.Unavailable(errors.New("Backups is unavailable"))
		}
		id, err := strconv.ParseInt(target.ResourceID, 10, 64)
		if err != nil || id <= 0 {
			return errors.New("backup job id is invalid")
		}
		return r.backups.Delete(ctx, id)
	case "database_connection":
		if r.store == nil {
			return deploy.Unavailable(errors.New("Databases is unavailable"))
		}
		id, err := strconv.ParseInt(target.ResourceID, 10, 64)
		if err != nil || id <= 0 {
			return errors.New("database connection id is invalid")
		}
		forgotten, err := r.forget(ctx, id, r.actor)
		if err != nil {
			return err
		}
		if !forgotten.removed {
			return errors.New("database connection is missing or still linked to a managed deployment network")
		}
		if forgotten.ignored {
			r.ignored = append(r.ignored, forgotten.origin)
		}
		return nil
	default:
		return deploy.Unavailable(fmt.Errorf("resource owner for %s is unavailable", target.Kind))
	}
}

// deploymentProjectEnvironment is the environment id a deployment's compose
// project is named for (`jd-e<id>`, deploy's runtime owner), as its labels
// write it.
func deploymentProjectEnvironment(project string) (string, bool) {
	id, ok := strings.CutPrefix(project, "jd-e")
	if !ok {
		return "", false
	}
	n, err := strconv.ParseInt(id, 10, 64)
	if err != nil || n <= 0 || strconv.FormatInt(n, 10) != id {
		return "", false
	}
	return id, true
}
