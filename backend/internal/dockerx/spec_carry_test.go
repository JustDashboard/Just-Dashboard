package dockerx

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/client"
)

const carryID = "d4cbcf07067c5dc87ab0207a343eaf324d0024287c372f18f9eea7d239927b3c"

// The container made with everything a replacement used to drop, as Engine 29
// reports it (checked against `docker run` on Engine 29.9): names and a fixed
// address on two networks, a --tmpfs, a CPU weight, pinning and quota, a
// memory reservation, a stop timeout, a domain, a health start interval, DNS
// search and options, a port exposed beyond its image's, an anonymous volume
// and a -v folder beside a --mount, what it was given of the host, a MAC
// address (where API 1.51 reports one chosen) and a CDI device. And what it
// has that no spec can say: a link, every port published, a
// propagation, a sub-folder, an SELinux label, a network's driver options.
const carryInspect = `{"Id":"` + carryID + `","Name":"/full","Image":"sha256:img",
	"Config":{"Image":"alpine:3.20","Hostname":"box","Domainname":"example.test","StopTimeout":30,"MacAddress":"02:42:c0:00:02:0a",
		"ExposedPorts":{"9000/tcp":{},"80/tcp":{}},
		"Healthcheck":{"Test":["CMD-SHELL","true"],"StartInterval":2000000000}},
	"HostConfig":{"NetworkMode":"net","Tmpfs":{"/run/cache":"rw,size=16m,mode=1777"},
		"CpuShares":512,"CpusetCpus":"0-1","CpuQuota":50000,"CpuPeriod":100000,
		"Memory":134217728,"MemorySwap":201326592,"MemoryReservation":67108864,
		"SecurityOpt":["no-new-privileges","seccomp=unconfined"],"IpcMode":"shareable","CgroupnsMode":"private","Runtime":"runc",
		"GroupAdd":["33"],"OomScoreAdj":200,"DnsSearch":["example.test"],"DnsOptions":["ndots:2"],
		"DeviceRequests":[{"Driver":"cdi","DeviceIDs":["example.com/class=name"]}],
		"Links":["/db:/full/database"],"PublishAllPorts":true,
		"Mounts":[{"Type":"bind","Source":"/srv/media","Target":"/media","BindOptions":{"Propagation":"rshared"}},
			{"Type":"volume","Source":"vol","Target":"/data","VolumeOptions":{"Subpath":"app"}}]},
	"Mounts":[{"Type":"bind","Source":"/srv/media","Destination":"/media","RW":true,"Propagation":"rshared"},
		{"Type":"volume","Name":"vol","Source":"/var/lib/docker/volumes/vol/_data","Destination":"/data","Mode":"z","RW":true},
		{"Type":"bind","Source":"/srv/labelled","Destination":"/z","Mode":"z","RW":false,"Propagation":"rprivate"},
		{"Type":"volume","Name":"0f3e5a1c9b7d2e4f6a8c0b1d3e5f7a9c2b4d6e8f0a1c3e5b7d9f1a3c5e7b9d1f","Destination":"/var/cache/app","RW":true}],
	"NetworkSettings":{"Networks":{
		"net":{"Aliases":["api","api.internal"],"IPAMConfig":{"IPv4Address":"192.0.2.50"}},
		"net2":{"Aliases":["other","d4cbcf07067c"],"DriverOpts":{"com.example.opt":"1"}}}}}`

func carryClient(t *testing.T) *Client { return carryClientOf(t, carryInspect) }

func carryClientOf(t *testing.T, inspect string) *Client {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/full/json"):
			fmt.Fprint(w, inspect)
		case strings.HasSuffix(r.URL.Path, "/images/sha256:img/json"):
			fmt.Fprint(w, `{"Id":"sha256:img","Config":{"ExposedPorts":{"80/tcp":{}}}}`)
		default:
			w.WriteHeader(404)
			fmt.Fprint(w, `{"message":"not found"}`)
		}
	}))
	t.Cleanup(server.Close)
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { api.Close() })
	return &Client{cli: api}
}

