package api

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/audit"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/contentguard"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netsec"
	"github.com/Wayy01/Just-Dashboard/backend/internal/proxysvc"
	cerrdefs "github.com/containerd/errdefs"
	"github.com/gorilla/websocket"
)

// The write half of the Docker surface: creating containers, volumes and
// networks, editing and running compose stacks, building images, and the
// streaming endpoints that let an operator watch any of it happen.
//
// Everything here goes through the same chain as the rest of the API and adds
// two rules of its own, both because the Docker socket is root-equivalent:
//
//   - A container spec that is privileged, or that mounts a path from the
//     host, needs system.admin on top of service.control. Those two settings
//     are the documented way to turn "may run a container" into "owns the
//     server", and unlike the other fields there is no way to grant one
//     without the other. This is a check on the *content* of a request rather
//     than on its route, which the codebase already does once — dbx.Classify
//     deciding whether a SQL statement is destructive — and for the same
//     reason: the route cannot know.
//   - Every path a client supplies goes through files.Resolve, including the
//     ones that do not look like file operations: a bind-mount source, a
//     build context, a new stack's directory.

// containerSpecRequest is the create body. The spec is the whole of it; the
// wrapper exists so options that are about the request rather than the
// container (whether to wait for a pull) have somewhere to live later.
type containerSpecRequest struct {
	dockerx.ContainerSpec
}

func (s *Server) handleContainerCreate(w http.ResponseWriter, r *http.Request) error {
	var req containerSpecRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	spec := req.ContainerSpec
	// The mask the spec route shows below system.admin is never a value: a
	// container made from a read-back spec would run with it in its place.
	if field := dockerx.MaskedField(&spec); field != "" {
		return httpx.BadRequest("%s holds the mask shown in place of its value, not its value", field)
	}
	if err := s.authoriseSpec(r, &spec); err != nil {
		return err
	}

	// A pull can take minutes on a slow link, and the browser has already
	// been shown layer progress over the pull socket if it asked for it.
	ctx, cancel := timeoutCtx(r, 15*time.Minute)
	defer cancel()

	res, err := s.modules.docker.Create(ctx, spec, nil)
	if err != nil {
		if errors.Is(err, dockerx.ErrNameTaken) {
			return httpx.Err(http.StatusConflict, "name_taken", err.Error())
		}
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.container.create", res.Name, map[string]any{
		"image": spec.Image, "id": res.ID, "started": res.Started, "ports": res.Ports,
	})
	httpx.JSON(w, http.StatusCreated, res)
	return nil
}

// authoriseSpec applies the content-dependent capability check and resolves
// every host path the spec names.
//
// Bind mounts are resolved through files.Resolve rather than merely inspected:
// JD_FILE_ROOTS is what the operator configured as "the parts of this server
// the dashboard may touch", and a bind mount is the dashboard handing a
// container a piece of the filesystem. A deployment that narrowed the roots
// deliberately would otherwise find the restriction bypassable by mounting the
// same path into a container instead.
func (s *Server) authoriseSpec(r *http.Request, spec *dockerx.ContainerSpec) error {
	p := httpx.MustPrincipal(r)
	admin := p.Can(auth.CapSystemAdmin)

	if spec.Privileged && !admin {
		return httpx.Err(http.StatusForbidden, "requires_admin",
			"a privileged container can reach every device on the server and is equivalent to root on the host, so creating one needs an administrator")
	}
	if len(spec.CapAdd) > 0 && !admin {
		return httpx.Err(http.StatusForbidden, "requires_admin",
			"adding Linux capabilities to a container needs an administrator")
	}
	if len(spec.Devices) > 0 && !admin {
		return httpx.Err(http.StatusForbidden, "requires_admin",
			"giving a container a device from the server needs an administrator")
	}
	if spec.GPUs != nil && !admin {
		return httpx.Err(http.StatusForbidden, "requires_admin",
			"giving a container the server's GPUs needs an administrator")
	}
	if spec.Kept.WidensHostAccess() && !admin {
		return httpx.Err(http.StatusForbidden, "requires_admin",
			"this container has security options, shared namespaces, a runtime or device rules of its own, and a replacement that keeps them needs an administrator")
	}
	if spec.NetworkMode != "" && spec.NetworkMode != "bridge" && spec.NetworkMode != "default" && spec.NetworkMode != "none" && !admin {
		return httpx.Err(http.StatusForbidden, "requires_admin",
			"sharing a host or another container network namespace needs an administrator")
	}

	for index, device := range spec.Devices {
		if !filepath.IsAbs(device.Host) {
			return httpx.BadRequest("a host device path must be absolute")
		}
		resolved, err := s.modules.files.Resolve(device.Host)
		if err != nil {
			return httpx.Err(http.StatusForbidden, "outside_roots", "host device is outside the configured file roots")
		}
		spec.Devices[index].Host = resolved
	}
	for _, name := range spec.Networks {
		if admin || name == "bridge" || name == "none" {
			continue
		}
		network, err := s.modules.docker.InspectNetwork(r.Context(), name)
		if err != nil {
			return httpx.Err(http.StatusForbidden, "network_policy_unavailable", "the network driver could not be verified; retry when Docker is available")
		}
		if network.Driver != "bridge" && network.Driver != "overlay" {
			return httpx.Err(http.StatusForbidden, "requires_admin", "host, device-backed and custom network drivers need an administrator")
		}
	}
	for i, m := range spec.Mounts {
		if m.Type == "volume" || m.Type == "" {
			if m.Source != "" {
				volume, err := s.modules.docker.InspectVolume(r.Context(), m.Source)
				if err != nil && !cerrdefs.IsNotFound(err) {
					return httpx.Err(http.StatusForbidden, "volume_policy_unavailable", "the volume backing configuration could not be verified; retry when Docker is available")
				}
				if err == nil {
					if !admin && (volume.Driver != "local" || len(volume.Options) != 0) {
						return httpx.Err(http.StatusForbidden, "requires_admin", "using a volume with a custom driver or host mount options needs an administrator")
					}
					if admin {
						if err := s.authoriseVolumeOptions(r, volume.Driver, volume.Options); err != nil {
							return err
						}
					}
				}
			}
			continue
		}
		if m.Type != "bind" {
			continue
		}
		if !admin {
			return httpx.Err(http.StatusForbidden, "requires_admin",
				"mounting a folder from the server into a container needs an administrator. A managed volume does not, and is the better choice for data the container owns.")
		}
		// Checked before resolving: files.Resolve reads an empty path as the
		// first configured root, which would turn a blank field into a mount
		// of the whole of /srv — or of / on a default install.
		if !strings.HasPrefix(strings.TrimSpace(m.Source), "/") {
			return httpx.BadRequest("a folder to mount has to be an absolute path on the server")
		}
		resolved, err := s.modules.files.Resolve(m.Source)
		if err != nil {
			return httpx.BadRequest("%s is outside the paths this dashboard may reach", m.Source)
		}
		spec.Mounts[i].Source = resolved
	}
	return nil
}

