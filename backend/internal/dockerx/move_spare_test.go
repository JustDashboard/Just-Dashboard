package dockerx

import (
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/mount"
)

func TestMoveSpareChecksDockerBeforeStart(t *testing.T) {
	spec := ContainerSpec{Image: "sha256:local", NetworkMode: "none", RestartPolicy: "no", CapDrop: []string{"ALL"}, NoNewPrivileges: true,
		Labels: []LabelSpec{{Name: "io.just-dashboard.restore-check", Value: "1"}, {Name: "io.just-dashboard.restore-owner", Value: "unique"}},
		Mounts: []MountSpec{{Type: "bind", Source: "/staging/owned/source-0001", Target: "/data"}},
		Limits: ResourceLimits{MemoryMB: 512, MemorySwapMB: 512, CPUs: 1, PidsLimit: 128}}
	observed := func() container.InspectResponse {
		cfg, host, _, _, err := spec.toEngine()
		if err != nil {
			t.Fatal(err)
		}
		host.IpcMode = "private"
		return container.InspectResponse{ContainerJSONBase: &container.ContainerJSONBase{State: &container.State{}, Image: spec.Image, HostConfig: host}, Config: cfg,
			Mounts: []container.MountPoint{{Type: mount.TypeBind, Source: spec.Mounts[0].Source, Destination: "/data", RW: true}}}
	}
	if !isolatedMoveContainer(observed(), spec, false) {
		t.Fatal("isolated container refused")
	}
	for _, change := range []func(container.InspectResponse){
		func(a container.InspectResponse) { a.HostConfig.NetworkMode = "bridge" },
		func(a container.InspectResponse) { a.HostConfig.PublishAllPorts = true },
		func(a container.InspectResponse) { a.HostConfig.Privileged = true },
		func(a container.InspectResponse) { a.HostConfig.PidMode = "host" },
		func(a container.InspectResponse) { a.HostConfig.PidsLimit = nil },
		func(a container.InspectResponse) { a.Config.Labels["caddy"] = "app.example.org" },
		func(a container.InspectResponse) { a.Mounts[0].Source = "/live" },
		func(a container.InspectResponse) { a.Mounts[0].Type = mount.TypeVolume },
		func(a container.InspectResponse) { a.State.Running = true },
		func(a container.InspectResponse) {
			a.Config.Labels["io.just-dashboard.restore-owner"] = "somebody-else"
		},
	} {
		a := observed()
		change(a)
		if isolatedMoveContainer(a, spec, false) {
			t.Error("accepted an unsafe Docker configuration")
		}
	}
}
