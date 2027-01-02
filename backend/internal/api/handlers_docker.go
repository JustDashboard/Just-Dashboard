package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/contentguard"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	cerrdefs "github.com/containerd/errdefs"
	"github.com/go-chi/chi/v5"
)

func (s *Server) mountDockerRoutes(r chi.Router) {
	r.Route("/docker", func(r chi.Router) {
		r.Method(http.MethodGet, "/ping", s.handle(s.handleDockerPing))
		r.Method(http.MethodGet, "/info", s.handle(s.handleDockerInfo))
		r.Method(http.MethodGet, "/disk-usage", s.handle(s.handleDockerDiskUsage))
		// Starting points for the container form, rendered from the same
		// reviewed blueprint catalogue Deployments uses.
		r.Method(http.MethodGet, "/templates", s.handle(s.handleDockerTemplates))

		// What is wrong with Docker on this host, in sentences. Read-only: it
		// only reports, and every remedy it suggests is a separate route with
		// its own capability check.

		// What the daemon did while nobody was watching.
		r.Method(http.MethodGet, "/events", s.handle(s.handleDockerEvents))
		r.Method(http.MethodGet, "/events/stream", s.handle(s.handleDockerEventStream))

		// A loopback publication opened from another machine over Tailscale
		// (handlers_docker_tailnet_shares.go).
		s.mountTailnetShareRoutes(r)

		r.Route("/containers", func(r chi.Router) {
			r.Method(http.MethodGet, "/", s.handle(s.handleContainerList))
			r.Method(http.MethodGet, "/stats", s.handle(s.handleContainerStatsAll))
			r.Method(http.MethodGet, "/stream", s.handle(s.handleContainerStream))
			r.Method(http.MethodGet, "/{id}", s.handle(s.handleContainerInspect))
			r.Method(http.MethodGet, "/{id}/raw", s.handle(s.handleContainerRaw))
			r.Method(http.MethodGet, "/{id}/spec", s.handle(s.handleContainerSpec))
			r.Method(http.MethodGet, "/{id}/changes", s.handle(s.handleContainerChanges))
			// Where the writable layer went, and why it keeps failing. Both
			// are lazy by design: the first walks a filesystem and the second
			// reads the event log, and neither belongs in a listing that
			// polls.
			r.Method(http.MethodGet, "/{id}/writable-layer", s.handle(s.handleWritableLayer))
			r.Method(http.MethodGet, "/{id}/migration-plan", s.handle(s.handleMigrationPlan))
			// Where a published port is actually reachable, including
			// through the reverse proxy this dashboard also manages.
			r.Method(http.MethodGet, "/{id}/routes", s.handle(s.handleContainerRoutes))
			// The inbound path to one published port, Docker's NAT and the
			// forwarded leg's filters included. It reads the host's iptables
			// and firewall, as the connection investigator does, so it is the
			// investigator's capability.
			r.With(httpx.RequireCapability(auth.CapSystemAdmin)).
				Method(http.MethodGet, "/{id}/published/{port}", s.handle(s.handleContainerPublishedPath))
			r.Method(http.MethodGet, "/{id}/stats/stream", s.handle(s.handleContainerStatStream))
			r.Method(http.MethodGet, "/stats/history", s.handle(s.handleContainerSparklines))
			r.Method(http.MethodGet, "/{id}/stats/history", s.handle(s.handleContainerStatsHistory))

			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapServiceControl))
				r.Method(http.MethodPost, "/{id}/start", s.handle(s.containerLifecycle(dockerx.ActionStart)))
				r.Method(http.MethodPost, "/{id}/pause", s.handle(s.containerLifecycle(dockerx.ActionPause)))
				r.Method(http.MethodPost, "/{id}/unpause", s.handle(s.containerLifecycle(dockerx.ActionUnpause)))
				// Creating a container is the strongest primitive the Docker
				// socket offers, so the handler applies a second check by
				// hand: a spec that is privileged or mounts a host path
				// additionally requires system.admin. That is the same shape
				// as POST /databases/{id}/query, where what the request is
				// allowed to do depends on what is in it.
				r.Method(http.MethodPost, "/", s.handle(s.handleContainerCreate))
				// Renders a spec as the `docker run` and compose that would
				// produce it. Reads nothing and changes nothing, but it is
				// only reachable by someone who could create the container,
				// so it sits in the same group as the form it belongs to.
				r.Method(http.MethodPost, "/preview", s.handle(s.handleContainerPreview))
				r.Method(http.MethodPost, "/{id}/rename", s.handle(s.handleContainerRename))
				r.Method(http.MethodPatch, "/{id}/resources", s.handle(s.handleContainerResources))
				r.Method(http.MethodPatch, "/{id}/restart-policy", s.handle(s.handleContainerRestartPolicy))
			})
			// Lifecycle actions interrupt a running service and use the destructive gate.
			s.destructive(r, func(r chi.Router) {
				r.Method(http.MethodPost, "/{id}/stop", s.handle(s.containerLifecycle(dockerx.ActionStop)))
				r.Method(http.MethodPost, "/{id}/restart", s.handle(s.containerLifecycle(dockerx.ActionRestart)))
				r.Method(http.MethodPost, "/{id}/kill", s.handle(s.containerLifecycle(dockerx.ActionKill)))
				r.Method(http.MethodPost, "/{id}/recreate", s.handle(s.handleContainerRecreate))
				r.Method(http.MethodDelete, "/{id}", s.handle(s.handleContainerRemove))
				r.Method(http.MethodPost, "/prune", s.handle(s.handleContainerPrune))
			})
			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapTerminal))
				r.Method(http.MethodGet, "/{id}/exec", s.handle(s.handleContainerExec))
			})
		})

		r.Route("/images", func(r chi.Router) {
			r.Method(http.MethodGet, "/", s.handle(s.handleImageList))
			// Registered above /{id} so chi matches the literal segment
			// first — otherwise "updates" is read as an image id.
			r.Method(http.MethodGet, "/updates", s.handle(s.handleImageUpdates))
			r.Method(http.MethodGet, "/{id}", s.handle(s.handleImageDetail))
			r.Method(http.MethodGet, "/{id}/raw", s.handle(s.handleImageRaw))
			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapServiceControl))
				r.Method(http.MethodGet, "/pull", s.handle(s.handleImagePull))
				r.Method(http.MethodPost, "/{id}/tag", s.handle(s.handleImageTag))
				r.Method(http.MethodGet, "/build", s.handle(s.handleImageBuild))
			})
			s.destructive(r, func(r chi.Router) {
				r.Method(http.MethodDelete, "/{id}", s.handle(s.handleImageRemove))
				r.Method(http.MethodPost, "/prune", s.handle(s.handleImagePrune))
			})
		})

		r.Route("/volumes", func(r chi.Router) {
			r.Method(http.MethodGet, "/", s.handle(s.handleVolumeList))
			r.Method(http.MethodGet, "/{name}", s.handle(s.handleVolumeInspect))
			r.Method(http.MethodGet, "/{name}/raw", s.handle(s.handleVolumeRaw))
			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapServiceControl))
				r.Method(http.MethodPost, "/", s.handle(s.handleVolumeCreate))
			})
			s.destructive(r, func(r chi.Router) {
				r.Method(http.MethodDelete, "/{name}", s.handle(s.handleVolumeRemove))
				r.Method(http.MethodPost, "/prune", s.handle(s.handleVolumePrune))
			})
		})

		r.Route("/networks", func(r chi.Router) {
			r.Method(http.MethodGet, "/", s.handle(s.handleNetworkList))
			// What this Engine can create a network with, read now.
			r.Method(http.MethodGet, "/drivers", s.handle(s.handleNetworkDrivers))
			// The previews read what a change would disturb and change
			// nothing; the mutations below refuse what they block.
			r.Method(http.MethodGet, "/prune", s.handle(s.handleNetworkPrunePreview))
			r.Method(http.MethodGet, "/{id}", s.handle(s.handleNetworkInspect))
			// The Engine's own inspect document, for the page's Inspect view.
			r.Method(http.MethodGet, "/{id}/raw", s.handle(s.handleNetworkRaw))
			r.Method(http.MethodGet, "/{id}/removal", s.handle(s.handleNetworkRemovalPreview))
			r.Method(http.MethodGet, "/{id}/connect", s.handle(s.handleNetworkConnectPreview))
			r.Method(http.MethodGet, "/{id}/disconnect", s.handle(s.handleNetworkDisconnectPreview))
			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapServiceControl))
				r.Method(http.MethodPost, "/", s.handle(s.handleNetworkCreate))
				// Reversible in one click, and the fix for the commonest
				// Docker problem there is, so it is not behind a typed
				// phrase — the cost of getting it wrong is reconnecting.
				r.Method(http.MethodPost, "/{id}/connect", s.handle(s.handleNetworkConnect))
				r.Method(http.MethodPost, "/{id}/disconnect", s.handle(s.handleNetworkDisconnect))
			})
			s.destructive(r, func(r chi.Router) {
				r.Method(http.MethodDelete, "/{id}", s.handle(s.handleNetworkRemove))
				r.Method(http.MethodPost, "/prune", s.handle(s.handleNetworkPrune))
			})
		})

		r.Route("/stacks", func(r chi.Router) {
			r.Method(http.MethodGet, "/", s.handle(s.handleStackList))
			r.Method(http.MethodGet, "/{name}", s.handle(s.handleStackDetail))
			r.Method(http.MethodGet, "/{name}/config", s.handle(s.handleStackConfig))
			// Where each published port of the stack is reached from, as a
			// container's routes say it for one container.
			r.Method(http.MethodGet, "/{name}/routes", s.handle(s.handleStackRoutes))
			// What a deploy would do, and what the last few did. Read-only:
			// the preview changes nothing and the history is a record.
			r.Method(http.MethodGet, "/{name}/preview", s.handle(s.handleStackPreview))
			r.Method(http.MethodGet, "/{name}/deployments", s.handle(s.handleStackDeployments))
			r.Method(http.MethodGet, "/{name}/deployments/{id}", s.handle(s.handleStackDeployment))
			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapServiceControl), httpx.RequireCapability(auth.CapSystemAdmin))
				r.Method(http.MethodPost, "/{name}/up", s.handle(s.stackAction(dockerx.ComposeUp)))
				r.Method(http.MethodPost, "/{name}/start", s.handle(s.stackAction(dockerx.ComposeStart)))
				r.Method(http.MethodPost, "/{name}/pull", s.handle(s.stackAction(dockerx.ComposePull)))
				r.Method(http.MethodPost, "/{name}/build", s.handle(s.stackAction(dockerx.ComposeBuild)))
				// Compatibility for callers that start over a socket. New
				// consoles POST once and watch /jobs/{id}/stream.
				r.Method(http.MethodGet, "/{name}/run", s.handle(s.handleStackRun))
				r.Method(http.MethodPost, "/{name}/validate", s.handle(s.handleStackValidate))
			})
			r.Group(func(r chi.Router) {
				// Editing a compose file is editing a file on the server, and
				// is gated as one. Creating a stack writes a new one.
				r.Use(httpx.RequireCapability(auth.CapFileWrite), httpx.RequireCapability(auth.CapSystemAdmin))
				r.Method(http.MethodPut, "/{name}/config", s.handle(s.handleStackConfigWrite))
				r.Method(http.MethodPost, "/", s.handle(s.handleStackCreate))
			})
			s.destructive(r, func(r chi.Router) {
				r.Method(http.MethodPost, "/{name}/down", s.handle(s.stackAction(dockerx.ComposeDown)))
				r.Method(http.MethodPost, "/{name}/stop", s.handle(s.stackAction(dockerx.ComposeStop)))
				r.Method(http.MethodPost, "/{name}/restart", s.handle(s.stackAction(dockerx.ComposeRestart)))
				r.Method(http.MethodPost, "/{name}/update", s.handle(s.stackAction(dockerx.ComposeUpdate)))
				r.Method(http.MethodPost, "/{name}/recreate", s.handle(s.stackAction(dockerx.ComposeRecreate)))
			})
		})

		// What each category of cleanup holds and what removing it costs.
		// Reading it is safe for anyone who can read the disk page.
		r.Method(http.MethodGet, "/cleanup/preview", s.handle(s.handleCleanupPreview))

		s.destructive(r, func(r chi.Router) {
			r.Method(http.MethodPost, "/prune", s.handle(s.handlePruneAll))
			r.Method(http.MethodPost, "/build-cache/prune", s.handle(s.handleBuildCachePrune))
			// The category-selected sweep uses the same destructive gate as prune.
			r.Method(http.MethodPost, "/cleanup", s.handle(s.handleCleanupRun))
		})
	})
}