// handleContainerPreview renders a spec as the command and the compose file
// that would produce it, without creating anything.
//
// The point is that the form is not a black box. Someone who has never run a
// container reads their own choices back as the line they would otherwise have
// had to type; someone who has been doing this for years checks the dashboard's
// arithmetic before letting it near their server. It is also how "save this as
// a stack" is built — the compose half is the file that gets written.
func (s *Server) handleContainerPreview(w http.ResponseWriter, r *http.Request) error {
	var req containerSpecRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	spec := req.ContainerSpec
	// Not authorised here: nothing is created, and refusing to *show* someone
	// the command for a privileged container while the create route explains
	// why it is refused would be a worse experience than showing both.
	httpx.SkipAudit(r)
	out := map[string]any{}
	// ?replacing=<id> previews the spec as that container's replacement:
	// with what the replacement keeps of it on its own (spec_carry.go), and
	// what it cannot keep, in plain words, before the old one goes.
	if id := strings.TrimSpace(r.URL.Query().Get("replacing")); id != "" {
		current, dropped, err := s.modules.docker.ReplacementSpec(r.Context(), id)
		if err != nil {
			return s.dockerErr(err)
		}
		spec.KeepHostSettings(current)
		if len(dropped) > 0 {
			out["dropped"] = dropped
		}
	}
	out["run"], out["compose"] = spec.RunCommand(), spec.ComposeService(spec.Name)
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// handleContainerSpec is the container read back for editing and replacing
// in place, which is all the Docker page asks it for: the names it answers by
// and its fixed addresses on each network, every volume it has, the ports it
// exposes beyond its image's.
func (s *Server) handleContainerSpec(w http.ResponseWriter, r *http.Request) error {
	spec, _, err := s.modules.docker.ReplacementSpec(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	// The same rule as container inspect: a spec carries the environment, the
	// command line, the health check, the labels and the log options, and
	// each of them can carry a credential.
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		dockerx.WithholdSpec(spec)
	}
	httpx.JSON(w, http.StatusOK, spec)
	return nil
}

func (s *Server) handleContainerRecreate(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	detail, err := s.modules.docker.Inspect(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	// No typed phrase: Recreate is the one destructive path built to be undone.
	// The old container is renamed aside and put back if anything after that
	// point fails, and it is only removed once the replacement is running.
	var opts dockerx.RecreateOptions
	if r.ContentLength > 0 {
		if err := httpx.DecodeJSON(r, &opts); err != nil {
			return err
		}
	}
	edited := opts.Spec != nil
	// The mask the spec route shows below system.admin is never a value: a
	// replacement holding it would lose the real one with the old container.
	// Only an administrator holds the destructive permission today, and reads
	// every value, so this holds the rule rather than the roles.
	if edited {
		if field := dockerx.MaskedField(opts.Spec); field != "" {
			return httpx.BadRequest("%s holds the mask shown in place of its value, not its value, and a replacement with it would lose the real one", field)
		}
	}
	// Read as a replacement reads it, and an edited spec given what no
	// request can carry (KeepHostSettings): a replacement keeps exactly what
	// the container had of the host, and is told what it cannot keep. By the
	// id the inspect resolved, not the name asked for: what is read and what
	// is replaced are one container even if the name moves in between.
	if detail.ID != "" {
		id = detail.ID
	}
	current, dropped, err := s.modules.docker.ReplacementSpec(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	if opts.Spec == nil {
		opts.Spec = current
	} else {
		opts.Spec.KeepHostSettings(current)
	}
	if err := s.authoriseSpec(r, opts.Spec); err != nil {
		return err
	}
	// The replacement changes the container, not whether it runs: a stopped
	// one is replaced and left stopped (created), whatever the spec says.
	opts.KeepRunState = true
	ctx, cancel := timeoutCtx(r, 15*time.Minute)
	defer cancel()

	res, err := s.modules.docker.Recreate(ctx, id, opts, nil)
	if err != nil {
		if errors.Is(err, dockerx.ErrComposeManaged) {
			// Not a failure to explain away: the stack is where this belongs,
			// and the code tells the UI to offer that button instead.
			return httpx.Err(http.StatusConflict, "compose_managed", err.Error())
		}
		return s.dockerErr(err)
	}
	if len(dropped) > 0 {
		res.Warnings = append(res.Warnings, "The replacement could not keep "+strings.Join(dropped, ", ")+".")
	}
	httpx.SetAudit(r, "docker.container.recreate", detail.Name, map[string]any{
		"id": id, "newId": res.ID, "pulled": opts.PullLatest, "edited": edited,
	})
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

func (s *Server) handleContainerRename(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	var req struct {
		Name string `json:"name"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	detail, err := s.modules.docker.Inspect(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	if err := s.modules.docker.Rename(r.Context(), id, req.Name); err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.container.rename", detail.Name, map[string]any{"id": id, "to": req.Name})
	httpx.NoContent(w)
	return nil
}

// handleContainerResources changes the limits on a container that is already
// running, without discarding its writable layer.
func (s *Server) handleContainerResources(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	var limits dockerx.ResourceLimits
	if err := httpx.DecodeJSON(r, &limits); err != nil {
		return err
	}
	if err := dockerx.ValidateResourceUpdate(limits); err != nil {
		return httpx.Refused(err)
	}
	detail, err := s.modules.docker.Inspect(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	warnings, err := s.modules.docker.UpdateResources(r.Context(), id, limits)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.container.resources", detail.Name, map[string]any{
		"id": id, "memoryMb": limits.MemoryMB, "cpus": limits.CPUs,
	})
	httpx.JSON(w, http.StatusOK, map[string]any{"warnings": warnings})
	return nil
}

// handleContainerRaw is the escape hatch: the Engine's own inspect output,
// unmodified.
//
// Every panel in this product is a chosen subset of something, and eventually
// somebody needs the field nobody chose. Portainer has this and it is the
// thing experienced operators reach for when they suspect the UI is lying to
// them — which is a reasonable suspicion to be able to check.
func (s *Server) handleContainerRaw(w http.ResponseWriter, r *http.Request) error {
	detail, err := s.modules.docker.InspectRaw(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		redactRawInspect(detail)
	}
	httpx.JSON(w, http.StatusOK, detail)
	return nil
}

// redactRawInspect withholds the credentials inside a decoded inspect
// document, as the typed view withholds them.
//
// The raw view would otherwise be a way around the redaction the typed view
// applies — the same secrets, one route over. It walks the places container
// inspect puts them, by their shape, rather than every string in the
// document: a blanket scrub would mangle labels and commands that
// legitimately contain the word "key". Config.Env by IsSecretEnv; Path with
// Args and Config.Entrypoint with Config.Cmd, each pair as the one argv it
// runs as, Config.Healthcheck.Test, and State.Error, which can quote the
// command, as command lines; Config.Labels, HostConfig.Annotations,
// HostConfig.LogConfig.Config and a mount's volume driver options and labels
// (HostConfig.Mounts[].VolumeOptions: a CIFS share's `o` holds its password)
// as labels (dockerx.MaskLabels).
func redactRawInspect(doc map[string]any) {
	rawArgv(rawField{doc, "Path"}, rawField{doc, "Args"})
	if state, ok := doc["State"].(map[string]any); ok {
		if text, ok := state["Error"].(string); ok {
			state["Error"] = dockerx.MaskCommandText(text)
		}
		// What a health check printed can quote what it ran with
		// (`curl -v` prints its Authorization header).
		if health, ok := state["Health"].(map[string]any); ok {
			runs, _ := health["Log"].([]any)
			for _, run := range runs {
				if entry, ok := run.(map[string]any); ok {
					if text, ok := entry["Output"].(string); ok {
						entry["Output"] = dockerx.MaskCommandText(text)
					}
				}
			}
		}
	}
	if host, ok := doc["HostConfig"].(map[string]any); ok {
		rawLabels(host, "Annotations")
		if logging, ok := host["LogConfig"].(map[string]any); ok {
			rawLabels(logging, "Config")
		}
		mounts, _ := host["Mounts"].([]any)
		for _, mount := range mounts {
			m, _ := mount.(map[string]any)
			volume, ok := m["VolumeOptions"].(map[string]any)
			if !ok {
				continue
			}
			rawLabels(volume, "Labels")
			if driver, ok := volume["DriverConfig"].(map[string]any); ok {
				rawLabels(driver, "Options")
			}
		}
	}
	if cfg, ok := doc["Config"].(map[string]any); ok {
		redactRawConfig(cfg)
	}
}

// redactRawImageInspect withholds what an image's inspect document carries:
// its Config as a container's is withheld, and the ContainerConfig the
// classic builder left beside it, which is the configuration of the build's
// last step (its Cmd is that step's instruction, its Env and Labels the
// image's own) and so holds the same credentials a second time. The image's
// history is the typed route's (dockerx.WithholdImageDetail).
func redactRawImageInspect(doc map[string]any) {
	for _, key := range []string{"Config", "ContainerConfig"} {
		if cfg, ok := doc[key].(map[string]any); ok {
			redactRawConfig(cfg)
		}
	}
}

// redactRawConfig withholds a Config block, a container's or an image's: the
// entrypoint with the command as the one argv they run as, the health check,
// each ONBUILD trigger as the Dockerfile line it is (dockerx.MaskBuildTrigger),
// the labels and the environment by IsSecretEnv. The triggers are an image's
// (`ONBUILD RUN curl -u …`, `ONBUILD ENV SECRET a b`): no typed route carries
// them, so the raw document is the one that must not.
func redactRawConfig(cfg map[string]any) {
	rawArgv(rawField{cfg, "Entrypoint"}, rawField{cfg, "Cmd"})
	if check, ok := cfg["Healthcheck"].(map[string]any); ok {
		rawArgv(rawField{check, "Test"})
	}
	if triggers, ok := cfg["OnBuild"].([]any); ok {
		for i, trigger := range triggers {
			if line, ok := trigger.(string); ok {
				triggers[i] = dockerx.MaskBuildTrigger(line)
			}
		}
	}
	rawLabels(cfg, "Labels")
	env, ok := cfg["Env"].([]any)
	if !ok {
		return
	}
	for i, entry := range env {
		line, ok := entry.(string)
		if !ok {
			continue
		}
		name, value, found := strings.Cut(line, "=")
		if found && dockerx.IsSecretEnv(name, value) {
			env[i] = name + "=" + dockerx.RedactedEnvValue
		}
	}
}

// rawField is one field of a decoded inspect document.
type rawField struct {
	parent map[string]any
	key    string
}

// rawArgv reads the fields as the one argv they run as (dockerx.MaskCommandParts):
// a list of strings as the Engine writes one, or a string (Path) as one word.
// A field that is neither is left as it is and read as no part of it.
func rawArgv(fields ...rawField) {
	parts := make([][]string, len(fields))
	for i, f := range fields {
		switch value := f.parent[f.key].(type) {
		case string:
			parts[i] = []string{value}
		case []any:
			words := make([]string, len(value))
			for k, item := range value {
				word, ok := item.(string)
				if !ok {
					words = nil
					break
				}
				words[k] = word
			}
			parts[i] = words
		}
	}
	masked := dockerx.MaskCommandParts(parts...)
	for i, f := range fields {
		if parts[i] == nil {
			continue
		}
		if _, ok := f.parent[f.key].(string); ok {
			f.parent[f.key] = masked[i][0]
			continue
		}
		out := make([]any, len(masked[i]))
		for k, word := range masked[i] {
			out[k] = word
		}
		f.parent[f.key] = out
	}
}

// rawLabels reads parent[key] as labels when it is a map of strings.
func rawLabels(parent map[string]any, key string) {
	labels, ok := parent[key].(map[string]any)
	if !ok {
		return
	}
	plain := make(map[string]string, len(labels))
	for name, value := range labels {
		if text, ok := value.(string); ok {
			plain[name] = text
		}
	}
	masked := dockerx.MaskLabels(plain)
	out := make(map[string]any, len(labels))
	for name, value := range labels {
		if text, ok := masked[name]; ok {
			out[name] = text
			continue
		}
		out[name] = value
	}
	parent[key] = out
}

// handleContainerChanges lists what the container has written to its own
// filesystem since it started from the image.
//
// This is the evidence behind the "data in the writable layer" finding: a
// container with a database in /var/lib/postgresql and no volume mounted there
// shows exactly that here, and that data is destroyed the next time the
// container is recreated. What a mount keeps is left out (WrittenChanges):
// docker diff lists every mount point as added, and the Storage tab's Not kept
// listed a volume's own folder as data the next recreate would lose.
func (s *Server) handleContainerChanges(w http.ResponseWriter, r *http.Request) error {
	changes, err := s.modules.docker.WrittenChanges(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.JSON(w, http.StatusOK, changes)
	return nil
}

// ---------------------------------------------------------------- images ---

func (s *Server) handleImageDetail(w http.ResponseWriter, r *http.Request) error {
	detail, err := s.modules.docker.InspectImage(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	// An image's baked-in environment carries secrets about as often as a
	// container's — a Dockerfile that turned a build ARG into an ENV is a
	// common enough mistake that this should not be the thing that publishes
	// it. Its history says the same `ENV` line again, and its command and
	// labels are read as a container's (dockerx.WithholdImageDetail).
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		dockerx.WithholdImageDetail(detail)
	}
	httpx.JSON(w, http.StatusOK, detail)
	return nil
}

// handleImageRaw is the Engine's own inspect document for an image, the image
// page's Inspect view. Below system.admin it is withheld as the typed view is
// (redactRawImageInspect), or the raw view would be the way round it.
func (s *Server) handleImageRaw(w http.ResponseWriter, r *http.Request) error {
	doc, err := s.modules.docker.InspectImageRaw(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		redactRawImageInspect(doc)
	}
	httpx.JSON(w, http.StatusOK, doc)
	return nil
}

// handleImageUpdates answers "is anything I am running out of date".
//
// Defaults to the images containers are actually using rather than every image
// on the host: an old layer nobody references is not news, and each answer
// costs a registry round trip.
func (s *Server) handleImageUpdates(w http.ResponseWriter, r *http.Request) error {
	force, err := httpx.QueryBool(r, "refresh")
	if err != nil {
		return err
	}
	var refs []string
	if raw := r.URL.Query().Get("refs"); raw != "" {
		refs = strings.Split(raw, ",")
	}
	ctx, cancel := timeoutCtx(r, 2*time.Minute)
	defer cancel()

	if len(refs) == 0 {
		httpx.JSON(w, http.StatusOK, s.modules.docker.CheckRunningUpdates(ctx, force))
		return nil
	}
	httpx.JSON(w, http.StatusOK, s.modules.docker.CheckUpdates(ctx, refs, force))
	return nil
}

func (s *Server) handleImageTag(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	var req struct {
		Tag string `json:"tag"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if strings.TrimSpace(req.Tag) == "" {
		return httpx.BadRequest("a tag is required")
	}
	if err := s.modules.docker.TagImage(r.Context(), id, req.Tag); err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.image.tag", id, map[string]any{"tag": req.Tag})
	httpx.NoContent(w)
	return nil
}

// handleImageBuild builds an image from a directory on this server and streams
// the output.
//
// The directory is the link between the git panel and Docker: a repository the
// dashboard already pulls is a build context, and the two features knowing
// about each other is the difference between "clone, then ssh in and build"
// and pressing a button. It is resolved through files.Resolve like any other
// client-supplied path.
func (s *Server) handleImageBuild(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	// Required explicitly: files.Resolve treats an empty path as the first
	// configured root, which would quietly make the build context the whole of
	// /srv — or of / on a default install.
	requested := strings.TrimSpace(q.Get("dir"))
	if requested == "" {
		return httpx.BadRequest("a directory to build from is required")
	}
	dir, err := s.modules.files.Resolve(requested)
	if err != nil {
		return httpx.BadRequest("%s is outside the paths this dashboard may reach", requested)
	}
	flags := httpx.Query(r)
	opts := dockerx.BuildOptions{
		Dir:        dir,
		Dockerfile: q.Get("dockerfile"),
		Tag:        q.Get("tag"),
		NoCache:    flags.Bool("noCache"),
		Pull:       flags.Bool("pull"),
		Target:     q.Get("target"),
	}
	if err := flags.Err(); err != nil {
		return err
	}
	if strings.TrimSpace(opts.Tag) == "" {
		return httpx.BadRequest("a name for the built image is required")
	}
	s.recordAudit(r, "docker.image.build", opts.Tag, map[string]any{"dir": dir})

	return s.streamLines(w, r, func(ctx context.Context, out chan<- dockerx.LogLine) (int, error) {
		return s.modules.docker.Build(ctx, opts, out)
	})
}

// --------------------------------------------------------------- volumes ---

func (s *Server) handleVolumeCreate(w http.ResponseWriter, r *http.Request) error {
	var spec dockerx.VolumeSpec
	if err := httpx.DecodeJSON(r, &spec); err != nil {
		return err
	}
	if err := s.authoriseVolumeOptions(r, spec.Driver, spec.Options); err != nil {
		return err
	}
	vol, err := s.modules.docker.CreateVolume(r.Context(), spec)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.volume.create", vol.Name, nil)
	httpx.JSON(w, http.StatusCreated, vol)
	return nil
}

// -------------------------------------------------------------- networks ---

func (s *Server) handleNetworkCreate(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		dockerx.NetworkSpec
		IPAMReservationIDs []string `json:"ipamReservationIds,omitempty"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	spec, err := dockerx.NormalizeNetworkSpec(req.NetworkSpec)
	if err != nil {
		return httpx.Wrap(http.StatusBadRequest, "invalid_network", err)
	}
	if err := s.authoriseNetworkSpec(r, spec); err != nil {
		return err
	}
	if err := s.checkNetworkDriver(r.Context(), spec); err != nil {
		return err
	}
	prefixes := make([]string, 0, len(spec.IPAM))
	for _, pool := range spec.IPAM {
		prefixes = append(prefixes, pool.Subnet)
	}
	handoff, err := s.beginIPAMOwnerHandoff(r, req.IPAMReservationIDs, "docker_network", spec.Name, prefixes)
	if err != nil {
		return err
	}
	httpx.SetAudit(r, "docker.network.create", spec.Name, map[string]any{"driver": spec.Driver, "ipamReservations": req.IPAMReservationIDs})
	net, err := s.modules.docker.CreateNetwork(r.Context(), spec)
	warning := s.finishIPAMOwnerHandoff(handoff, func() string {
		if net != nil {
			return net.ID
		}
		return ""
	}(), err)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.network.create", net.Name, map[string]any{"driver": net.Driver, "ipamReservations": req.IPAMReservationIDs, "ipamWarning": warning})
	httpx.JSON(w, http.StatusCreated, struct {
		*dockerx.Network
		IPAMWarning string `json:"ipamWarning,omitempty"`
	}{net, warning})
	return nil
}

func (s *Server) handleNetworkConnect(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	var req struct {
		Container string   `json:"container"`
		Aliases   []string `json:"aliases,omitempty"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Container == "" {
		return httpx.BadRequest("a container is required")
	}
	req.Aliases = cleanAliases(req.Aliases)
	ctx, cancel := timeoutCtx(r, networkDependencyTimeout)
	defer cancel()
	deps, err := s.networkDependencies(ctx, id, req.Container)
	if err != nil {
		return err
	}
	conflicts := dockerx.PreviewConnect(deps, req.Container, req.Aliases)
	if dockerx.Blocking(conflicts) {
		return conflictRefusal(conflicts)
	}
	// The change goes to the container the preview judged, by its full ID.
	target := deps.Container(req.Container).ID
	if err := s.modules.docker.ConnectNetwork(ctx, deps.Network.ID, target, req.Aliases); err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.network.connect", deps.Network.Name, map[string]any{"id": deps.Network.ID, "container": req.Container, "containerId": target, "aliases": req.Aliases, "acknowledged": conflictCodes(conflicts)})
	httpx.NoContent(w)
	return nil
}

func (s *Server) handleNetworkDisconnect(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	var req struct {
		Container string `json:"container"`
		Force     bool   `json:"force,omitempty"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if req.Container == "" {
		return httpx.BadRequest("a container is required")
	}
	ctx, cancel := timeoutCtx(r, networkDependencyTimeout)
	defer cancel()
	deps, err := s.networkDependencies(ctx, id, req.Container)
	if err != nil {
		return err
	}
	// The dashboard's own containers, the shared ingress and a deployment's
	// database links are refused here as well as in the preview, so no
	// client can detach them by skipping it.
	conflicts := dockerx.PreviewDisconnect(deps, req.Container)
	if dockerx.Blocking(conflicts) {
		return conflictRefusal(conflicts)
	}
	// The container the preview judged, or a stale endpoint whose container
	// the Engine says is gone — what a forced disconnect exists for.
	var target string
	if c := deps.Container(req.Container); c != nil {
		target = c.ID
	} else if stale, ok := deps.StaleEndpoint(req.Container); ok {
		target = stale
	}
	if err := s.modules.docker.DisconnectNetwork(ctx, deps.Network.ID, target, req.Force); err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.network.disconnect", deps.Network.Name, map[string]any{"id": deps.Network.ID, "container": req.Container, "containerId": target, "force": req.Force, "acknowledged": conflictCodes(conflicts)})
	httpx.NoContent(w)
	return nil
}

// networkPruneSkip is a reviewed network a prune did not remove, and why.
type networkPruneSkip struct {
	ID     string `json:"id"`
	Name   string `json:"name,omitempty"`
	Reason string `json:"reason"`
}

// handleNetworkPrune removes the reviewed networks: the ids the operator
// confirmed from GET /docker/networks/prune, each rechecked now and removed
// only while it is still removable. Without ids it removes every network
// that is removable now. It never runs the Engine's own prune, which also
// takes networks stopped containers still name.
func (s *Server) handleNetworkPrune(w http.ResponseWriter, r *http.Request) error {
	var req struct {
		IDs []string `json:"ids"`
	}
	if r.ContentLength != 0 {
		if err := httpx.DecodeJSON(r, &req); err != nil {
			return err
		}
	}
	ctx, cancel := timeoutCtx(r, 2*networkDependencyTimeout)
	defer cancel()
	candidates, err := s.pruneCandidates(ctx)
	if err != nil {
		return err
	}
	byID := map[string]dockerx.PruneCandidate{}
	wanted := req.IDs
	for _, c := range candidates {
		byID[c.ID] = c
		if req.IDs == nil && c.Removable {
			wanted = append(wanted, c.ID)
		}
	}
	out := struct {
		dockerx.PruneReport
		Skipped []networkPruneSkip `json:"skipped"`
	}{PruneReport: dockerx.PruneReport{Kind: "networks", Items: []string{}}, Skipped: []networkPruneSkip{}}
	for _, id := range wanted {
		candidate, ok := byID[id]
		switch {
		case !ok:
			out.Skipped = append(out.Skipped, networkPruneSkip{ID: id, Reason: "It is no longer unused, or no longer exists."})
			continue
		case !candidate.Removable:
			out.Skipped = append(out.Skipped, networkPruneSkip{ID: id, Name: candidate.Name, Reason: firstConflict(candidate.Conflicts)})
			continue
		}
		if err := s.modules.docker.RemoveNetwork(ctx, id); err != nil {
			out.Skipped = append(out.Skipped, networkPruneSkip{ID: id, Name: candidate.Name, Reason: err.Error()})
			continue
		}
		out.Items = append(out.Items, candidate.Name)
	}
	httpx.SetAudit(r, "docker.network.prune", "", map[string]any{"deleted": out.Items, "requested": req.IDs, "skipped": len(out.Skipped)})
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

func firstConflict(conflicts []dockerx.NetworkConflict) string {
	for _, level := range []string{dockerx.ConflictBlock, dockerx.ConflictWarn} {
		for _, c := range conflicts {
			if c.Level == level {
				return c.Message
			}
		}
	}
	return "It is not removable now."
}

// ---------------------------------------------------------------- stacks ---

// StackDetail is everything the stack page needs in one request: what compose
// declares, what is actually running, where the file is, and what else in the
// dashboard knows about that directory.
type StackDetail struct {
	dockerx.ComposeStack
	ConfigPath string `json:"configPath,omitempty"`
	// The declared service list lives on the embedded ComposeStack, together
	// with the state and summary derived from it. It used to be shadowed here,
	// which meant the detail view could replace the list with compose's
	// authoritative answer while everything computed from it — the state, the
	// orphan list, the "3/4 services" line — still described the weaker one.
	//
	// DeclaredError carries a compose file that no longer parses, which is
	// itself the most important thing to say about a stack.
	DeclaredError string `json:"declaredError,omitempty"`
	// Git and Files are the links out. A stack is a directory, and this
	// dashboard already has a file manager, a git panel and a terminal that
	// can each be pointed at it — knowing that a stack's directory is a
	// checkout with uncommitted changes is exactly the context somebody needs
	// before pressing redeploy.
	Git *StackGit `json:"git,omitempty"`
}

type StackGit struct {
	Path   string `json:"path"`
	Branch string `json:"branch,omitempty"`
	// Dirty and Behind are the two that change what a redeploy will do:
	// uncommitted edits in the working tree are what compose will actually
	// read, and commits behind the remote are what a pull would bring in
	// first.
	Dirty   bool   `json:"dirty"`
	Changes int    `json:"changes"`
	Ahead   int    `json:"ahead"`
	Behind  int    `json:"behind"`
	Commit  string `json:"commit,omitempty"`
	Subject string `json:"subject,omitempty"`
}

func (s *Server) handleStackDetail(w http.ResponseWriter, r *http.Request) error {
	name := httpx.URLParam(r, "name")
	ctx := s.modules.docker.WithReadSnapshot(r.Context())
	// By folder too, for an address kept from before stacks found on disk
	// were named as compose names them; the page moves to the name it sends.
	stack, err := s.findStackByFolder(ctx, name)
	if err != nil {
		return err
	}
	detail := StackDetail{ComposeStack: *stack}
	if own, err := s.dashboardsOwnStacks(ctx); err == nil {
		detail.Own = own(stack)
	}
	if path, err := dockerx.ComposeFileFor(stack); err == nil {
		detail.ConfigPath = path
	}
	if stack.Managed && httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		ctx, cancel := timeoutCtx(r, 45*time.Second)
		defer cancel()
		// The authoritative service list, which resolves includes, profiles,
		// extends and environment substitution, has the same administrator
		// boundary as other Compose evaluation. Other users retain the static
		// file-derived list from discovery without evaluating their YAML in
		// the backend's environment or exposing Compose's expanded errors.
		declared, err := s.modules.docker.DeclaredServices(ctx, dockerx.StackProject(stack))
		if err != nil {
			detail.DeclaredError = err.Error()
		} else {
			detail.ComposeStack.Declared = declared
			detail.ComposeStack.DeclaredSource = "compose"
			detail.Services = mergeDeclared(detail.Services, declared)
			// Total is the count of *declared* services, never of containers.
			// It used to be len(detail.Services), which folded orphans — a
			// container for a service the file no longer has — into the total
			// and made a stack with an orphan read as "4/5 up" forever.
			detail.Total = len(declared)
			detail.ComposeStack = dockerx.RestateStack(detail.ComposeStack)
		}
	}
	if stack.Managed {
		detail.Git = s.stackGit(r, stack.WorkingDir)
	}
	httpx.JSON(w, http.StatusOK, detail)
	return nil
}

// mergeDeclared adds a placeholder row for every service the compose file
// names that has no container.
func mergeDeclared(running []dockerx.ComposeService, declared []string) []dockerx.ComposeService {
	present := map[string]bool{}
	for _, svc := range running {
		present[svc.Name] = true
	}
	out := append([]dockerx.ComposeService{}, running...)
	for _, name := range declared {
		if present[name] {
			continue
		}
		out = append(out, dockerx.ComposeService{
			Name: name, State: "missing", Status: "declared but not created",
			Missing: true, Ports: []dockerx.Port{},
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// stackGit reports whether a stack's directory is a checkout and what state it
// is in. Best effort by design: git being unavailable, or the directory not
// being a repository, is the ordinary case and not worth an error.
//
// The repository root is resolved first, and both halves of that matter.
// `gitx.Summary` never fails — it fills in what it can for any directory at
// all — so without this every stack claimed to be a checkout, with an empty
// branch and a link to a repository that does not exist. And a stack that is a
// *subdirectory* of a repo has to link to the repo's root, because that is
// what the repository list is keyed by; linking to the subdirectory opens
// nothing.
func (s *Server) stackGit(r *http.Request, dir string) *StackGit {
	return s.stackGitIn(r.Context(), dir)
}

func (s *Server) stackGitIn(parent context.Context, dir string) *StackGit {
	if !s.modules.git.Available() {
		return nil
	}
	ctx, cancel := context.WithTimeout(parent, 15*time.Second)
	defer cancel()
	root, err := s.modules.git.Toplevel(ctx, dir)
	if err != nil {
		return nil
	}
	repo, err := s.modules.git.Summary(ctx, root)
	if err != nil || repo == nil {
		return nil
	}
	return &StackGit{
		Path:    root,
		Branch:  repo.Branch,
		Dirty:   repo.Dirty,
		Changes: repo.Changes,
		Ahead:   repo.Ahead,
		Behind:  repo.Behind,
		Commit:  repo.Head,
		Subject: repo.Subject,
	}
}

func (s *Server) handleStackValidate(w http.ResponseWriter, r *http.Request) error {
	if err := requireComposeAdmin(r); err != nil {
		return err
	}
	stack, err := s.findStack(r, httpx.URLParam(r, "name"))
	if err != nil {
		return err
	}
	var req struct {
		Content string `json:"content"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	httpx.SkipAudit(r)
	res, err := s.validateStackDraft(r.Context(), stack, req.Content)
	if err != nil {
		return httpx.Wrap(http.StatusBadGateway, "compose_failed", err)
	}
	httpx.JSON(w, http.StatusOK, res)
	return nil
}

// validateStackDraft checks a draft of the stack's compose file as Deploy
// will read it: in place of that file among the stack's others, with its
// project name and env files (dockerx.ValidateStackCompose). A stack with no
// compose file of its own to stand in for is checked in its folder alone.
func (s *Server) validateStackDraft(ctx context.Context, stack *dockerx.ComposeStack, content string) (*dockerx.ComposeValidation, error) {
	path, err := dockerx.ComposeFileFor(stack)
	if err != nil {
		return s.modules.docker.ValidateCompose(ctx, stack.WorkingDir, content)
	}
	return s.modules.docker.ValidateStackCompose(ctx, dockerx.StackProject(stack), path, content)
}

// handleStackConfigWrite replaces a stack's compose file.
//
// Validated before it is written, always: the file on disk currently works,
// and replacing it with one that does not parse turns every button on the
// stack page into an error message. The previous content is kept beside it —
// validation catches a broken file, not a correct file that says the wrong
// thing, and the second is only discovered after the stack comes back up
// wrong.
func (s *Server) handleStackConfigWrite(w http.ResponseWriter, r *http.Request) error {
	if err := requireComposeAdmin(r); err != nil {
		return err
	}
	stack, err := s.findStack(r, httpx.URLParam(r, "name"))
	if err != nil {
		return err
	}
	// A saved file is what the next `up` runs, and the dashboard's own is
	// its updater's: History's Restore saves through here too.
	if err := s.refuseDashboardsOwnStack(r.Context(), stack); err != nil {
		if ownStackRefusal(err) {
			httpx.SetAudit(r, "docker.stack.config.write", stack.Name,
				map[string]any{"refused": "the dashboard's own stack"})
		}
		return err
	}
	var req struct {
		Content          string  `json:"content"`
		ExpectedRevision *string `json:"expectedRevision,omitempty"`
		// Force writes a file compose rejects. Offered because compose
		// validates variable substitution too, and a file that is correct but
		// depends on an .env this process cannot read would otherwise be
		// unsaveable.
		Force bool `json:"force,omitempty"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if strings.TrimSpace(req.Content) == "" {
		return httpx.BadRequest("an empty compose file would leave this stack with nothing to run")
	}
	path, err := dockerx.ComposeFileFor(stack)
	if err != nil {
		return httpx.Err(http.StatusNotFound, "no_compose_file",
			"this stack has no compose file on disk that the dashboard can reach")
	}
	// files.Resolve on the path we are about to write, even though it came
	// from the daemon's own labels rather than from the client: an operator
	// who narrowed JD_FILE_ROOTS meant it, and a compose file outside them is
	// not ours to edit.
	resolved, err := s.modules.files.Resolve(path)
	if err != nil {
		return httpx.Err(http.StatusForbidden, "outside_roots",
			"this stack's compose file is outside the paths this dashboard may write to")
	}

	validation, err := s.validateStackDraft(r.Context(), stack, req.Content)
	if err != nil {
		return httpx.Wrap(http.StatusBadGateway, "compose_failed", err)
	}
	if !validation.Valid && !req.Force {
		return httpx.Err(http.StatusUnprocessableEntity, "compose_invalid", validation.Error)
	}
	if err := dockerx.WriteComposeFileChecked(resolved, req.Content, req.ExpectedRevision); err != nil {
		if errors.Is(err, contentguard.ErrConflict) {
			return httpx.Err(http.StatusConflict, "content_conflict", err.Error())
		}
		return httpx.Wrap(http.StatusInternalServerError, "write_failed", err)
	}
	httpx.SetAudit(r, "docker.stack.config.write", stack.Name, map[string]any{
		"path": resolved, "bytes": len(req.Content), "forced": !validation.Valid,
	})
	httpx.JSON(w, http.StatusOK, map[string]any{
		"path": resolved, "validation": validation, "revision": contentguard.Revision(req.Content),
		// Saving does not deploy. Compose reads the file on the next command,
		// so a saved edit changes nothing until the stack is brought up — and
		// a UI that implied otherwise would be the worst kind of wrong.
		"applied": false,
	})
	return nil
}

func (s *Server) handleStackCreate(w http.ResponseWriter, r *http.Request) error {
	if err := requireComposeAdmin(r); err != nil {
		return err
	}
	var req struct {
		Name    string `json:"name"`
		Dir     string `json:"dir,omitempty"`
		Content string `json:"content"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		return httpx.BadRequest("a name is required")
	}
	if !validStackName(name) {
		return httpx.BadRequest("a stack name may contain lower-case letters, digits, dashes and underscores")
	}
	dir := strings.TrimSpace(req.Dir)
	if dir == "" {
		roots := s.Cfg.ComposeRoots
		if len(roots) == 0 {
			return httpx.BadRequest("no compose roots are configured, so there is nowhere to put a new stack")
		}
		dir = filepath.Join(roots[0], name)
	}
	// Two checks, and they are different questions: files.Resolve asks
	// whether the dashboard may write there at all, and the compose-root test
	// asks whether a stack put there will ever be found again — the stack
	// list only discovers files under JD_COMPOSE_ROOTS, so a stack created
	// outside them would vanish from the UI the moment it was stopped.
	resolved, err := s.modules.files.Resolve(dir)
	if err != nil {
		return httpx.BadRequest("%s is outside the paths this dashboard may write to", dir)
	}
	if !underAnyRoot(resolved, s.Cfg.ComposeRoots) {
		return httpx.BadRequest(
			"a new stack has to live under one of the configured compose directories (%s), or the dashboard will not find it again",
			strings.Join(s.Cfg.ComposeRoots, ", "))
	}
	content := req.Content
	if strings.TrimSpace(content) == "" {
		content = dockerx.StarterCompose(name)
	}
	path, err := dockerx.NewStack(resolved, content)
	if err != nil {
		return httpx.Wrap(http.StatusBadRequest, "stack_exists", err)
	}
	httpx.SetAudit(r, "docker.stack.create", name, map[string]any{"path": path})
	httpx.JSON(w, http.StatusCreated, map[string]any{"name": name, "dir": resolved, "path": path})
	return nil
}

func validStackName(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	for i, r := range name {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
		case i > 0 && (r == '-' || r == '_'):
		default:
			return false
		}
	}
	return true
}

func underAnyRoot(path string, roots []string) bool {
	clean := filepath.Clean(path)
	for _, root := range roots {
		root = filepath.Clean(root)
		if clean == root || strings.HasPrefix(clean, root+string(filepath.Separator)) {
			return true
		}
	}
	return false
}

// handleStackRun is compose, watched rather than waited for.
//
// The action arrives as a query parameter rather than in the path because a
// WebSocket handshake is a GET with no body, and the alternative — a socket
// per action — would repeat the confirmation and capability logic six times.
// The destructive actions are checked here with the same phrase and the same
// budget the POST routes use, so the socket is not a way around either.
func (s *Server) handleStackRun(w http.ResponseWriter, r *http.Request) error {
	if err := requireComposeAdmin(r); err != nil {
		return err
	}
	name := httpx.URLParam(r, "name")
	stack, err := s.findStack(r, name)
	if err != nil {
		return err
	}
	action := dockerx.ComposeAction(r.URL.Query().Get("action"))
	if action == "" {
		action = dockerx.ComposeUp
	}
	// Held to the actions compose is run for before it names anything: the
	// audit entry is named for the action, and one the request made up would
	// be written down under the name it chose, as done.
	if !dockerx.KnownComposeAction(action) {
		s.refusedRunAudit(r, "docker.stack.run", name, http.StatusBadRequest, "not a compose action")
		return httpx.BadRequest("that is not a compose action this dashboard runs")
	}
	if err := s.refuseDashboardsOwnStack(r.Context(), stack); err != nil {
		if !ownStackRefusal(err) {
			return err
		}
		s.refusedRunAudit(r, "docker.stack."+string(action), name, http.StatusConflict, "the dashboard's own stack")
		if !websocket.IsWebSocketUpgrade(r) {
			return err
		}
		// Said on the socket, where the run console shows it: a refused
		// handshake reaches a browser's page only as a socket that would
		// not connect.
		return s.streamLines(w, r, func(context.Context, chan<- dockerx.LogLine) (int, error) { return -1, err })
	}
	if !stack.Managed {
		return httpx.BadRequest("stack %q has no compose file on disk that this dashboard can reach", name)
	}
	if composeIsDestructive(action) {
		p := httpx.MustPrincipal(r)
		if !p.Can(auth.CapDestructive) {
			return httpx.Err(http.StatusForbidden, "forbidden",
				"this action interrupts running services and needs the destructive capability")
		}
		if err := s.destrLim.Spend(p.Username(), "too many destructive actions; try again shortly"); err != nil {
			return err
		}
		// The websocket variant: a browser cannot set a header on an upgrade
		// request, so the phrase arrives as a query parameter here. wsx's
		// origin check is what replaces the header's cross-origin guarantee.
		if err := requireComposePhraseWS(w, r, action, name); err != nil {
			return err
		}
	} else if !httpx.MustPrincipal(r).Can(auth.CapServiceControl) {
		return httpx.Err(http.StatusForbidden, "forbidden", "this action needs the service.control capability")
	}

	service := r.URL.Query().Get("service")
	if service != "" && !dockerx.ValidComposeService(service) {
		return httpx.BadRequest("%q is not a compose service name", service)
	}
	s.recordAudit(r, "docker.stack."+string(action), name, map[string]any{
		"dir": stack.WorkingDir, "service": service, "streamed": true,
	})
	project := dockerx.StackProject(stack)
	if err := project.Check(); errors.Is(err, dockerx.ErrComposeProject) {
		// Refused before anything runs or is written down, and said on the
		// socket, where the run console shows it, rather than as a failed
		// upgrade the browser cannot read.
		return s.streamLines(w, r, func(context.Context, chan<- dockerx.LogLine) (int, error) { return -1, err })
	}
	// The state being replaced, written down before it is replaced. Docker
	// keeps no history of its own, so this is the only moment the previous
	// compose file and the digests that were actually running can be captured;
	// afterwards they are gone and "roll back" has no target.
	s.recordStackDeployment(r, stack, string(action))
	return s.streamLines(w, r, func(ctx context.Context, out chan<- dockerx.LogLine) (int, error) {
		return s.modules.docker.RunComposeStream(ctx, project, action, service, out)
	})
}

// recordStackDeployment snapshots a stack immediately before it is changed.
//
// Best effort by design: a stack whose compose file cannot be read is still
// worth deploying, and a history table that could fail a deploy would be a
// worse feature than no history at all. Failures are logged and dropped.
func (s *Server) recordStackDeployment(r *http.Request, stack *dockerx.ComposeStack, action string) {
	s.recordStackDeploymentAs(r.Context(), httpx.MustPrincipal(r).Username(), stack, action)
}

// recordStackDeploymentAs is recordStackDeployment for a caller that is not a
// request: the actor is whoever started the change.
func (s *Server) recordStackDeploymentAs(ctx context.Context, actor string, stack *dockerx.ComposeStack, action string) {
	if s.modules.dockerDeploys == nil || !composeChangesState(dockerx.ComposeAction(action)) {
		return
	}
	// Read as the config route reads it, so a record never holds a file a
	// reader of the stack could not open now.
	config := ""
	if file, err := s.stackComposeFile(stack); err == nil {
		config = file.Content
	}
	snap := s.modules.docker.SnapshotStack(ctx, stack, config)
	snap.OtherFiles, _ = s.stackOtherFiles(stack)
	snap.Action = action
	snap.Actor = actor
	snap.Source = "dashboard"
	snap.Result = "replaced"
	// Environment values are hashed, never stored: an .env file beside a
	// compose file holds every password the stack uses, and a history table is
	// exactly the wrong place for them.
	snap.EnvHash, _ = stackEnvHash(stack)
	if git := s.stackGitIn(ctx, stack.WorkingDir); git != nil {
		snap.GitCommit, snap.GitBranch, snap.GitDirty = git.Commit, git.Branch, git.Dirty
	}
	if _, err := s.modules.dockerDeploys.Record(ctx, snap); err != nil {
		s.Log.Warn("could not record stack deployment history", "stack", stack.Name, "error", err)
	}
}

// composeChangesState names the actions that replace what is running, which
// are the ones worth a history entry. Pulling an image or validating a file
// changes nothing and would fill the table with rows describing no change.
func composeChangesState(action dockerx.ComposeAction) bool {
	switch action {
	case dockerx.ComposeUp, dockerx.ComposeDown, dockerx.ComposeRestart,
		dockerx.ComposeUpdate, dockerx.ComposeRecreate, dockerx.ComposeStop,
		dockerx.ComposeStart:
		return true
	default:
		return false
	}
}

// composeIsDestructive names the actions that interrupt something already
// running. It is the single answer to "which of these needs confirming", used
// by both the socket and the POST routes so the two cannot drift apart.
func composeIsDestructive(action dockerx.ComposeAction) bool {
	switch action {
	case dockerx.ComposeDown, dockerx.ComposeStop, dockerx.ComposeRestart,
		dockerx.ComposeUpdate, dockerx.ComposeRecreate:
		return true
	default:
		return false
	}
}

// composeNeedsPhrase is deliberately narrower than composeIsDestructive.
//
// All five interrupt a running service, so all five keep the destructive
// capability, the tighter budget and the audit entry. Only `down` removes the
// containers, and only `down` is therefore typed for: stop, restart, update and
// recreate are the ordinary redeploy cycle, run several times in an afternoon,
// and asking for the stack's name each time is how an operator learns to type a
// stack name without reading which stack it is.
func composeNeedsPhrase(action dockerx.ComposeAction) bool {
	return action == dockerx.ComposeDown
}

// requireComposePhraseWS applies the same narrowing on the socket, so the two
// entry points cannot disagree about which actions ask.
func requireComposePhraseWS(w http.ResponseWriter, r *http.Request, action dockerx.ComposeAction, name string) error {
	if !composeNeedsPhrase(action) {
		return nil
	}
	return httpx.RequireTypedConfirmationWS(w, r, name)
}

// ---------------------------------------------------- events & diagnosis ---

// eventFilterFrom reads the feed's question from a request: the kinds and
// text the host feed narrows by, and the one container, compose project or
// network a container's, a stack's or a network's page is about.
func eventFilterFrom(q url.Values) (dockerx.EventFilter, error) {
	f := dockerx.EventFilter{
		Search: q.Get("search"), Container: q.Get("container"), Stack: q.Get("stack"), Network: q.Get("network"),
	}
	// Read as written: "network, " or "Network" names the network kind, where
	// compared as sent it named a kind no event has, and hid the joins.
	if raw := q.Get("kinds"); raw != "" {
		for _, kind := range strings.Split(raw, ",") {
			f.Kinds = append(f.Kinds, strings.ToLower(strings.TrimSpace(kind)))
		}
	}
	if f.Container != "" && !eventContainer.MatchString(f.Container) {
		return f, httpx.BadRequest("container must be a container's id or name")
	}
	if f.Stack != "" && !stackProject.MatchString(f.Stack) {
		return f, httpx.BadRequest("stack must be a compose project name")
	}
	// Docker holds a network's name to what it holds a container's to.
	if f.Network != "" && !eventContainer.MatchString(f.Network) {
		return f, httpx.BadRequest("network must be a network's id or name")
	}
	return f, nil
}

// withholdEvents withholds, below system.admin, the labels the events read
// for this request carry (dockerx.WithholdEvents).
func withholdEvents(r *http.Request, events []dockerx.Event) []dockerx.Event {
	if httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		return events
	}
	return dockerx.WithholdEvents(events)
}

// eventContainer is what Docker accepts as a container name, which an id is
// one of.
var eventContainer = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

func (s *Server) handleDockerEvents(w http.ResponseWriter, r *http.Request) error {
	q := r.URL.Query()
	filter, err := eventFilterFrom(q)
	if err != nil {
		return err
	}
	running, _, buffered := s.modules.dockerEvents.Status()
	events := s.modules.dockerEvents.Find(atoiDefault(q.Get("limit"), 200), filter)
	s.correlateEvents(r, events)
	withholdEvents(r, events)
	// Where the record shown starts, which is later than when the stream was
	// first followed once the ring has dropped its oldest events; absent
	// before it has been followed at all, rather than the year one.
	var since *time.Time
	if kept := s.modules.dockerEvents.KeptSinceFor(filter); !kept.IsZero() {
		since = &kept
	}
	httpx.JSON(w, http.StatusOK, map[string]any{
		"events": events,
		// A feed with nothing in it means one of two very different things,
		// and the client cannot tell them apart without this.
		"listening": running,
		"since":     since,
		"buffered":  buffered,
	})
	return nil
}

// correlateEvents answers "did something in this dashboard do that".
//
// Docker records what happened and never who asked, so an operator finding a
// container removed at 03:14 has no way to tell a colleague pressing a button
// from a cron job on the host from somebody in an SSH session. This dashboard
// writes down everything it does, and the two records can be laid against each
// other: an audit entry naming the same object within a few seconds of the
// event is almost certainly its cause.
//
// Almost. It is a time window and a name, not a causal link, so the match is
// reported as "likely" and the audit entry is offered for the operator to
// check rather than asserted as the reason.
func (s *Server) correlateEvents(r *http.Request, events []dockerx.Event) {
	s.correlateEventsWith(r, events, "docker.", eventCorrelationWindow,
		func(entry *audit.Entry, ev *dockerx.Event) bool {
			gap := ev.Time.Sub(entry.TS)
			if gap < 0 {
				gap = -gap
			}
			return gap <= eventCorrelationWindow && auditNames(entry, ev)
		})
}

// correlateEventsWith is the walk both feeds share: read the audit entries that
// could plausibly explain this batch, and hand each candidate pair to a matcher.
//
// `lead` is how far *before* an event an entry may sit. The host feed's window
// is symmetric — a container action and its audit entry are seconds apart in
// either order, because the entry is written when the request finishes and the
// event when the daemon acts. A deployment's is not (see
// correlateDeploymentEvents), which is the whole reason this is a parameter.
func (s *Server) correlateEventsWith(
	r *http.Request,
	events []dockerx.Event,
	action string,
	lead time.Duration,
	match func(*audit.Entry, *dockerx.Event) bool,
) {
	if len(events) == 0 || s.Audit == nil {
		return
	}
	oldest := events[len(events)-1].Time
	entries, _, err := s.Audit.List(r.Context(), audit.Filter{
		Action: action,
		Since:  oldest.Add(-lead),
		Limit:  500,
	})
	if err != nil {
		return
	}
	for i := range events {
		ev := &events[i]
		if ev.Trigger != nil {
			continue
		}
		for j := range entries {
			entry := &entries[j]
			if !entry.Success || !match(entry, ev) {
				continue
			}
			ev.Source = "dashboard"
			ev.Trigger = &dockerx.EventTrigger{
				AuditID: entry.ID, Action: entry.Action,
				Actor: entry.Username, Confidence: "likely",
			}
			break
		}
	}
}

// eventCorrelationWindow is how far apart an audit entry and a Docker event can
// be and still plausibly be the same act. A compose deploy takes seconds to
// reach the container it recreates; a minute is generous without being long
// enough to sweep in an unrelated action on the same object.
const eventCorrelationWindow = time.Minute

// auditNames reports whether an audit entry is about the object an event
// concerns. Audit targets are recorded as names where a name exists and as ids
// where one does not, and a stack action names the project every one of its
// containers is labelled with — so all three are checked.
func auditNames(entry *audit.Entry, ev *dockerx.Event) bool {
	if ev.Type == "network" {
		return auditNamesNetworkEvent(entry, ev)
	}
	target := strings.TrimSpace(entry.Target)
	if target == "" {
		return false
	}
	switch {
	case target == ev.Name, target == ev.ID, target == ev.Stack:
		return true
	case ev.ID != "" && strings.HasPrefix(ev.ID, target) && len(target) >= 12:
		return true
	case ev.Image != "" && target == ev.Image:
		return true
	default:
		return false
	}
}

// handleDockerEventStream follows the feed. The same question the list takes
// narrows it, so a container's page is told about its own restarts and not
// every other container's; asked nothing, it is the whole host's, as before.
func (s *Server) handleDockerEventStream(w http.ResponseWriter, r *http.Request) error {
	// Refused before the upgrade, where a bad parameter is still a 400.
	filter, err := eventFilterFrom(r.URL.Query())
	if err != nil {
		return err
	}
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	// Subscribed before the past is read, so an event recorded between the
	// two is sent rather than lost; one recorded in that moment arrives
	// twice, and every reader drops the second copy. For the question asked:
	// handed only what answers it, another network's joins or another
	// container's burst cannot fill its buffer and push its own out.
	events, unsubscribe := s.modules.dockerEvents.SubscribeFor(filter)
	defer unsubscribe()
	// The buffered past first, so a feed opened at 09:00 can still show the
	// container that died at 03:00. Sent when it is empty too, as `[]`: the
	// first frame is how a page knows the feed is live again after a drop,
	// and on a quiet host there was none until something happened.
	if err := conn.Send("events", withholdEvents(r, s.modules.dockerEvents.Find(200, filter))); err != nil {
		return nil
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case ev, ok := <-events:
			if !ok {
				return nil
			}
			if !filter.Match(ev) {
				continue
			}
			if err := conn.Send("events", withholdEvents(r, []dockerx.Event{ev})); err != nil {
				return nil
			}
		}
	}
}

// ---------------------------------------------------------------- shared ---

// streamLines is the shape every "watch a long command run" endpoint takes: a
// socket, a batched line feed, and a final frame carrying the exit code.
//
// The exit frame is the part worth spelling out. Compose and the builder both
// print their failures to stdout as ordinary lines, so a client that only
// watched the text could not tell a build that failed from one that succeeded
// noisily — it has to be told.
func (s *Server) streamLines(w http.ResponseWriter, r *http.Request, run func(context.Context, chan<- dockerx.LogLine) (int, error)) error {
	conn, err := s.WS.Upgrade(w, r)
	if err != nil {
		return nil
	}
	defer conn.Close()
	ctx, cancel := contextWithCancel(r)
	defer cancel()
	go conn.Keepalive(ctx)
	go conn.DrainControl(cancel)

	lines := make(chan dockerx.LogLine, 256)
	type outcome struct {
		code int
		err  error
	}
	done := make(chan outcome, 1)
	go func() {
		code, err := run(ctx, lines)
		close(lines)
		done <- outcome{code: code, err: err}
	}()

	batch := make([]dockerx.LogLine, 0, 64)
	flush := time.NewTicker(120 * time.Millisecond)
	defer flush.Stop()
	send := func() bool {
		if len(batch) == 0 {
			return true
		}
		if err := conn.Send("output", batch); err != nil {
			return false
		}
		batch = batch[:0]
		return true
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case line, ok := <-lines:
			if !ok {
				send()
				res := <-done
				if res.err != nil {
					conn.SendError(res.err.Error())
					return nil
				}
				conn.Send("done", map[string]any{"exitCode": res.code})
				return nil
			}
			batch = append(batch, line)
			if len(batch) >= 64 && !send() {
				return nil
			}
		case <-flush.C:
			if !send() {
				return nil
			}
		}
	}
}

// PortRoute answers "where is this actually reachable from" for one published
// port.
//
// A container publishing 3000 on loopback and a Caddy site proxying to
// 127.0.0.1:3000 are two facts the dashboard already holds in two different
// panels, and joining them is what turns "it is running on port 3000" into
// "it is at https://app.example.com". Nothing else in this class knows about
// the reverse proxy in front of it, because nothing else manages one.
// PortRoute is one published port, traced from the container to as far out as
// this dashboard can actually see.
//
// This is the correlation nothing else in this class of tool does. A Docker
// panel knows the binding; a proxy panel knows the vhost; a firewall panel
// knows the rules. Whether a database is reachable from the internet is a
// question none of them can answer alone, and all three live in this product.
//
// What it deliberately does not do is overclaim. "Bound to every interface" is
// a fact. "Reachable from the internet" depends on the firewall, on routing,
// and on whatever sits in front of this machine — so the verdict says which of
// those it actually knows, and says "unknown" rather than guessing.
type PortRoute struct {
	HostIP        string `json:"hostIp,omitempty"`
	HostPort      int    `json:"hostPort"`
	ContainerPort int    `json:"containerPort"`
	Protocol      string `json:"protocol"`
	// Public reports whether this port is published on every interface, which
	// is the case the security panel cares about.
	Public bool `json:"public"`
	// Scope, Label and Binding are the exposure model's words for the binding,
	// so this route and the container's port list describe it identically.
	Scope   string `json:"scope"`
	Label   string `json:"label"`
	Binding string `json:"binding"`
	// VHost and URL are set when a reverse-proxy site forwards to this port:
	// the first such site, which the reasoning names.
	VHost string `json:"vhost,omitempty"`
	URL   string `json:"url,omitempty"`
	TLS   bool   `json:"tls,omitempty"`
	// Sites is every enabled site forwarding to this port, the first being
	// VHost's. Two domains in front of one port are both a way in, and the
	// page that showed only the first hid the other.
	Sites []PortSite `json:"sites,omitempty"`

	// Firewall is what the host firewall says about this port, and Reach is
	// the conclusion drawn from the binding, the proxy and the firewall
	// together. Both carry their own "unknown", because a dashboard that
	// cannot read the firewall must say so rather than reporting silence as
	// safety.
	Firewall FirewallView `json:"firewall"`
	Reach    string       `json:"reach"`
	// Reasoning is the sentence behind Reach, in the order the facts were
	// established, so an operator can disagree with the conclusion rather than
	// merely accept it.
	Reasoning string `json:"reasoning"`
	// Inferred marks a verdict the dashboard worked out rather than read.
	Inferred bool `json:"inferred"`
}

// PortSite is one reverse-proxy site forwarding to a published port: its
// name as the proxy pages know it, and where it answers.
type PortSite struct {
	Name string `json:"name"`
	URL  string `json:"url,omitempty"`
	TLS  bool   `json:"tls,omitempty"`
}

// portSites is the sites in front of a port as the route reports them, each
// at its first server name.
func portSites(vhosts []proxysvc.VHost) []PortSite {
	out := make([]PortSite, 0, len(vhosts))
	for _, v := range vhosts {
		site := PortSite{Name: v.Name, TLS: v.TLS}
		if len(v.ServerNames) > 0 {
			scheme := "http"
			if v.TLS {
				scheme = "https"
			}
			site.URL = scheme + "://" + v.ServerNames[0]
		}
		out = append(out, site)
	}
	return out
}

// FirewallView is the host firewall's opinion of one port.
type FirewallView struct {
	// Known is false when there is no firewall this dashboard can read, which
	// is a different answer from "nothing is blocked".
	Known bool `json:"known"`
	// Backend and Enabled describe the firewall itself.
	Backend string `json:"backend,omitempty"`
	Enabled bool   `json:"enabled,omitempty"`
	// Verdict is "allowed", "denied", "default" or "unknown" — "default"
	// meaning no rule names this port and the default inbound policy decides.
	Verdict string `json:"verdict"`
	// Rule is the matching rule as the firewall itself prints it.
	Rule string `json:"rule,omitempty"`
	// DefaultIncoming is the policy that applies when no rule matches.
	DefaultIncoming string `json:"defaultIncoming,omitempty"`
	// DockerBypass records the thing almost nobody knows: Docker publishes
	// ports by writing its own NAT rules, which are consulted before ufw's
	// filter chain. On a host using ufw a published port is reachable even
	// when ufw says the port is denied.
	DockerBypass bool `json:"dockerBypass,omitempty"`
}

const (
	reachServerOnly = "server-only"
	reachProxied    = "proxied"
	reachExternal   = "external"
	reachBlocked    = "blocked"
	reachUnknown    = "unknown"
)

func (s *Server) handleContainerRoutes(w http.ResponseWriter, r *http.Request) error {
	detail, err := s.modules.docker.Inspect(r.Context(), httpx.URLParam(r, "id"))
	if err != nil {
		return s.dockerErr(err)
	}
	// The proxy being absent is the ordinary case on a host that does not run
	// one, and produces routes with no vhost rather than an error. The same
	// goes for the firewall: a host with none is not a host with a broken
	// dashboard, it is a host whose reachability the dashboard cannot judge.
	//
	// The page polls this every ten seconds, so the firewall is read through
	// RecentStatus: one read shared for a few seconds, and dropped whenever
	// the dashboard changes a rule. The verdict below only reads it.
	vhosts, _ := s.modules.proxy.ListVHosts(r.Context())
	fw, fwErr := s.modules.netsec.RecentStatus(r.Context())
	if fwErr != nil {
		fw = nil
	}

	out := []PortRoute{}
	for _, p := range detail.Exposure {
		if p.HostPort == 0 {
			continue
		}
		out = append(out, portRouteFor(p, vhosts, fw))
	}
	httpx.JSON(w, http.StatusOK, out)
	return nil
}

// portRouteFor traces one published binding out through the reverse proxy and
// the firewall: the container's routes and a stack's read it the same way, so
// the two pages say the same thing about one port.
func portRouteFor(p dockerx.PortExposure, vhosts []proxysvc.VHost, fw *netsec.FirewallStatus) PortRoute {
	route := PortRoute{
		HostIP:        p.HostIP,
		HostPort:      p.HostPort,
		ContainerPort: p.ContainerPort,
		Protocol:      p.Protocol,
		Public:        p.Scope == dockerx.ScopeAll,
		Scope:         string(p.Scope),
		Label:         p.Label,
		Binding:       p.Summary,
		URL:           p.URL(),
	}
	if sites := portSites(proxysvc.SitesForUpstreamPort(vhosts, p.HostPort, p.HostIP)); len(sites) > 0 {
		route.Sites = sites
		route.VHost = sites[0].Name
		route.TLS = sites[0].TLS
		if sites[0].URL != "" {
			route.URL = sites[0].URL
		}
	}
	route.Firewall = firewallViewFor(fw, p)
	route.Reach, route.Reasoning, route.Inferred = judgeReach(p, route)
	return route
}

// StackPortRoute is one of a stack's published bindings traced as a
// container's is, with the service that answers it.
type StackPortRoute struct {
	PortRoute
	Service string `json:"service"`
}

// handleStackRoutes is the container's routes for every container of a stack
// in one read: the proxy's sites and the firewall are read once rather than
// once a service, and the bindings come from the listing the stack is made
// of, so nothing is inspected. Read at the stack detail's own capability, as
// the container's routes are at the container's.
func (s *Server) handleStackRoutes(w http.ResponseWriter, r *http.Request) error {
	stack, err := s.findStack(r, httpx.URLParam(r, "name"))
	if err != nil {
		return err
	}
	// Absent proxies and firewalls are the ordinary case, as for a container.
	vhosts, _ := s.modules.proxy.ListVHosts(r.Context())
	fw, fwErr := s.modules.netsec.RecentStatus(r.Context())
	if fwErr != nil {
		fw = nil
	}
	httpx.JSON(w, http.StatusOK, stackPortRoutes(stack.Services, vhosts, fw))
	return nil
}

// stackPortRoutes traces every published binding of a stack's services. A
// scaled service lists each replica, and a binding two replicas share (or the
// IPv4 and IPv6 halves of one on every interface) is one way in, so each
// binding is traced once a service.
func stackPortRoutes(services []dockerx.ComposeService, vhosts []proxysvc.VHost, fw *netsec.FirewallStatus) []StackPortRoute {
	out := []StackPortRoute{}
	seen := map[string]bool{}
	for _, svc := range services {
		if svc.Missing {
			continue
		}
		for _, p := range dockerx.DescribePorts(svc.Ports) {
			if p.HostPort == 0 {
				continue
			}
			bound := p.HostIP
			if p.Scope == dockerx.ScopeAll {
				bound = "*"
			}
			key := svc.Name + "|" + bound + "|" + strconv.Itoa(p.HostPort) + "/" + p.Protocol + ">" + strconv.Itoa(p.ContainerPort)
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, StackPortRoute{PortRoute: portRouteFor(p, vhosts, fw), Service: svc.Name})
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].HostPort != out[j].HostPort {
			return out[i].HostPort < out[j].HostPort
		}
		if out[i].Protocol != out[j].Protocol {
			return out[i].Protocol < out[j].Protocol
		}
		return out[i].Service < out[j].Service
	})
	return out
}

