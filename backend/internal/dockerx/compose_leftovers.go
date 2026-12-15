package dockerx

import (
	"context"
	"errors"
	"fmt"

	cerrdefs "github.com/containerd/errdefs"
	"github.com/docker/docker/api/types/container"
)

// composeNetworkLabel is the label compose writes on every network it makes,
// naming the network's key in the project's file.
const composeNetworkLabel = "com.docker.compose.network"

// ComposeTakenDown is what TakeDownComposeByLabel removed, by name.
type ComposeTakenDown struct {
	Containers []string `json:"containers"`
	Networks   []string `json:"networks"`
}

// TakeDownComposeByLabel is `compose down` for a project compose cannot read
// any more: its folder or files gone, or a variable only the deployment that
// ran it held. Docker keeps what compose made under the project's label, so
// the project's containers are stopped, each with its own grace period, and
// removed, and then its networks nothing is attached to (composeLeftovers).
// Volumes stay, as `down` without -v leaves them. A project compose took down
// already has nothing left but a network compose no longer declares, which is
// taken too. owner are labels every container taken must carry as well (a
// deployment's own, which a stack somebody started by hand under the same
// name does not): the project's label alone is only its name.
func (c *Client) TakeDownComposeByLabel(ctx context.Context, project string, owner map[string]string) (ComposeTakenDown, error) {
	out := ComposeTakenDown{Containers: []string{}, Networks: []string{}}
	if !validComposeProjectName(project) {
		return out, fmt.Errorf("%w: %q is not a compose project name", ErrComposeProject, project)
	}
	cli, err := c.api(ctx)
	if err != nil {
		return out, err
	}
	defer c.forgetDiskUsage()
	wanted := map[string]string{labelProject: project}
	for key, value := range owner {
		wanted[key] = value
	}
	members, err := c.listContainerSummaries(ctx, container.ListOptions{All: true, Filters: labelFilters(wanted)})
	if err != nil {
		return out, err
	}
	var failures error
	for _, member := range members {
		if !carries(member.Labels, wanted) {
			// The daemon's filter, held to the labels again, exactly: a
			// project named like this one's prefix is another project.
			continue
		}
		if member.State == "running" || member.State == "restarting" || member.State == "paused" {
			if err := cli.ContainerStop(ctx, member.ID, container.StopOptions{}); err != nil && !cerrdefs.IsNotFound(err) {
				failures = errors.Join(failures, fmt.Errorf("stop %s: %w", member.Name, err))
				continue
			}
		}
		// Forced only past the stop, as compose's down removes: a restart
		// policy that raced the stop must not keep the project half there.
		err := cli.ContainerRemove(ctx, member.ID, container.RemoveOptions{Force: true})
		if err != nil && !cerrdefs.IsNotFound(err) {
			failures = errors.Join(failures, fmt.Errorf("remove %s: %w", member.Name, err))
			continue
		}
		out.Containers = append(out.Containers, member.Name)
	}
	if failures != nil {
		// A container left is attached to the project's networks still.
		return out, failures
	}
	networks, err := c.ListNetworks(ctx)
	if err != nil {
		return out, err
	}
	for _, nw := range composeLeftovers(project, networks) {
		if err := cli.NetworkRemove(ctx, nw.ID); err != nil && !cerrdefs.IsNotFound(err) {
			failures = errors.Join(failures, fmt.Errorf("remove network %s: %w", nw.Name, err))
			continue
		}
		out.Networks = append(out.Networks, nw.Name)
	}
	return out, failures
}

// composeLeftovers are the networks compose made for project that nothing is
// attached to: no container, running or stopped, names one (a stopped one
// that did would not start again without it, which is the prune's own rule),
// and the membership was read, so an unread one is never taken for empty. A
// network another project's container joined stays. Compose marks each
// network it makes with the key the file gives it (composeNetworkLabel); one
// made by hand with only the project's label is somebody's, as a container
// without the owner's labels is, and stays.
func composeLeftovers(project string, networks []Network) []Network {
	out := []Network{}
	for _, nw := range networks {
		if nw.Labels[labelProject] != project || nw.Labels[composeNetworkLabel] == "" || !nw.MembersKnown || len(nw.UsedBy) > 0 {
			continue
		}
		out = append(out, nw)
	}
	return out
}

// carries says whether labels hold every one of want, value for value.
func carries(labels, want map[string]string) bool {
	for key, value := range want {
		if got, ok := labels[key]; !ok || got != value {
			return false
		}
	}
	return true
}