func TestReplacementSpecCarriesWhatTheContainerWasMadeWith(t *testing.T) {
	c := carryClient(t)
	spec, dropped, err := c.ReplacementSpec(context.Background(), "full")
	if err != nil {
		t.Fatal(err)
	}
	if spec.Domainname != "example.test" || spec.StopTimeoutSec == nil || *spec.StopTimeoutSec != 30 ||
		spec.Tmpfs["/run/cache"] != "rw,size=16m,mode=1777" ||
		!slices.Equal(spec.DNSSearch, []string{"example.test"}) || !slices.Equal(spec.DNSOptions, []string{"ndots:2"}) {
		t.Fatalf("spec = %+v", spec)
	}
	if spec.Limits != (ResourceLimits{MemoryMB: 128, MemorySwapMB: 192, CPUs: 0.5, MemoryReservationMB: 64,
		CPUShares: 512, CpusetCPUs: "0-1", CPUPeriodUs: 100000}) {
		t.Fatalf("limits = %+v", spec.Limits)
	}
	if spec.Health == nil || spec.Health.StartIntervalSec != 2 {
		t.Fatalf("health = %+v", spec.Health)
	}
	// The short id the Engine adds to the aliases itself is not a chosen name,
	// and the MAC address is the one of the network it was created on.
	if fmt.Sprint(spec.NetworkEndpoints) != "map[net:{[api api.internal] 192.0.2.50  02:42:c0:00:02:0a} net2:{[other]   }]" {
		t.Fatalf("endpoints = %v", spec.NetworkEndpoints)
	}
	var targets []string
	for _, m := range spec.Mounts {
		targets = append(targets, m.Type+":"+m.Source+":"+m.Target)
	}
	if !slices.Equal(targets, []string{"volume:vol:/data", "bind:/srv/media:/media",
		"volume:0f3e5a1c9b7d2e4f6a8c0b1d3e5f7a9c2b4d6e8f0a1c3e5b7d9f1a3c5e7b9d1f:/var/cache/app", "bind:/srv/labelled:/z"}) ||
		!spec.Mounts[3].ReadOnly {
		t.Fatalf("mounts = %v", targets)
	}
	// 80 comes again with the image; 9000 was the container's own.
	if len(spec.Ports) != 1 || spec.Ports[0] != (PortMapping{ContainerPort: 9000, Protocol: "tcp"}) {
		t.Fatalf("ports = %+v", spec.Ports)
	}
	k := spec.Kept
	if k == nil || !slices.Equal(k.SecurityOpt, []string{"no-new-privileges", "seccomp=unconfined"}) || k.IpcMode != "shareable" ||
		!slices.Equal(k.GroupAdd, []string{"33"}) || k.OomScoreAdj != 200 || k.Runtime != "" || k.CgroupnsMode != "" ||
		len(k.DeviceRequests) != 1 || k.DeviceRequests[0].Driver != "cdi" {
		t.Fatalf("kept = %+v", k)
	}
	want := []string{
		"the link to the container db",
		"publishing every exposed port on a random host port",
		"the driver options on the network net2",
		"the rshared propagation of the folder mounted at /media",
		"mounting only app of the volume at /data",
		"relabelling the folder mounted at /z for SELinux",
	}
	if !slices.Equal(dropped, want) {
		t.Fatalf("dropped = %q", dropped)
	}

	// What the Engine is given for it is what the container had.
	cfg, host, netCfg, _, err := spec.toEngine()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Domainname != "example.test" || cfg.StopTimeout == nil || *cfg.StopTimeout != 30 ||
		cfg.Healthcheck.StartInterval != 2*time.Second || host.Tmpfs["/run/cache"] != "rw,size=16m,mode=1777" ||
		host.CPUShares != 512 || host.CpusetCpus != "0-1" || host.CPUQuota != 50000 || host.CPUPeriod != 100000 ||
		host.NanoCPUs != 0 || host.MemoryReservation != 64<<20 || !slices.Equal(host.DNSSearch, []string{"example.test"}) ||
		!slices.Equal(host.SecurityOpt, []string{"no-new-privileges", "seccomp=unconfined"}) || host.IpcMode != "shareable" ||
		!slices.Equal(host.GroupAdd, []string{"33"}) || host.OomScoreAdj != 200 {
		t.Fatalf("engine config %+v host %+v", cfg, host)
	}
	if ep := netCfg.EndpointsConfig["net"]; ep == nil || !slices.Equal(ep.Aliases, []string{"api", "api.internal"}) ||
		ep.IPAMConfig == nil || ep.IPAMConfig.IPv4Address != "192.0.2.50" || ep.MacAddress != "02:42:c0:00:02:0a" {
		t.Fatalf("first network = %+v", netCfg.EndpointsConfig)
	}

	// Read for anything else, a container gives none of its identity on a
	// network, its anonymous volumes or what it was given of the host: a
	// copy beside it must not answer by its names or take its address.
	plain, err := c.SpecOf(context.Background(), "full")
	if err != nil {
		t.Fatal(err)
	}
	if plain.NetworkEndpoints != nil || plain.Kept != nil || len(plain.Mounts) != 2 || len(plain.Ports) != 0 {
		t.Fatalf("plain read = %+v", plain)
	}
	if plain.Domainname != "example.test" || plain.Limits.CPUShares != 512 || plain.Tmpfs == nil {
		t.Fatalf("plain read lost the container's own settings: %+v", plain)
	}

	// A MAC address given on a network the container has since left has
	// nowhere to go, and is said.
	left := strings.Replace(carryInspect, `"NetworkMode":"net"`, `"NetworkMode":"gone"`, 1)
	spec, dropped, err = carryClientOf(t, left).ReplacementSpec(context.Background(), "full")
	if err != nil {
		t.Fatal(err)
	}
	if spec.NetworkEndpoints["net"].MacAddress != "" || !slices.Contains(dropped, "the MAC address 02:42:c0:00:02:0a") {
		t.Fatalf("endpoints %v dropped %q", spec.NetworkEndpoints, dropped)
	}
}