// firewallViewFor finds the rule, if any, that names this port.
//
// Matching on the port number alone. A firewall rule can carry an address, a
// range and an interface, and reproducing the kernel's matching order here
// would be a second, worse firewall. What this is for is answering "is there a
// rule about this port at all", which is the question in front of an operator
// looking at a published database.
func firewallViewFor(status *netsec.FirewallStatus, port dockerx.PortExposure) FirewallView {
	if status == nil || !status.Available {
		return FirewallView{Verdict: "unknown"}
	}
	view := FirewallView{
		Known:           true,
		Backend:         string(status.Backend),
		Enabled:         status.Enabled,
		Verdict:         "default",
		DefaultIncoming: status.Policy.Incoming,
		// ufw and iptables both sit behind Docker's own NAT rules. firewalld
		// on a modern host puts Docker in a zone and does govern it, so the
		// caveat is not stated where it does not apply.
		DockerBypass: port.Scope == dockerx.ScopeAll &&
			(status.Backend == netsec.BackendUFW || status.Backend == netsec.BackendIPTables),
	}
	if !status.Enabled {
		view.Verdict = "allowed"
		view.Rule = "the firewall is not enabled"
		return view
	}
	needle := strconv.Itoa(port.HostPort)
	for _, rule := range status.Rules {
		// A rule scoped to one device does not answer for the port at large.
		if rule.Interface != "" || !portRuleMatches(rule.Port, needle) {
			continue
		}
		if rule.Protocol != "" && port.Protocol != "" &&
			!strings.EqualFold(rule.Protocol, port.Protocol) {
			continue
		}
		view.Rule = rule.Raw
		if strings.Contains(strings.ToLower(rule.Action), "deny") ||
			strings.Contains(strings.ToLower(rule.Action), "reject") ||
			strings.Contains(strings.ToLower(rule.Action), "drop") {
			view.Verdict = "denied"
		} else {
			view.Verdict = "allowed"
		}
		return view
	}
	return view
}

