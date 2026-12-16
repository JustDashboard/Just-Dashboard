package dockerx

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	cerrdefs "github.com/containerd/errdefs"
	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
)

// StartMoveSpare never pulls an image or publishes anything. Inspect the
// actual unstarted container too: an image can add labels and volumes even
// when neither was requested. Cleanup belongs to the persisted test owner.
func (c *Client) StartMoveSpare(ctx context.Context, spec ContainerSpec, checker bool) (string, error) {
	return c.StartTrackedMoveSpare(ctx, spec, checker, func(bool) error { return nil })
}

// StartTrackedMoveSpare records a pending create just before the Engine can
// receive it. Only a definite refusal clears that intent here. For a successful
// or ambiguous POST, cleanup must observe the owned container before forgetting
// it, including when a restart interrupts this call.
func (c *Client) StartTrackedMoveSpare(ctx context.Context, spec ContainerSpec, checker bool, markPending func(bool) error) (string, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return "", err
	}
	image, err := cli.ImageInspect(ctx, spec.Image)
	if err != nil || image.ID != spec.Image || image.Os != "linux" || image.Config == nil || len(image.Config.Volumes) != 0 {
		return "", errors.New("a local Linux image without anonymous volumes is required")
	}
	for key := range image.Config.Labels {
		if !strings.HasPrefix(key, "org.opencontainers.image.") {
			return "", errors.New("the recovery image has unsupported labels")
		}
	}
	if hc := image.Config.Healthcheck; hc == nil || len(hc.Test) < 2 || (hc.Test[0] != "CMD" && hc.Test[0] != "CMD-SHELL") {
		return "", errors.New("the application image has no health check")
	}
	cfg, host, net, warnings, err := spec.toEngine()
	if err != nil || len(warnings) != 0 {
		return "", errors.New("the recovery container is unsafe")
	}
	host.IpcMode = "private"
	for i := range host.Mounts {
		if host.Mounts[i].Type != mount.TypeBind {
			return "", errors.New("unexpected recovery volume")
		}
		host.Mounts[i].BindOptions = &mount.BindOptions{NonRecursive: true}
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if err := markPending(true); err != nil {
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", errors.Join(err, markPending(false))
	}
	// Once dispatched, give the daemon a bounded chance to acknowledge the
	// create even if the caller goes away. Never start it after cancellation.
	createCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	created, err := cli.ContainerCreate(createCtx, cfg, host, net, nil, spec.Name)
	cancel()
	if err != nil {
		if cerrdefs.IsInvalidArgument(err) || cerrdefs.IsNotFound(err) || cerrdefs.IsConflict(err) ||
			cerrdefs.IsUnauthorized(err) || cerrdefs.IsPermissionDenied(err) {
			err = errors.Join(err, markPending(false))
		}
		return "", err
	}
	if err := ctx.Err(); err != nil {
		return "", err
	}
	if len(created.Warnings) != 0 {
		return "", errors.New("Docker could not enforce the requested recovery limits")
	}
	actual, err := cli.ContainerInspect(ctx, created.ID)
	if err != nil || !isolatedMoveContainer(actual, spec, checker) {
		return "", errors.New("the recovery container is not isolated")
	}
	if err := cli.ContainerStart(ctx, created.ID, container.StartOptions{}); err != nil {
		return "", err
	}
	return created.ID, nil
}

func isolatedMoveContainer(a container.InspectResponse, spec ContainerSpec, checker bool) bool {
	if a.ContainerJSONBase == nil || a.HostConfig == nil || a.Config == nil || a.State == nil || a.State.Running ||
		a.Image != spec.Image || len(a.Config.Volumes) != 0 || len(a.Mounts) != len(spec.Mounts) || len(a.Mounts) == 0 {
		return false
	}
	h := a.HostConfig
	if h.NetworkMode != "none" || h.Privileged || len(h.PortBindings) != 0 || h.PublishAllPorts ||
		len(h.Devices)+len(h.DeviceRequests)+len(h.Binds)+len(h.VolumesFrom)+len(h.CapAdd) != 0 ||
		h.PidMode != "" || h.UTSMode != "" || h.IpcMode != "private" || h.RestartPolicy.Name != "no" ||
		!slices.Contains(h.CapDrop, "ALL") || !slices.Contains(h.SecurityOpt, "no-new-privileges:true") ||
		h.Memory != 512<<20 || h.MemorySwap != 512<<20 || h.NanoCPUs != 1e9 || h.PidsLimit == nil || *h.PidsLimit != 128 ||
		h.ReadonlyRootfs != checker {
		return false
	}
	if a.NetworkSettings != nil {
		for name := range a.NetworkSettings.Networks {
			if name != "none" {
				return false
			}
		}
	}
	want := map[string]string{}
	for _, m := range spec.Mounts {
		want[m.Target] = m.Source
	}
	for _, m := range a.Mounts {
		if m.Type != mount.TypeBind || m.RW == checker || want[m.Destination] != m.Source {
			return false
		}
		delete(want, m.Destination)
	}
	for _, l := range spec.Labels {
		if l.Value == "" || a.Config.Labels[l.Name] != l.Value {
			return false
		}
	}
	for key := range a.Config.Labels {
		if key != "io.just-dashboard.restore-check" && key != "io.just-dashboard.restore-owner" && !strings.HasPrefix(key, "org.opencontainers.image.") {
			return false
		}
	}
	return len(want) == 0 && len(spec.Labels) == 2 && a.Config.Labels["io.just-dashboard.restore-check"] != "" && a.Config.Labels["io.just-dashboard.restore-owner"] != ""
}

// WaitMoveHealth reads liveness and the image's health verdict together.
// A running process without a passing check is never sufficient.
func (c *Client) WaitMoveHealth(ctx context.Context, id string) (time.Time, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return time.Time{}, err
	}
	tick := time.NewTicker(500 * time.Millisecond)
	defer tick.Stop()
	for {
		a, err := cli.ContainerInspect(ctx, id)
		if err != nil || a.ContainerJSONBase == nil || a.State == nil || !a.State.Running || a.State.Restarting || a.State.Health == nil {
			return time.Time{}, errors.New("the spare stopped or has no health check")
		}
		switch a.State.Health.Status {
		case "healthy":
			return time.Now(), nil
		case "starting":
		default:
			return time.Time{}, errors.New("the spare failed its health check")
		}
		select {
		case <-ctx.Done():
			return time.Time{}, ctx.Err()
		case <-tick.C:
		}
	}
}