// An edited spec comes back from the editor with none of what has no JSON
// name; the replacement gets them from the container, exactly as they were.
func TestAnEditedSpecKeepsTheHostSettingsNoRequestCarries(t *testing.T) {
	var edited ContainerSpec
	if err := json.Unmarshal([]byte(`{"image":"alpine:3.21","limits":{},
		"Ulimits":[{"Name":"nofile"}],"Kept":{"Privileged":true},"GPUs":{"Count":-1}}`), &edited); err != nil {
		t.Fatal(err)
	}
	if edited.Ulimits != nil || edited.Kept != nil || edited.GPUs != nil {
		t.Fatalf("a request set a server-only field: %+v", edited)
	}
	current := &ContainerSpec{
		Ulimits: []Ulimit{{Name: "nofile", Soft: 1024, Hard: 4096}},
		Sysctls: map[string]string{"net.core.somaxconn": "1024"},
		GPUs:    &GPURequest{Driver: "nvidia", DeviceIDs: []string{"0"}},
		Kept:    &KeptSettings{PidMode: "host"},
	}
	edited.KeepHostSettings(current)
	current.GPUs.DeviceIDs[0] = "1"
	current.Sysctls["net.core.somaxconn"] = "1"
	if len(edited.Ulimits) != 1 || edited.Sysctls["net.core.somaxconn"] != "1024" || edited.GPUs.DeviceIDs[0] != "0" ||
		edited.Kept.PidMode != "host" {
		t.Fatalf("kept = %+v", edited)
	}
}