// dockerMissing is Docker not having the object asked about.
func dockerMissing(raw string) error {
	return httpx.Err(http.StatusNotFound, "not_found",
		"Docker does not have that object.").
		Because("It may have been removed since this page last loaded — by a compose deploy, a cleanup, or somebody in a shell.", raw).
		Retry()
}

// dockerErr turns a daemon error into something a person can act on.
//
// Docker's own messages are precise and frequently unreadable — "invalid
// reference format: repository name (library/sha256…) must be lowercase" is
// four true statements none of which is "you asked for an image by its id and
// something treated it as a name". The raw text is always kept, because an
// operator debugging this needs exactly what the daemon said; what is added is
// the reading of it.
func (s *Server) dockerErr(err error) error {
	raw := err.Error()
	lower := strings.ToLower(raw)

	switch {
	// First, by type: the SDK's text for a socket this process may not open
	// says "permission denied", and for one that is not there names nothing
	// the cases below know, so both used to read as Docker refusing.
	case dockerx.Unreachable(err):
		return httpx.Err(http.StatusServiceUnavailable, "docker_unavailable",
			"The Docker daemon is not reachable from this dashboard.").
			Because("The socket is not there, or this process cannot read it. On most hosts that is the daemon being stopped, or the dashboard's container not having /var/run/docker.sock mounted.", raw).
			Retry()

	// Ours, not the daemon's: a replacement of the container is under way,
	// waiting on its stop or its start, and a second one would read it set
	// aside under its parking name.
	case errors.Is(err, dockerx.ErrBeingReplaced):
		return httpx.Err(http.StatusConflict, "being_replaced",
			"That container is being replaced already.").
			Because("Another replacement of it, from this page, a database page or another tab, has not finished. Wait for it, then look again.", raw).
			Retry()

	case strings.Contains(lower, "no such"):
		return dockerMissing(raw)

	case strings.Contains(lower, "invalid reference format"):
		return httpx.Err(http.StatusBadRequest, "invalid_reference",
			"That image name is not one Docker will accept.").
			Because("A Docker reference is lower-case, and an image id (sha256:…) is not a name — asking for one as though it were produces exactly this message, with 'library/' prepended by the daemon.", raw)

	case strings.Contains(lower, "conflict") && strings.Contains(lower, "in use"):
		return httpx.Err(http.StatusConflict, "in_use",
			"Docker will not remove that while something is using it.").
			Because("Removing it would leave whatever depends on it broken, so the daemon refuses. The panel lists what is using it.", raw)

	case strings.Contains(lower, "already in use") || strings.Contains(lower, "conflict"):
		return httpx.Err(http.StatusConflict, "conflict",
			"Something with that name already exists.").
			Because("Docker names are unique per kind. Pick another name, or remove the existing object first.", raw)

	case strings.Contains(lower, "port is already allocated") || strings.Contains(lower, "address already in use"):
		return httpx.Err(http.StatusConflict, "port_taken",
			"That host port is already taken.").
			Because("Another container or a process on the host is bound to it. The Ports page lists what holds each one.", raw)

	case strings.Contains(lower, "no space left"):
		return httpx.Err(http.StatusInsufficientStorage, "no_space",
			"The server has run out of disk.").
			Because("Docker could not write what it needed. The Disk panel shows what is reclaimable, and the cleanup preview shows what removing each part would cost.", raw)

	case strings.Contains(lower, "permission denied"), strings.Contains(lower, "access denied"):
		return httpx.Err(http.StatusForbidden, "denied",
			"Docker refused the operation.").
			Because("Either the daemon's own permissions, or a registry asking for credentials this dashboard does not hold.", raw)

	// The Engine says "No such container" of most objects but "network X not
	// found" of a network, which read as Docker refusing (a 502) on every
	// network route until the error's kind was asked as well. Asked after the
	// refusals: a registry's "pull access denied … does not exist" comes back
	// as the same kind, and is a refusal to say, not a missing object.
	case cerrdefs.IsNotFound(err):
		return dockerMissing(raw)

	case strings.Contains(lower, "context deadline exceeded"), strings.Contains(lower, "timeout"):
		return httpx.Err(http.StatusGatewayTimeout, "timeout",
			"Docker did not answer in time.").
			Because("A daemon walking a large layer or a slow registry can take longer than the request allows. Nothing was necessarily left half-done — check the object's current state before retrying.", raw).
			Retry()

	default:
		return httpx.Err(http.StatusBadGateway, "docker_error",
			"Docker refused the operation.").
			Because("The daemon's own explanation is below.", raw)
	}
}

