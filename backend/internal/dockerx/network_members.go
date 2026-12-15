package dockerx

import (
	"context"
	"sort"
	"strings"
	"sync"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
)

// memberInspectLimit bounds how many member inspects run at once. A busy
// default bridge has forty members, and one inspect after another made every
// read of it forty round trips long; all forty at once would be a burst the
// daemon answers no faster than a handful does.
const memberInspectLimit = 8

// memberInspect is one container's inspect, or why it could not be read.
type memberInspect struct {
	detail container.InspectResponse
	err    error
}

// containerInspector is the one Engine call inspectMembers makes, so the
// bound and the order are tested without a daemon.
type containerInspector interface {
	ContainerInspect(ctx context.Context, id string) (container.InspectResponse, error)
}

// inspectMembers inspects each reference with at most memberInspectLimit in
// flight, and answers in the order the references were given: callers index
// the answers by position, and a stable order keeps a page from reshuffling
// between reads.
func inspectMembers(ctx context.Context, cli containerInspector, refs []string) []memberInspect {
	out := make([]memberInspect, len(refs))
	slots := make(chan struct{}, memberInspectLimit)
	var wg sync.WaitGroup
	for i, ref := range refs {
		wg.Add(1)
		slots <- struct{}{}
		go func() {
			defer wg.Done()
			defer func() { <-slots }()
			detail, err := cli.ContainerInspect(ctx, ref)
			out[i] = memberInspect{detail: detail, err: err}
		}()
	}
	wg.Wait()
	return out
}

// isContainerKey says whether a key of a network inspect's Containers map is
// a container. Docker keys an endpoint by its container's ID, which is hex;
// the endpoints that are not a container's — a swarm overlay's load balancer
// (`lb-<network>`), the routing mesh's `ingress-sbox`, and an endpoint with no
// sandbox (`ep-<endpoint id>`) — are keyed by a name with a hyphen in it. They
// are Docker's own plumbing: not a member to list, and an inspect of one only
// fails.
func isContainerKey(key string) bool {
	return key != "" && !strings.Contains(key, "-")
}

// RemoteTask is a swarm service's task on this overlay that runs on another
// node: on the network, reachable by its service's name, but not a container
// this server can open, inspect or detach.
type RemoteTask struct {
	Name    string `json:"name"`
	Service string `json:"service,omitempty"`
	IPv4    string `json:"ipv4,omitempty"`
	// Node is the address of the node it runs on, as the overlay's peers
	// know it.
	Node string `json:"node,omitempty"`
}

// remoteTasks are the overlay's service tasks that have no endpoint on this
// server. Only a verbose inspect of a swarm network lists services; every
// other network has none.
func remoteTasks(insp network.Inspect) []RemoteTask {
	if len(insp.Services) == 0 {
		return nil
	}
	local := map[string]bool{}
	for _, ep := range insp.Containers {
		if ep.EndpointID != "" {
			local[ep.EndpointID] = true
		}
	}
	out := []RemoteTask{}
	for service, info := range insp.Services {
		for _, task := range info.Tasks {
			if task.Name == "" || local[task.EndpointID] {
				continue
			}
			out = append(out, RemoteTask{
				Name: task.Name, Service: service, IPv4: task.EndpointIP, Node: task.Info["Host IP"],
			})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}