// portRuleMatches handles the three spellings a firewall uses for a port: the
// number, a range, and a comma-separated list.
func portRuleMatches(rulePort, want string) bool {
	rulePort = strings.TrimSpace(rulePort)
	if rulePort == "" {
		return false
	}
	for _, part := range strings.Split(rulePort, ",") {
		part = strings.TrimSpace(part)
		if part == want {
			return true
		}
		if lo, hi, found := strings.Cut(part, ":"); found {
			if inPortRange(lo, hi, want) {
				return true
			}
		}
		if lo, hi, found := strings.Cut(part, "-"); found {
			if inPortRange(lo, hi, want) {
				return true
			}
		}
	}
	return false
}

func inPortRange(lo, hi, want string) bool {
	low, err1 := strconv.Atoi(strings.TrimSpace(lo))
	high, err2 := strconv.Atoi(strings.TrimSpace(hi))
	n, err3 := strconv.Atoi(want)
	if err1 != nil || err2 != nil || err3 != nil {
		return false
	}
	return n >= low && n <= high
}

// judgeReach draws the conclusion, and says how confident it is entitled to be.
//
// The order matters: a binding that cannot leave the machine is settled by the
// binding alone and no firewall can change it, which is the one verdict here
// that is a fact rather than an inference.
func judgeReach(port dockerx.PortExposure, route PortRoute) (reach, reasoning string, inferred bool) {
	switch port.Scope {
	case dockerx.ScopeLoopback:
		if route.VHost != "" {
			return reachProxied, "Bound to loopback, so nothing outside this server reaches it directly. " +
				route.VHost + " forwards to it, which is how traffic gets in — and means the proxy's own TLS, logging and access rules apply.", false
		}
		return reachServerOnly, "Bound to loopback. Only processes on this server can reach it, whatever the firewall says.", false
	case dockerx.ScopePrivate:
		return reachUnknown, "Bound to " + port.HostIP + " only. Whether that address is reachable from outside depends on what network it belongs to, which this dashboard cannot see.", true
	}

	// Published on every interface. From here the firewall decides, and the
	// honest answers are "we read the firewall and it says X" or "we could not
	// read one".
	switch {
	case !route.Firewall.Known:
		return reachUnknown, "Bound to every interface on this server. No firewall this dashboard can read is present, so whether the internet reaches it depends on the network in front of this machine.", true
	case route.Firewall.Verdict == "denied" && !route.Firewall.DockerBypass:
		return reachBlocked, "Bound to every interface, but the firewall denies this port: " + route.Firewall.Rule + ".", true
	case route.Firewall.Verdict == "denied" && route.Firewall.DockerBypass:
		// The trap. Worth spelling out every time, because the operator has
		// evidence in front of them that says the opposite.
		return reachExternal, "Bound to every interface. The firewall has a rule denying this port, but Docker publishes ports with NAT rules that are consulted before " +
			route.Firewall.Backend + "'s filter chain — so the rule does not apply to it, and nothing on this host stops it unless a DOCKER-USER rule does." + providerUnseen, true
	case route.Firewall.Verdict == "allowed":
		return reachExternal, "Bound to every interface and allowed by the firewall: " + route.Firewall.Rule + "." + providerUnseen, true
	case strings.HasPrefix(strings.ToLower(route.Firewall.DefaultIncoming), "deny") && !route.Firewall.DockerBypass:
		return reachBlocked, "Bound to every interface. No firewall rule names this port and the default incoming policy is to deny.", true
	case route.Firewall.DockerBypass:
		return reachExternal, "Bound to every interface. Docker's own NAT rules are consulted before " +
			route.Firewall.Backend + "'s, so the default policy does not hold it back." + providerUnseen, true
	default:
		return reachExternal, "Bound to every interface, and the firewall's default incoming policy is " +
			route.Firewall.DefaultIncoming + "." + providerUnseen, true
	}
}