func (s *Server) handleDockerPing(w http.ResponseWriter, r *http.Request) error {
	httpx.JSON(w, http.StatusOK, s.modules.docker.Ping(r.Context()))
	return nil
}

func (s *Server) handleDockerInfo(w http.ResponseWriter, r *http.Request) error {
	info, err := s.modules.docker.Info(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	// The daemon's labels and a mirror's or a proxy's address are read as a
	// container's are.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		dockerx.WithholdInfo(&info)
	}
	httpx.JSON(w, http.StatusOK, info)
	return nil
}

func (s *Server) handleDockerDiskUsage(w http.ResponseWriter, r *http.Request) error {
	du, err := s.modules.docker.DiskUsage(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.JSON(w, http.StatusOK, du)
	return nil
}

func (s *Server) handleContainerList(w http.ResponseWriter, r *http.Request) error {
	all, err := httpx.QueryBoolOr(r, "all", true)
	if err != nil {
		return err
	}
	if r.URL.Query().Get("view") == "summary" {
		return s.containerSummary(w, r, all)
	}
	ctx := s.modules.docker.WithInventorySnapshot(r.Context())
	list, err := s.modules.docker.ListContainers(ctx, all)
	if err != nil {
		return s.dockerErr(err)
	}
	list = s.markDashboardsOwnContainers(list)
	// A command line and a label carry credentials as the environment does
	// (`--requirepass`, Traefik's basic auth users), and the listing is every
	// container's at once; below system.admin they are withheld here, as the
	// detail withholds them (dockerx.WithheldContainer).
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		list = dockerx.WithheldContainers(list)
	}
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

// Overview and Backups need only the counts and product marks. A separate
// wire type omits commands, mount paths and all but the two product labels.
func (s *Server) containerSummary(w http.ResponseWriter, r *http.Request, all bool) error {
	list, err := s.modules.docker.ListContainerSummaries(r.Context(), all)
	if err != nil {
		return s.dockerErr(err)
	}
	type summary struct {
		ID      string            `json:"id"`
		Name    string            `json:"name"`
		Image   string            `json:"image"`
		State   string            `json:"state"`
		Stack   string            `json:"composeStack,omitempty"`
		Service string            `json:"composeService,omitempty"`
		Labels  map[string]string `json:"labels,omitempty"`
	}
	out := make([]summary, len(list))
	for i, c := range list {
		var labels map[string]string
		for _, key := range []string{"org.opencontainers.image.title", "org.opencontainers.image.source"} {
			if value := c.Labels[key]; value != "" {
				if labels == nil {
					labels = make(map[string]string, 2)
				}
				labels[key] = value
			}
		}
		out[i] = summary{
			ID: c.ID, Name: c.Name, Image: c.Image, State: c.State,
			Stack: c.ComposeStack, Service: c.ComposeSvc, Labels: dockerx.MaskLabels(labels),
		}
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

func (s *Server) handleContainerInspect(w http.ResponseWriter, r *http.Request) error {
	detail, err := s.modules.docker.Inspect(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	// Every authenticated role may read container detail, and a container's
	// environment routinely holds the master key, database passwords and
	// deploy credentials. Anyone below system.admin gets them redacted here,
	// on the server, so a readonly API token cannot lift them either.
	//
	// This raises the cost of reading a secret; it does not make it
	// impossible, and it was never meant to be read as though it did. Below
	// system.admin the same values are still reachable through the compose
	// file at /docker/stacks/{name}/config, through /files/read within
	// JD_FILE_ROOTS, and through a deploy run's log. Every role sees
	// everything on this box by design — see Roles in SECURITY.md — and
	// narrowing that is a decision about the product, not about this
	// handler. The decision, and what narrowing it would take, are in
	// docs/internal/security/invariants.md ("What a role is").
	//
	// Which variables the image already set is read from the image under the
	// container, cached per image id. A failed read leaves the split out and
	// every variable reads as the container's own, which is what the page
	// showed before it knew.
	imageEnv, err := s.modules.docker.ImageEnv(r.Context(), detail.ImageID)
	if err != nil {
		imageEnv = nil
	}
	envView(detail, imageEnv, httpx.MustPrincipal(r).Can(auth.CapSystemAdmin))
	httpx.JSON(w, http.StatusOK, detail)
	return nil
}

// envView splits a container's environment into what its image set and what
// it was given, then redacts it for a principal below system.admin. The split
// compares the real values, so it runs first; below admin a credential is
// never named as the image's, since that would say its hidden value equals the
// image's hidden one. Below admin the command line, the entrypoint, the
// arguments, the labels and the annotations are read for credentials too
// (dockerx.WithholdDetail): `--requirepass` is the environment's password
// one field over.
func envView(detail *dockerx.ContainerDetail, imageEnv []string, admin bool) {
	if imageEnv != nil {
		detail.ImageEnv = dockerx.ImageEnvKeys(detail.Env, imageEnv)
	}
	if !admin {
		detail.Env = dockerx.RedactEnv(detail.Env)
		if detail.ImageEnv != nil {
			detail.ImageEnv = dockerx.KeysNotRedacted(detail.ImageEnv, detail.Env)
		}
		dockerx.WithholdDetail(detail)
	}
}

// statsMaxAge is how old the shared sampler's previous reading may be and
// still be differenced against. The Runtime page polls every ten seconds; past
// this the CPU is reported as not ready instead of as a long average.
const statsMaxAge = 30 * time.Second

// maxStatsIDs bounds the ids query so one request cannot fan out into an
// arbitrary number of stats reads.
const maxStatsIDs = 64

// handleContainerStatsAll reads one stats sample for the running containers,
// or only for those named by the optional ids query: comma-separated container
// ids, each the full id or a prefix of at least twelve characters.
func (s *Server) handleContainerStatsAll(w http.ResponseWriter, r *http.Request) error {
	want, err := parseStatsIDs(r.URL.Query().Get("ids"))
	if err != nil {
		return err
	}
	// The daemon's plain listing: the table-oriented one inspects every
	// running container for limits and uptime that nothing here reads.
	list, err := s.modules.docker.ListRunning(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	// The shared sampler, not a fresh one: a single request has no previous
	// sample of its own to difference against, and would answer 0% for every
	// container. It is not the recorder's — that one keeps its own baseline —
	// so the first call reports cpuReady=false, and so does one that follows
	// the previous call by more than statsMaxAge.
	stats, err := s.modules.dockerStats.Sample(r.Context(), selectStatsIDs(list, want))
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.JSON(w, http.StatusOK, stats)
	return nil
}

// parseStatsIDs reads the ids query. An empty value means every container.
func parseStatsIDs(raw string) ([]string, error) {
	if raw == "" {
		return nil, nil
	}
	parts := strings.Split(raw, ",")
	if len(parts) > maxStatsIDs {
		return nil, httpx.BadRequest("ids names at most %d containers", maxStatsIDs)
	}
	for _, id := range parts {
		if len(id) < 12 || len(id) > 64 || strings.Trim(id, "0123456789abcdef") != "" {
			return nil, httpx.BadRequest("ids must be comma-separated container ids of at least 12 hex characters")
		}
	}
	return parts, nil
}

// selectStatsIDs returns the full ids of the running containers, narrowed to
// those matching one of want when it is set.
func selectStatsIDs(list []dockerx.Container, want []string) []string {
	ids := make([]string, 0, len(list))
	for _, c := range list {
		if c.State != "running" {
			continue
		}
		if want != nil && !slices.ContainsFunc(want, func(w string) bool { return strings.HasPrefix(c.ID, w) }) {
			continue
		}
		ids = append(ids, c.ID)
	}
	return ids
}

// handleContainerStatsHistory answers what a container was doing before you
// looked at it.
//
// The live stats socket, like the host one, only ever describes the time since
// the panel was opened — so a container that was OOM-killed at 03:00, or that
// pinned a core for twenty minutes overnight, left nothing behind anywhere in
// the dashboard. This reads the series the metrics recorder has been keeping.
//
// The path parameter may be a container id or a name. History is keyed by
// name, because a compose redeploy replaces the container with a new id and
// the series has to continue across that; an id is resolved to its name first.
func (s *Server) handleContainerStatsHistory(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.metrics.Enabled() {
		return httpx.Err(http.StatusServiceUnavailable, "metrics_history_disabled",
			"metrics history is not being recorded on this host (JD_METRICS_RETENTION=0)")
	}
	ref := httpx.URLParam(r, "id")
	if ref == "" {
		return httpx.BadRequest("a container id or name is required")
	}
	// By its name, as the history is kept, and by its id, so a rename does
	// not start the chart again. One that no longer exists cannot be
	// inspected; its history is exactly what someone asking about it wants,
	// so the reference is read as its name.
	name, id := ref, ""
	if detail, err := s.modules.docker.Inspect(r.Context(), ref); err == nil && detail.Name != "" {
		name, id = detail.Name, detail.ID
	}
	from, to, points, err := historyWindow(r)
	if err != nil {
		return err
	}
	series, err := s.modules.metrics.ContainerRange(r.Context(), name, id, from, to, points)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, series)
	return nil
}

// handleContainerSparklines gives the container table a trend per row.
//
// One request for every container rather than one per row: a host running
// forty containers would otherwise answer a page load with forty queries to
// draw forty thumbnails, which is how a monitoring feature turns into the load
// it exists to watch.
//
// Registered above /{id}/stats/history so chi matches the literal segment
// first — otherwise "stats" would be read as a container id.
func (s *Server) handleContainerSparklines(w http.ResponseWriter, r *http.Request) error {
	if !s.modules.metrics.Enabled() {
		return httpx.Err(http.StatusServiceUnavailable, "metrics_history_disabled",
			"metrics history is not being recorded on this host (JD_METRICS_RETENTION=0)")
	}
	from, to, points, err := historyWindow(r)
	if err != nil {
		return err
	}
	// A hard ceiling on the width regardless of what was asked for: this
	// endpoint draws thumbnails, and a hundred points in a forty-pixel chart
	// is bandwidth spent on pixels that do not exist.
	if points > 60 {
		points = 60
	}
	lines, err := s.modules.metrics.Sparklines(r.Context(), from, to, points)
	if err != nil {
		return httpx.Internal(err)
	}
	httpx.JSON(w, http.StatusOK, lines)
	return nil
}

// handleContainerStream is the `docker stats`-equivalent feed backing the
// container table: one shared sampling loop, all running containers.
func (s *Server) handleContainerStream(w http.ResponseWriter, r *http.Request) error {
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	updates, unsubscribe := s.modules.docker.SubscribeContainers()
	defer unsubscribe()
	// The listing's rule: every reader's update is the same value, so a
	// reader below system.admin is sent a copy with the credentials withheld.
	admin := httpx.MustPrincipal(r).Can(auth.CapSystemAdmin)
	for {
		select {
		case <-ctx.Done():
			return nil
		case update, ok := <-updates:
			if !ok {
				return nil
			}
			if update.Err != nil {
				conn.SendError(update.Err.Error())
				return nil
			}
			var data any = update.Stats
			if update.Kind != "stats" {
				// Which are the dashboard's, said on a copy (the listing's rule).
				list := s.markDashboardsOwnContainers(update.Containers)
				if !admin {
					list = dockerx.WithheldContainers(list)
				}
				data = list
			}
			if err := conn.Send(update.Kind, data); err != nil {
				return nil
			}
		}
	}
}

func (s *Server) handleContainerStatStream(w http.ResponseWriter, r *http.Request) error {
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	out := make(chan dockerx.ContainerStats, 8)
	go func() {
		defer close(out)
		if err := s.modules.docker.StatsStream(ctx, httpx.URLParam(r, "id"), out); err != nil {
			conn.SendError(err.Error())
		}
	}()
	for st := range out {
		if err := conn.Send("stats", st); err != nil {
			return nil
		}
	}
	return nil
}

func (s *Server) containerLifecycle(action dockerx.LifecycleAction) httpx.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		id := httpx.URLParam(r, "id")
		var timeout *int
		params := httpx.Query(r)
		seconds := params.Int("timeout", 10, -1, math.MaxInt32)
		if err := params.Err(); err != nil {
			return err
		}
		if params.String("timeout") != "" {
			timeout = &seconds
		}
		detail, err := s.runContainerAction(r.Context(), id, action, timeout)
		if err != nil {
			return err
		}
		httpx.SetAudit(r, "docker.container."+string(action), detail.Name,
			map[string]any{"id": id, "image": detail.Image})
		httpx.NoContent(w)
		return nil
	}
}

// runContainerAction is what a container's start, stop, restart and the rest
// do, for the buttons in the browser and for a linked site's commands alike.
// It records nothing: each caller writes the audit entry in its own terms.
//
// No typed phrase on stop, restart or kill. They are the three most pressed
// buttons in a Docker panel and every one of them is undone by pressing start,
// so a typing exercise in front of them bought nothing and cost the phrase its
// meaning everywhere else. The dialog still names the container, which is what
// stops the mis-clicked row.
func (s *Server) runContainerAction(ctx context.Context, id string, action dockerx.LifecycleAction, timeout *int) (*dockerx.ContainerDetail, error) {
	detail, err := s.modules.docker.Inspect(ctx, id)
	if err != nil {
		return nil, s.dockerErr(err)
	}
	if err := s.modules.docker.Lifecycle(ctx, id, action, timeout); err != nil {
		return nil, s.dockerErr(err)
	}
	return detail, nil
}

func (s *Server) handleContainerRemove(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	detail, err := s.modules.docker.Inspect(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	// No typed phrase: a container is a process plus a spec, and this panel can
	// render both back as a docker run line or a compose service. What would
	// not survive is data written inside the container rather than to a volume
	// — which is a finding Diagnose already raises, on the container, before
	// anybody reaches this button.
	query := httpx.Query(r)
	force, volumes := query.Bool("force"), query.Bool("volumes")
	if err := query.Err(); err != nil {
		return err
	}
	if err := s.modules.docker.RemoveContainer(r.Context(), id, force, volumes); err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.container.remove", detail.Name,
		map[string]any{"id": id, "force": force, "removeVolumes": volumes})
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleContainerPrune(w http.ResponseWriter, r *http.Request) error {
	space, deleted, err := s.modules.docker.PruneContainers(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.container.prune", "", map[string]any{"deleted": len(deleted), "reclaimed": space})
	httpx.JSON(w, http.StatusOK, dockerx.PruneReport{Kind: "containers", SpaceReclaimed: space, Items: deleted})
	return nil
}

// handleContainerExec bridges a browser terminal to a shell inside the
// container. This is root-equivalent access to the host in practice, so the
// session is logged the moment it opens rather than at close, when a crashed
// process might have swallowed the record.
func (s *Server) handleContainerExec(w http.ResponseWriter, r *http.Request) error {
	params := httpx.Query(r)
	rowsParam := params.Int("rows", 24, 0, 65535)
	colsParam := params.Int("cols", 80, 0, 65535)
	if err := params.Err(); err != nil {
		return err
	}
	id := httpx.URLParam(r, "id")
	detail, err := s.modules.docker.Inspect(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	p := httpx.MustPrincipal(r)
	// The shell and account are what make an exec session root-equivalent inside the
	// container, so the trail names them rather than only the container.
	s.recordAudit(r, "docker.container.exec.open", detail.Name, map[string]any{
		"id": id, "cmd": r.URL.Query().Get("cmd"), "user": r.URL.Query().Get("user"),
	})

	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)

	q := r.URL.Query()
	var cmd []string
	if c := q.Get("cmd"); c != "" {
		cmd = strings.Fields(c)
	}
	sess, err := s.modules.docker.Exec(ctx, id, cmd, q.Get("user"),
		uint(rowsParam), uint(colsParam))
	if err != nil {
		conn.SendError(err.Error())
		return nil
	}
	defer sess.Close()

	go func() {
		buf := make([]byte, 8192)
		for {
			n, err := sess.Conn.Read(buf)
			if n > 0 {
				if err := conn.WriteBinary(buf[:n]); err != nil {
					cancel()
					return
				}
			}
			if err != nil {
				if err != io.EOF {
					conn.SendError(err.Error())
				}
				cancel()
				return
			}
		}
	}()

	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			break
		}
		// Control frames are JSON; everything else is raw keystrokes. A
		// resize is the only control message an exec session needs.
		if len(data) > 0 && data[0] == '{' {
			var ctrl struct {
				Type string `json:"type"`
				Rows uint   `json:"rows"`
				Cols uint   `json:"cols"`
			}
			if json.Unmarshal(data, &ctrl) == nil && ctrl.Type == "resize" {
				sess.Resize(ctx, ctrl.Rows, ctrl.Cols)
				continue
			}
		}
		if _, err := sess.Conn.Write(data); err != nil {
			break
		}
	}
	s.recordAudit(r, "docker.container.exec.close", detail.Name,
		map[string]any{"id": id, "user": p.Username()})
	return nil
}

func (s *Server) handleImageList(w http.ResponseWriter, r *http.Request) error {
	all, err := httpx.QueryBool(r, "all")
	if err != nil {
		return err
	}
	list, err := s.modules.docker.ListImages(r.Context(), all)
	if err != nil {
		return s.dockerErr(err)
	}
	// An image's labels are read as a container's are (dockerx.MaskLabels).
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		withheld := make([]dockerx.Image, len(list))
		for i := range list {
			withheld[i] = dockerx.WithheldImage(list[i])
		}
		list = withheld
	}
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

// handleImagePull streams layer progress over a socket; a pull of a large
// image otherwise looks indistinguishable from a hung request.
func (s *Server) handleImagePull(w http.ResponseWriter, r *http.Request) error {
	ref := dockerx.ImageRef(r.URL.Query().Get("ref"))
	if ref == "" {
		return httpx.BadRequest("ref query parameter is required")
	}
	s.recordAudit(r, "docker.image.pull", ref, nil)

	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	out := make(chan dockerx.PullProgress, 32)
	done := make(chan error, 1)
	go func() { done <- s.modules.docker.PullImage(ctx, ref, out); close(out) }()
	for msg := range out {
		if err := conn.Send("progress", msg); err != nil {
			cancel()
			break
		}
	}
	if err := <-done; err != nil && ctx.Err() == nil {
		conn.SendError(err.Error())
		return nil
	}
	conn.Send("done", map[string]string{"ref": ref})
	return nil
}

func (s *Server) handleImageRemove(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	// No typed phrase: an image is reproducible — it came from a registry or a
	// Dockerfile this dashboard can rebuild. Pruning uses ordinary confirmation too.
	//
	// The tag is resolved before the removal rather than after, because after
	// it there is nothing left to resolve it from — and a trail saying which
	// image went is worth more than one holding a bare digest.
	force, err := httpx.QueryBool(r, "force")
	if err != nil {
		return err
	}
	// Forcing is how an id several names point at is removed whole. Docker's
	// force also takes an image a stopped container was made from, which
	// leaves that container unable to start again, so a forced removal is
	// refused here while any container uses the image, whoever asks: the
	// page reads that again before it forces, but its answer can be a
	// moment old, and an API client need not have asked at all.
	if force {
		users, err := s.modules.docker.ImageUsers(r.Context(), id)
		if err != nil {
			return s.dockerErr(err)
		}
		if len(users) > 0 {
			return httpx.Err(http.StatusConflict, "in_use", fmt.Sprintf(
				"%d %s made from this image, so it is not removed; remove %s first",
				len(users), pluralWord(len(users), "container was", "containers were"),
				pluralWord(len(users), "it", "them")))
		}
	}
	name := s.imageName(r.Context(), id)
	res, err := s.modules.docker.RemoveImage(r.Context(), id, force, true)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.image.remove", name, map[string]any{"id": id, "result": res})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

func (s *Server) handleImagePrune(w http.ResponseWriter, r *http.Request) error {
	all, err := httpx.QueryBool(r, "all")
	if err != nil {
		return err
	}
	rep, err := s.modules.docker.PruneImages(r.Context(), all)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.image.prune", "", map[string]any{"all": all, "reclaimed": rep.SpaceReclaimed})
	httpx.JSON(w, http.StatusOK, rep)
	return nil
}

// handleVolumeList joins the volume list to the containers using each one.
//
// The join is what makes the delete button honest. Docker counts a stopped
// container's mount as a use and its prune keeps that volume; what a prune
// destroys is a volume nothing mounts at all — most often the data of a
// stack taken down with `docker compose down`, which removed the containers
// and left the volumes. Naming the users, running or not, is what lets the
// page tell those apart.
func (s *Server) handleVolumeList(w http.ResponseWriter, r *http.Request) error {
	list, err := s.modules.docker.ListVolumesWithUsers(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	// Labels are read below system.admin as a container's are.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		for i := range list {
			list[i].Labels = dockerx.MaskLabels(list[i].Labels)
		}
	}
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

func (s *Server) handleVolumeInspect(w http.ResponseWriter, r *http.Request) error {
	v, err := s.modules.docker.VolumeDetail(r.Context(), httpx.URLParam(r, "name"))
	if err != nil {
		return s.dockerErr(err)
	}
	// A volume's driver options carry what a container's labels can: a CIFS
	// or SSHFS share's `o` holds its password. Below system.admin they and
	// the labels are read as a container's labels are.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		v.Options = dockerx.MaskLabels(v.Options)
		v.Labels = dockerx.MaskLabels(v.Labels)
	}
	httpx.JSON(w, http.StatusOK, v)
	return nil
}

func (s *Server) handleVolumeRemove(w http.ResponseWriter, r *http.Request) error {
	name := httpx.URLParam(r, "name")
	httpx.SetAudit(r, "docker.volume.remove", name, nil)
	force, err := httpx.QueryBool(r, "force")
	if err != nil {
		return err
	}
	// Older clients send no body. A supplied identity must match as a whole,
	// including the empty mount type of a plain local volume.
	var req *struct {
		Expected dockerx.VolumeIdentity `json:"expected"`
	}
	if err := httpx.DecodeOptionalJSON(r, &req); err != nil {
		return err
	}
	var expected *dockerx.VolumeIdentity
	if req != nil {
		expected = &req.Expected
		if expected.Name != name || expected.CreatedAt == "" || expected.Driver == "" {
			return httpx.BadRequest("the expected volume must include its name, creation time and driver")
		}
	}
	if err := s.modules.docker.RemoveVolumeIfUnchanged(r.Context(), name, force, expected); err != nil {
		if errors.Is(err, dockerx.ErrVolumeChanged) {
			return httpx.Err(http.StatusConflict, "volume_changed",
				"The volume changed. Review it again before deleting it.")
		}
		return s.dockerErr(err)
	}
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleVolumePrune(w http.ResponseWriter, r *http.Request) error {
	rep, err := s.modules.docker.PruneVolumes(r.Context())
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.volume.prune", "", map[string]any{"deleted": rep.Items})
	httpx.JSON(w, http.StatusOK, rep)
	return nil
}

// handleNetworkList joins the network list to the containers attached to each
// one, for the same reason handleVolumeList does.
//
// Docker's network listing leaves the container map empty — only an inspect
// fills it — so the count this page used to show was structurally zero for
// every network on every host, and the delete dialog read "nothing is attached
// to it" over a network carrying a running stack.
func (s *Server) handleNetworkList(w http.ResponseWriter, r *http.Request) error {
	var self string
	var wg sync.WaitGroup
	wg.Go(func() { self = s.runningSelfProject(r.Context()) })
	list, err := s.modules.docker.ListNetworks(r.Context())
	wg.Wait()
	if err != nil {
		return s.dockerErr(err)
	}
	s.annotateNetworkOwners(r.Context(), list, self)
	// Labels are read below system.admin as a container's are.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		for i := range list {
			list[i].Labels = dockerx.MaskLabels(list[i].Labels)
		}
	}
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

// handleNetworkInspect returns the network and, more usefully, who is on it
// and what name each of them answers to. "These two containers cannot see each
// other" is the commonest Docker problem there is and its answer is nearly
// always here.
func (s *Server) handleNetworkInspect(w http.ResponseWriter, r *http.Request) error {
	var self string
	var wg sync.WaitGroup
	wg.Go(func() { self = s.runningSelfProject(r.Context()) })
	n, err := s.modules.docker.NetworkDetail(r.Context(), httpx.URLParam(r, "id"))
	wg.Wait()
	if err != nil {
		return s.dockerErr(err)
	}
	networks := []dockerx.Network{n.Network}
	s.annotateNetworkOwners(r.Context(), networks, self)
	n.Owner = networks[0].Owner
	for i := range n.Members {
		n.Members[i].Dashboard = self != "" && n.Members[i].Stack == self
	}
	// Labels and driver options are read below system.admin as a
	// container's labels are.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		n.Labels = dockerx.MaskLabels(n.Labels)
		n.Options = dockerx.MaskLabels(n.Options)
	}
	httpx.JSON(w, http.StatusOK, n)
	return nil
}

// handleNetworkRaw is a network's escape hatch, as handleContainerRaw is a
// container's: the Engine's inspect document as it is, which the page reads
// both as settings and whole, so the two never disagree about a field.
func (s *Server) handleNetworkRaw(w http.ResponseWriter, r *http.Request) error {
	doc, err := s.modules.docker.NetworkRaw(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		redactRawNetwork(doc)
	}
	httpx.JSON(w, http.StatusOK, doc)
	return nil
}

// redactRawNetwork withholds what may carry a credential in a network's
// inspect document, as the typed inspect withholds it (handleNetworkInspect):
// its labels, its driver's options and its address driver's options, each
// read as labels (dockerx.MaskLabels). A swarm network's verbose services and
// a member's name or addresses carry none, and are left as they are.
func redactRawNetwork(doc map[string]any) {
	rawLabels(doc, "Labels")
	rawLabels(doc, "Options")
	if ipam, ok := doc["IPAM"].(map[string]any); ok {
		rawLabels(ipam, "Options")
	}
}

func (s *Server) handleNetworkRemove(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	ctx, cancel := timeoutCtx(r, networkDependencyTimeout)
	defer cancel()
	deps, err := s.networkDependencies(ctx, id)
	if err != nil {
		return err
	}
	// No typed phrase: a network holds no data. What a removal does break —
	// a stopped container that names it, a deployment that owns it — is
	// what the preview lists, and what it blocks is refused here too.
	conflicts := s.removalConflicts(ctx, deps)
	if dockerx.Blocking(conflicts) {
		return conflictRefusal(conflicts)
	}
	if err := s.modules.docker.RemoveNetwork(ctx, deps.Network.ID); err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.network.remove", deps.Network.Name, map[string]any{"id": deps.Network.ID, "acknowledged": conflictCodes(conflicts)})
	httpx.NoContent(w)
	return nil
}

// imageName is an image's first tag, or a short id for one that was never
// tagged. It falls back to the id it was given rather than failing, so a caller
// always has something readable to name the image with.
func (s *Server) imageName(ctx context.Context, id string) string {
	images, err := s.modules.docker.ListImages(ctx, true)
	if err != nil {
		return shortID(id)
	}
	for _, img := range images {
		if img.ID != id && !strings.HasPrefix(img.ID, id) {
			continue
		}
		if len(img.RepoTags) > 0 && img.RepoTags[0] != "<none>:<none>" {
			return img.RepoTags[0]
		}
		return shortID(img.ID)
	}
	return shortID(id)
}

func shortID(id string) string { return dockerx.ShortID(id) }

func (s *Server) handleStackList(w http.ResponseWriter, r *http.Request) error {
	// One listing of the containers for the stacks and the word on which is
	// the dashboard's own: a read, so a snapshot serves both.
	ctx := s.modules.docker.WithInventorySnapshot(r.Context())
	list, err := s.listStacks(ctx)
	if err != nil {
		return s.dockerErr(err)
	}
	s.markDashboardsOwnStacks(ctx, list)
	httpx.JSON(w, http.StatusOK, list)
	return nil
}

// listStacks is every stack, with the jobs among their containers that ran
// and are done settled from the event log (dockerx.SettleFinishedJobs), so
// the list and a stack's page say the same of a migration that ran once.
// The log is read only when some service has exited.
func (s *Server) listStacks(ctx context.Context) ([]dockerx.ComposeStack, error) {
	stacks, err := s.modules.docker.ListStacks(ctx, s.Cfg.ComposeRoots)
	if err != nil || s.modules.dockerEvents == nil {
		return stacks, err
	}
	for _, st := range stacks {
		for _, svc := range st.Services {
			if svc.State == "exited" {
				dockerx.SettleFinishedJobs(stacks, s.modules.dockerEvents.Find(stackEventsRead,
					dockerx.EventFilter{Kinds: []string{"container"}}))
				return stacks, nil
			}
		}
	}
	return stacks, nil
}

// stackEventsRead is how many of the log's newest container events settle
// the stacks' finished jobs: the whole ring.
const stackEventsRead = 2000

func (s *Server) handleStackConfig(w http.ResponseWriter, r *http.Request) error {
	stack, err := s.findStack(r, httpx.URLParam(r, "name"))
	if err != nil {
		return err
	}
	file, err := s.stackComposeFile(stack)
	if err != nil {
		return err
	}
	// files is every file compose reads for the stack, in order, of which
	// path is the first and the one the editor opens: a stack started with
	// several -f files says so rather than looking like one file.
	httpx.JSON(w, http.StatusOK, map[string]any{"path": file.Path, "files": stack.ConfigFiles,
		"content": file.Content, "revision": contentguard.Revision(file.Content)})
	return nil
}

func (s *Server) findStack(r *http.Request, name string) (*dockerx.ComposeStack, error) {
	return s.findStackIn(r.Context(), name)
}

func (s *Server) findStackIn(ctx context.Context, name string) (*dockerx.ComposeStack, error) {
	stacks, err := s.listStacks(ctx)
	if err != nil {
		return nil, s.dockerErr(err)
	}
	for i := range stacks {
		if stacks[i].Name == name {
			return &stacks[i], nil
		}
	}
	return nil, httpx.ErrNotFound
}

// findStackByFolder is the stack a page address kept from before 0.9.22
// names: a folder found on disk listed then by its own name (My.Blog) and
// lists now by the one compose gives its project (myblog). Only the stack's
// page reads it, to land on the stack and move to its name; an action, a log
// or a site's restart names a stack exactly, as the list does, so a folder's
// name is never a second name to act on a stack by. Exactly one stack may be
// that folder.
func (s *Server) findStackByFolder(ctx context.Context, name string) (*dockerx.ComposeStack, error) {
	stacks, err := s.listStacks(ctx)
	if err != nil {
		return nil, s.dockerErr(err)
	}
	for i := range stacks {
		if stacks[i].Name == name {
			return &stacks[i], nil
		}
	}
	var found *dockerx.ComposeStack
	for i := range stacks {
		if stacks[i].WorkingDir == "" || filepath.Base(stacks[i].WorkingDir) != name {
			continue
		}
		if found != nil {
			return nil, httpx.ErrNotFound
		}
		found = &stacks[i]
	}
	if found == nil {
		return nil, httpx.ErrNotFound
	}
	return found, nil
}

func (s *Server) stackAction(action dockerx.ComposeAction) httpx.Handler {
	return func(w http.ResponseWriter, r *http.Request) error {
		if err := requireComposeAdmin(r); err != nil {
			return err
		}
		name := httpx.URLParam(r, "name")
		async, err := httpx.QueryBool(r, "async")
		if err != nil {
			return err
		}
		service := r.URL.Query().Get("service")
		who := httpx.AuditEntry(r)
		who.Action, who.Target = "docker.stack."+string(action), name
		httpx.SetAudit(r, who.Action, name, nil)
		stack, err := s.checkStackAction(r.Context(), name, action, service,
			func() error { return httpx.RequireTypedConfirmation(w, r, name) })
		if err != nil {
			if ownStackRefusal(err) {
				httpx.SetAudit(r, who.Action, name, map[string]any{"refused": "the dashboard's own stack"})
			}
			return err
		}
		job, err := s.startComposeJob(context.Background(), stack, action, service, who, "")
		if err != nil {
			return err
		}
		detail := map[string]any{"jobId": job.ID, "dir": stack.WorkingDir, "service": service}
		httpx.SetAudit(r, who.Action, name, detail)
		diagnosticPrivate(w)
		if async {
			httpx.JSON(w, http.StatusAccepted, job)
			return nil
		}
		res, err := s.waitCompose(r.Context(), job, action)
		if err != nil {
			return err
		}
		detail["exitCode"] = res.ExitCode
		httpx.SetAudit(r, who.Action, name, detail)
		status := http.StatusOK
		if res.ExitCode != 0 {
			status = http.StatusBadGateway
		}
		httpx.JSON(w, status, res)
		return nil
	}
}

// A linked command owns the job. Its deadline stops Compose, then the
// command waits for cleanup and the outcome before reporting to the peer.
func (s *Server) runStackAction(ctx context.Context, actor, commandID, name string, action dockerx.ComposeAction, service string, confirm func() error) (*dockerx.ComposeStack, *dockerx.ComposeResult, error) {
	stack, err := s.checkStackAction(ctx, name, action, service, confirm)
	if err != nil {
		return nil, nil, err
	}
	who := audit.Entry{Username: actor, Actor: actor, Method: "LINK", Action: "docker.stack." + string(action), Target: name}
	job, err := s.startComposeJob(ctx, stack, action, service, who, commandID)
	if err != nil {
		return nil, nil, err
	}
	res, err := s.waitCompose(context.WithoutCancel(ctx), job, action)
	if ctx.Err() != nil && (err != nil || res.ExitCode != 0) {
		return stack, nil, ctx.Err()
	}
	return stack, res, err
}

// checkStackAction runs before a job or a deployment record exists. A
// caller with no way to collect a required phrase cannot skip it.
func (s *Server) checkStackAction(ctx context.Context, name string, action dockerx.ComposeAction, service string, confirm func() error) (*dockerx.ComposeStack, error) {
	stack, err := s.findStackIn(ctx, name)
	if err != nil {
		return nil, err
	}
	if err := s.refuseDashboardsOwnStack(ctx, stack); err != nil {
		return nil, err
	}
	if !stack.Managed {
		return nil, httpx.BadRequest("stack %q has no compose file on disk that this dashboard can reach", name)
	}
	if action == dockerx.ComposeDown && service != "" {
		return nil, httpx.BadRequest("Down removes the whole stack and cannot target a service")
	}
	if service != "" && !dockerx.ValidComposeService(service) {
		// Refused before anything is written down: it reaches compose's argv
		// after the verb, where one starting with a dash is an option.
		return nil, httpx.BadRequest("%q is not a compose service name", service)
	}
	// One answer to "which of these interrupts a running service", shared
	// with the streaming runner so the socket cannot become a way around
	// the confirmation the POST demands.
	if composeNeedsPhrase(action) {
		if confirm == nil {
			return nil, httpx.Err(http.StatusForbidden, "confirmation_required",
				"this action needs the stack's name typed in confirmation")
		}
		if err := confirm(); err != nil {
			return nil, err
		}
	}
	project := dockerx.StackActionProject(stack)
	if err := project.Check(); err != nil {
		// What the containers' labels record does not check out; nothing
		// runs, and the reason is the reader's to fix on disk.
		return nil, httpx.Wrap(http.StatusUnprocessableEntity, "compose_refused", err)
	}
	return stack, nil
}

func (s *Server) handlePruneAll(w http.ResponseWriter, r *http.Request) error {
	query := httpx.Query(r)
	opts := dockerx.PruneOptions{
		ImagesAndCacheOnly: query.Bool("imagesAndCacheOnly"),
		Volumes:            query.Bool("volumes"),
		AllImages:          query.Bool("allImages"),
		// The build cache is the largest line on any server that builds, and
		// until 0.6.4 no route in the product could touch it: the dashboard
		// reported tens of gigabytes as reclaimable and had nothing to reclaim
		// it with. It is opt-in rather than always-on so the plain sweep still
		// means what its dialog says.
		BuildCache:    query.Bool("buildCache"),
		AllBuildCache: query.Bool("allBuildCache"),
	}
	// What a sweep removes is decided by these, so one that cannot be read
	// stops the sweep rather than narrowing or widening it.
	if err := query.Err(); err != nil {
		return err
	}
	if opts.ImagesAndCacheOnly && opts.Volumes {
		return httpx.BadRequest("imagesAndCacheOnly cannot remove volumes")
	}
	reports, err := s.modules.docker.PruneAll(r.Context(), opts)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.prune.all", "", map[string]any{
		"volumes": opts.Volumes, "allImages": opts.AllImages,
		"buildCache": opts.BuildCache, "imagesAndCacheOnly": opts.ImagesAndCacheOnly, "reports": reports,
	})
	httpx.JSON(w, http.StatusOK, reports)
	return nil
}

// handleBuildCachePrune is the one line of `docker system df` that had no
// button. BuildKit's cache is not in the image store, so neither the image
// prune nor the "prune everything" sweep reached it, and on a server that
// builds it is routinely the largest thing on the disk.
//
// Not typed: a cache is the definition of recoverable — the worst a wrong
// press costs is a slower next build.
func (s *Server) handleBuildCachePrune(w http.ResponseWriter, r *http.Request) error {
	// Defaults to the wide sweep, because the figure this dashboard puts on
	// screen is Docker's "reclaimable", which is what `-a` frees. A button
	// quoting one number and running the command for a smaller one is how the
	// last version of this feature came to look broken.
	all, err := httpx.QueryBoolOr(r, "all", true)
	if err != nil {
		return err
	}
	rep, err := s.modules.docker.PruneBuildCache(r.Context(), all)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.buildcache.prune", "",
		map[string]any{"all": all, "reclaimed": rep.SpaceReclaimed, "entries": len(rep.Items)})
	httpx.JSON(w, http.StatusOK, rep)
	return nil
}