func TestKeptSettingsAreTheContainersOwnAndSayWhetherTheyWiden(t *testing.T) {
	disable := true
	plain := &container.HostConfig{IpcMode: "private", CgroupnsMode: "private", Runtime: "runc"}
	if keptOf(plain) != nil {
		t.Fatalf("a plain container kept %+v", keptOf(plain))
	}
	gpus := &container.HostConfig{Resources: container.Resources{DeviceRequests: []container.DeviceRequest{
		{Driver: "nvidia", Count: -1, Capabilities: [][]string{{"gpu"}}},
		{Driver: "cdi", DeviceIDs: []string{"vendor.com/dev=1"}},
	}}}
	if k := keptOf(gpus); k == nil || len(k.DeviceRequests) != 1 || k.DeviceRequests[0].Driver != "cdi" {
		t.Fatalf("the first GPU request is GPUs', the rest are kept: %+v", k)
	}
	for _, tc := range []struct {
		kept   *KeptSettings
		widens bool
	}{
		{nil, false},
		{&KeptSettings{SecurityOpt: []string{"no-new-privileges:true"}}, false},
		{&KeptSettings{IpcMode: "shareable"}, false},
		{&KeptSettings{OomScoreAdj: 500}, false},
		{&KeptSettings{SecurityOpt: []string{"seccomp=unconfined"}}, true},
		{&KeptSettings{PidMode: "host"}, true},
		{&KeptSettings{IpcMode: "host"}, true},
		{&KeptSettings{CgroupnsMode: "host"}, true},
		{&KeptSettings{Runtime: "nvidia"}, true},
		{&KeptSettings{GroupAdd: []string{"999"}}, true},
		{&KeptSettings{DeviceCgroupRules: []string{"c 1:3 mr"}}, true},
		{&KeptSettings{OomScoreAdj: -900}, true},
		{&KeptSettings{OomKillDisable: disable}, true},
	} {
		if got := tc.kept.WidensHostAccess(); got != tc.widens {
			t.Errorf("%+v widens = %v", tc.kept, got)
		}
	}

	// The spec's own no-new-privileges is not said twice.
	spec := ContainerSpec{Image: "alpine", NoNewPrivileges: true,
		Kept: &KeptSettings{SecurityOpt: []string{"no-new-privileges", "apparmor=unconfined"}, OomKillDisable: true}}
	_, host, _, _, err := spec.toEngine()
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(host.SecurityOpt, []string{"no-new-privileges:true", "apparmor=unconfined"}) ||
		host.OomKillDisable == nil || !*host.OomKillDisable {
		t.Fatalf("host = %+v", host)
	}
}