// providerUnseen qualifies every "reachable from outside" this host can
// conclude: what stands in front of the host is not visible from it.
const providerUnseen = " Provider policy in front of this host is not visible here, so reaching it from outside is unproven until an external check measures it."

// Compose includes, substitutions, plugins and driver options are evaluated by
// Docker. Until that full model has a shared policy, executing or editing it
// requires the capability that already authorizes host-level containers.
func requireComposeAdmin(r *http.Request) error {
	if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
		return httpx.Err(http.StatusForbidden, "requires_admin", "creating, editing or executing Compose stacks needs an administrator")
	}
	return nil
}
func (s *Server) authoriseVolumeOptions(r *http.Request, driver string, options map[string]string) error {
	if (driver != "" && driver != "local") || len(options) != 0 {
		if !httpx.MustPrincipal(r).Can(auth.CapSystemAdmin) {
			return httpx.Err(http.StatusForbidden, "requires_admin", "custom volume drivers and options can mount host resources and need an administrator")
		}
	}
	if driver != "" && driver != "local" {
		return nil
	}
	device := options["device"]
	bind := options["type"] == "none"
	for _, option := range strings.Split(options["o"], ",") {
		if option = strings.TrimSpace(option); option == "bind" || option == "rbind" {
			bind = true
		}
	}
	// Remote filesystem names (including //server/share) are not host paths.
	// Bind flags override the filesystem type, so they must still be confined.
	if !bind {
		switch options["type"] {
		case "nfs", "nfs4", "cifs", "smb3", "tmpfs", "ramfs":
			return nil
		}
	}
	if bind || device != "" {
		if !filepath.IsAbs(device) {
			return httpx.Err(http.StatusBadRequest, "invalid_device", "local volume backing paths must be absolute")
		}
		resolved, err := s.modules.files.Resolve(device)
		if err != nil {
			return httpx.Err(http.StatusForbidden, "outside_roots", "volume backing path is outside the configured file roots")
		}
		options["device"] = resolved
	}
	return nil
}

func (s *Server) handleContainerRestartPolicy(w http.ResponseWriter, r *http.Request) error {
	id := httpx.URLParam(r, "id")
	var req struct {
		Policy     string `json:"policy"`
		MaxRetries int    `json:"maxRetries"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if err := dockerx.ValidateRestartPolicyUpdate(req.Policy, req.MaxRetries); err != nil {
		return httpx.Refused(err)
	}
	detail, err := s.modules.docker.Inspect(r.Context(), id)
	if err != nil {
		return s.dockerErr(err)
	}
	warnings, err := s.modules.docker.UpdateRestartPolicy(r.Context(), id, req.Policy, req.MaxRetries)
	if err != nil {
		return s.dockerErr(err)
	}
	httpx.SetAudit(r, "docker.container.restart-policy", detail.Name, map[string]any{"id": id, "policy": req.Policy, "maxRetries": req.MaxRetries})
	httpx.JSON(w, http.StatusOK, map[string]any{"warnings": warnings})
	return nil
}