func TestNewSpecFieldsAreRefusedWhenTheEngineWouldMisreadThem(t *testing.T) {
	minus2 := -2
	for name, spec := range map[string]ContainerSpec{
		"settings for a network not joined": {NetworkEndpoints: map[string]EndpointSpec{"other": {Aliases: []string{"a"}}}, Networks: []string{"net"}},
		"settings beside a network mode":    {NetworkMode: "host", NetworkEndpoints: map[string]EndpointSpec{"host": {}}},
		"a v6 address as v4":                {Networks: []string{"net"}, NetworkEndpoints: map[string]EndpointSpec{"net": {IPv4Address: "2001:db8::1"}}},
		"a v4 address as v6":                {Networks: []string{"net"}, NetworkEndpoints: map[string]EndpointSpec{"net": {IPv6Address: "192.0.2.1"}}},
		"an alias of two words":             {Networks: []string{"net"}, NetworkEndpoints: map[string]EndpointSpec{"net": {Aliases: []string{"a b"}}}},
		"a MAC address cut short":           {Networks: []string{"net"}, NetworkEndpoints: map[string]EndpointSpec{"net": {MacAddress: "02:42:c0:00:02"}}},
		"an EUI-64 as a MAC address":        {Networks: []string{"net"}, NetworkEndpoints: map[string]EndpointSpec{"net": {MacAddress: "02:42:c0:00:02:0a:0b:0c"}}},
		"a relative memory mount":           {Tmpfs: map[string]string{"run": ""}},
		"options over two lines":            {Tmpfs: map[string]string{"/run": "size=1m\nexec"}},
		"a reservation above the limit":     {Limits: ResourceLimits{MemoryMB: 64, MemoryReservationMB: 128}},
		"a reservation under 6 MiB":         {Limits: ResourceLimits{MemoryReservationMB: 2}},
		"a negative weight":                 {Limits: ResourceLimits{CPUShares: -1}},
		"a cpuset that is not one":          {Limits: ResourceLimits{CpusetCPUs: "0-1;reboot"}},
		"a period under a millisecond":      {Limits: ResourceLimits{CPUs: 1, CPUPeriodUs: 500}},
		"a quota under a millisecond":       {Limits: ResourceLimits{CPUs: 0.001, CPUPeriodUs: 100000}},
		"a stop timeout under -1":           {StopTimeoutSec: &minus2},
	} {
		spec.Image = "alpine"
		if _, _, _, _, err := spec.toEngine(); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	// A period without a CPU limit has nothing to measure, and is let be
	// rather than refused: a caller that lifts the limit keeps the rest.
	_, host, _, _, err := (ContainerSpec{Image: "alpine", Limits: ResourceLimits{CPUPeriodUs: 50000}}).toEngine()
	if err != nil || host.CPUPeriod != 0 || host.CPUQuota != 0 || host.NanoCPUs != 0 {
		t.Fatalf("period alone: %v %+v", err, host.Resources)
	}
	for _, update := range []ResourceLimits{
		{MemoryMB: 256, MemoryReservationMB: 128}, {CPUs: 1, CPUShares: 512}, {CpusetCPUs: "0"}, {CpusetMems: "0"}, {CPUs: 1, CPUPeriodUs: 50000},
	} {
		if err := ValidateResourceUpdate(update); err == nil {
			t.Errorf("an update in place took %+v, which only creation sets", update)
		}
	}
}

// The networks past the first are joined after creation; their names and
// addresses go with the join.
func TestExtraNetworksJoinWithTheirOwnSettings(t *testing.T) {
	var mu sync.Mutex
	bodies := map[string]string{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		path := strings.TrimPrefix(r.URL.Path, "/v1.47")
		body, _ := io.ReadAll(r.Body)
		mu.Lock()
		bodies[path] = string(body)
		mu.Unlock()
		switch {
		case path == "/images/alpine:3.20/json":
			fmt.Fprint(w, `{"Id":"sha256:img"}`)
		case path == "/containers/create":
			w.WriteHeader(http.StatusCreated)
			fmt.Fprint(w, `{"Id":"new","Warnings":[]}`)
		case path == "/networks/net2/connect":
			w.WriteHeader(http.StatusOK)
		default:
			w.WriteHeader(404)
			fmt.Fprint(w, `{"message":"not found"}`)
		}
	}))
	defer server.Close()
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	spec := ContainerSpec{Image: "alpine:3.20", Name: "web", Limits: ResourceLimits{MemoryMB: 64},
		Networks: []string{"net", "net2"}, NetworkAliases: []string{"web"},
		NetworkEndpoints: map[string]EndpointSpec{
			"net":  {Aliases: []string{"web", "api"}},
			"net2": {Aliases: []string{"other"}, IPv4Address: "192.0.2.9", MacAddress: "02:42:c0:00:02:0b"},
		}}
	if _, err := (&Client{cli: api}).Create(context.Background(), spec, nil); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	var created struct {
		NetworkingConfig struct {
			EndpointsConfig map[string]struct{ Aliases []string }
		}
	}
	if err := json.Unmarshal([]byte(bodies["/containers/create"]), &created); err != nil {
		t.Fatal(err)
	}
	if got := created.NetworkingConfig.EndpointsConfig["net"].Aliases; !slices.Equal(got, []string{"web", "api"}) {
		t.Fatalf("first network aliases = %v", got)
	}
	var joined struct {
		EndpointConfig struct {
			Aliases    []string
			IPAMConfig struct{ IPv4Address string }
			MacAddress string
		}
	}
	if err := json.Unmarshal([]byte(bodies["/networks/net2/connect"]), &joined); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(joined.EndpointConfig.Aliases, []string{"other"}) || joined.EndpointConfig.IPAMConfig.IPv4Address != "192.0.2.9" ||
		joined.EndpointConfig.MacAddress != "02:42:c0:00:02:0b" {
		t.Fatalf("second network join = %s", bodies["/networks/net2/connect"])
	}
}

// The preview says what the replacement will be, kept settings included, in
// both forms an operator copies out.
func TestThePreviewRendersWhatTheReplacementKeeps(t *testing.T) {
	c := carryClient(t)
	spec, _, err := c.ReplacementSpec(context.Background(), "full")
	if err != nil {
		t.Fatal(err)
	}
	spec.Ulimits = []Ulimit{{Name: "nofile", Soft: 1024, Hard: 4096}}
	spec.Sysctls = map[string]string{"net.core.somaxconn": "1024"}
	spec.GPUs = &GPURequest{Count: -1}
	run := spec.RunCommand()
	for _, want := range []string{
		"--network name=net,alias=api,alias=api.internal,ip=192.0.2.50,mac-address=02:42:c0:00:02:0a", "--network name=net2,alias=other",
		"--device example.com/class=name",
		"--domainname example.test", "--dns-search example.test", "--dns-option ndots:2",
		"--tmpfs /run/cache:rw,size=16m,mode=1777", "--memory 128m", "--memory-swap 192m", "--memory-reservation 64m",
		"--cpu-period 100000", "--cpu-quota 50000", "--cpu-shares 512", "--cpuset-cpus 0-1",
		"--ulimit nofile=1024:4096", "--sysctl net.core.somaxconn=1024", "--gpus all",
		"--security-opt no-new-privileges", "--security-opt seccomp=unconfined", "--ipc shareable",
		"--group-add 33", "--oom-score-adj 200", "--stop-timeout 30", "--health-start-interval 2s",
		"--expose 9000",
	} {
		if !strings.Contains(run, want) {
			t.Errorf("run lacks %q:\n%s", want, run)
		}
	}
	if strings.Contains(run, "--cpus ") {
		t.Errorf("a quota is rendered as --cpus too:\n%s", run)
	}
	compose := spec.ComposeService("full")
	for _, want := range []string{
		"    networks:\n      net:\n        aliases:\n          - api\n          - api.internal\n        ipv4_address: 192.0.2.50\n        mac_address: \"02:42:c0:00:02:0a\"\n      net2:\n        aliases:\n          - other\n",
		"    devices:\n      - \"example.com/class=name\"\n",
		"    domainname: example.test\n", "    stop_grace_period: 30s\n",
		"    dns_search:\n      - example.test\n", "    dns_opt:\n      - \"ndots:2\"\n",
		"    tmpfs:\n      - \"/run/cache:rw,size=16m,mode=1777\"\n",
		"    cpu_period: 100000\n    cpu_quota: 50000\n    cpu_shares: 512\n    cpuset: \"0-1\"\n    mem_reservation: 64M\n    memswap_limit: 192M\n",
		"    security_opt:\n      - no-new-privileges\n      - \"seccomp=unconfined\"\n    ipc: shareable\n",
		"    group_add:\n      - \"33\"\n", "    oom_score_adj: 200\n",
		"    ulimits:\n      nofile:\n        soft: 1024\n        hard: 4096\n", "    sysctls:\n      net.core.somaxconn: \"1024\"\n",
		"    gpus: all\n", "      start_interval: 2s\n",
	} {
		if !strings.Contains(compose, want) {
			t.Errorf("compose lacks %q:\n%s", want, compose)
		}
	}
	if strings.Contains(compose, "cpus:") {
		t.Errorf("a quota is rendered as cpus too:\n%s", compose)
	}
}

// A port published on a host port Docker picks, or on a range of them, has
// no spec form: the host port is one number, and zero is "exposed only". The
// replacement exposes it and publishes it nowhere, so it is said.
func TestAReplacementSaysAPortPublishedOnAHostPortDockerPicks(t *testing.T) {
	published := strings.Replace(carryInspect, `"PublishAllPorts":true`,
		`"PortBindings":{"8080/tcp":[{"HostIp":"127.0.0.1","HostPort":""}],"53/udp":[{"HostPort":"5300-5310"}],"81/tcp":[{"HostPort":"0"}],"443/tcp":[{"HostPort":"8443"}]}`, 1)
	spec, dropped, err := carryClientOf(t, published).ReplacementSpec(context.Background(), "full")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"publishing port 53/udp on one of the host ports 5300-5310",
		"publishing port 8080/tcp on a host port Docker picks",
		"publishing port 81/tcp on a host port Docker picks",
	} {
		if !slices.Contains(dropped, want) {
			t.Errorf("dropped lacks %q: %q", want, dropped)
		}
	}
	for _, d := range dropped {
		if strings.Contains(d, "443") {
			t.Errorf("a port on a host port of its own is carried, not dropped: %q", d)
		}
	}
	if !slices.Contains(spec.Ports, PortMapping{HostPort: 8443, ContainerPort: 443, Protocol: "tcp"}) {
		t.Fatalf("ports = %+v", spec.Ports)
	}
}

// The Engine takes any negative stop timeout and waits for as long as it
// takes on each; read back, it is the spec's one way of saying that, so a
// container made with --stop-timeout -5 can still be replaced (and a
// database recreated from SpecOf for a new certificate or limit).
func TestANegativeStopTimeoutReadsAsWaitingForever(t *testing.T) {
	negative := strings.Replace(carryInspect, `"StopTimeout":30`, `"StopTimeout":-5`, 1)
	spec, err := carryClientOf(t, negative).SpecOf(context.Background(), "full")
	if err != nil {
		t.Fatal(err)
	}
	if spec.StopTimeoutSec == nil || *spec.StopTimeoutSec != -1 {
		t.Fatalf("stop timeout = %v", spec.StopTimeoutSec)
	}
	cfg, _, _, _, err := spec.toEngine()
	if err != nil || cfg.StopTimeout == nil || *cfg.StopTimeout != -1 {
		t.Fatalf("toEngine = %v, %v", cfg, err)
	}
}

// A replacement waits for the old container as long as the container asked,
// never past the caller's deadline less a minute for the replacement.
func TestAReplacementWaitsForTheStopTheContainerAskedFor(t *testing.T) {
	seconds := func(n int) *container.Config { return &container.Config{StopTimeout: &n} }
	free := context.Background()
	bounded, cancel := context.WithTimeout(free, 15*time.Minute)
	defer cancel()
	near, cancelNear := context.WithTimeout(free, 30*time.Second)
	defer cancelNear()
	for _, c := range []struct {
		name     string
		ctx      context.Context
		cfg      *container.Config
		min, max int
	}{
		{"nothing asked", bounded, &container.Config{}, 10, 10},
		{"no config", bounded, nil, 10, 10},
		{"less than ten", bounded, seconds(3), 10, 10},
		{"a minute", bounded, seconds(60), 60, 60},
		{"an hour, held to the deadline", bounded, seconds(3600), 835, 840},
		{"as long as it takes, held to the deadline", bounded, seconds(-1), 835, 840},
		{"as long as it takes, no deadline", free, seconds(-1), -1, -1},
		{"an hour, no deadline", free, seconds(3600), 3600, 3600},
		{"a deadline nearer than ten seconds of grace", near, seconds(60), 10, 10},
	} {
		if got := stopWait(c.ctx, c.cfg); got < c.min || got > c.max {
			t.Errorf("%s: %d, want %d to %d", c.name, got, c.min, c.max)
		}
	}
}

// A memory mount made a bind or a remount is a mount of something else; the
// Engine would hand those words to the runtime as mount flags.
func TestAMemoryMountRefusesTheOptionsThatMakeItAnotherMount(t *testing.T) {
	for _, options := range []string{"rbind", "size=16m,bind", "remount, ro"} {
		spec := ContainerSpec{Image: "alpine", Tmpfs: map[string]string{"/x": options}}
		if _, _, _, _, err := spec.toEngine(); err == nil || !strings.Contains(err.Error(), "cannot take the option") {
			t.Errorf("%q: %v", options, err)
		}
	}
	spec := ContainerSpec{Image: "alpine", Tmpfs: map[string]string{"/x": "rw,exec,size=16m,mode=1777,uid=1000"}}
	if _, host, _, _, err := spec.toEngine(); err != nil || host.Tmpfs["/x"] != "rw,exec,size=16m,mode=1777,uid=1000" {
		t.Fatalf("a memory mount's own options: %v", err)
	}
}
