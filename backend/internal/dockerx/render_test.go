package dockerx

import (
	"strings"
	"testing"
)

// The rendered command is shown to the operator as "this is exactly what
// creating it will do", and is meant to be copied and run. A rendering that is
// merely close is worse than none at all, so these pin the parts that decide
// whether it is still the same command.

func sampleSpec() ContainerSpec {
	return ContainerSpec{
		Name:          "shop-db",
		Image:         "postgres:16-alpine",
		RestartPolicy: "unless-stopped",
		Env:           []EnvVar{{Name: "POSTGRES_PASSWORD", Value: "hunter2"}},
		Ports:         []PortMapping{{HostIP: "127.0.0.1", HostPort: 5432, ContainerPort: 5432, Protocol: "tcp"}},
		Mounts:        []MountSpec{{Type: "volume", Source: "shop-db-data", Target: "/var/lib/postgresql/data"}},
		Limits:        ResourceLimits{MemoryMB: 512, CPUs: 1.5},
		Networks:      []string{"shop"},
	}
}

// The image is the single most important token in the line. It used to be
// appended to the last flag's line — `--memory 512m postgres:16-alpine` — where
// it is the easiest thing on screen to miss.
func TestRunCommandPutsImageOnItsOwnLine(t *testing.T) {
	got := sampleSpec().RunCommand()
	lines := strings.Split(got, "\n")
	last := strings.TrimSpace(lines[len(lines)-1])
	if last != "postgres:16-alpine" {
		t.Errorf("the image should be the last line on its own, got %q\nfull command:\n%s", last, got)
	}
	for _, line := range lines {
		if strings.Contains(line, "--memory") && strings.Contains(line, "postgres") {
			t.Errorf("the image must not share a line with a flag: %q", line)
		}
	}
}

func TestRunCommandCarriesTheChoicesThatMatter(t *testing.T) {
	got := sampleSpec().RunCommand()
	for _, want := range []string{
		"--name shop-db",
		"--restart unless-stopped",
		// The bind address is the difference between a database on the
		// internet and one that is not; losing it in the rendering would make
		// the command a lie in the most expensive direction.
		"--publish 127.0.0.1:5432:5432",
		"--mount type=volume,source=shop-db-data,target=/var/lib/postgresql/data",
		"--memory 512m",
		"--cpus 1.5",
		"--network shop",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}

// A value with a space or a quote in it has to survive being pasted into a
// shell, or the command does something different from what the form said.
func TestRunCommandQuotesAwkwardValues(t *testing.T) {
	spec := ContainerSpec{
		Image: "alpine",
		Env: []EnvVar{
			{Name: "GREETING", Value: "hello world"},
			{Name: "QUOTED", Value: "it's fine"},
		},
	}
	got := spec.RunCommand()
	if !strings.Contains(got, `--env 'GREETING=hello world'`) {
		t.Errorf("a value with a space must be quoted:\n%s", got)
	}
	if !strings.Contains(got, `'QUOTED=it'\''s fine'`) {
		t.Errorf("a single quote must be escaped, not dropped:\n%s", got)
	}
}

func TestComposeServiceShape(t *testing.T) {
	got := sampleSpec().ComposeService("db")
	for _, want := range []string{
		"services:",
		"  db:",
		"    image: postgres:16-alpine",
		"    container_name: shop-db",
		"    restart: unless-stopped",
		`      - "127.0.0.1:5432:5432"`,
		`      - "shop-db-data:/var/lib/postgresql/data"`,
		"          memory: 512M",
		"volumes:",
		"    external: true",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
	// A volume marked external that does not exist yet is a loud error at
	// deploy time; the file has to say how to get the other behaviour.
	if !strings.Contains(got, "# These already exist on this server") {
		t.Errorf("the external volume choice must explain itself in the file:\n%s", got)
	}
}

// YAML's implicit typing is the classic way a config means something other
// than what was written: an unquoted `no` is false, and an unquoted version
// number is a float.
func TestComposeQuotesAmbiguousValues(t *testing.T) {
	spec := ContainerSpec{
		Image: "alpine",
		Env: []EnvVar{
			{Name: "ENABLED", Value: "no"},
			{Name: "VERSION", Value: "1.20"},
			{Name: "PLAIN", Value: "alpha"},
		},
	}
	got := spec.ComposeService("app")
	for _, want := range []string{`ENABLED: "no"`, `VERSION: "1.20"`, `PLAIN: alpha`} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}

func TestImageRefDefaultsTheTag(t *testing.T) {
	cases := map[string]string{
		"nginx":                "nginx:latest",
		"nginx:alpine":         "nginx:alpine",
		"ghcr.io/org/app":      "ghcr.io/org/app:latest",
		"ghcr.io/org/app:1.2":  "ghcr.io/org/app:1.2",
		"registry:5000/app":    "registry:5000/app:latest",
		"registry:5000/app:v1": "registry:5000/app:v1",
	}
	for in, want := range cases {
		if got := ImageRef(in); got != want {
			t.Errorf("ImageRef(%q) = %q, want %q", in, got, want)
		}
	}
}

// Logging has to survive both renderings, because a spec field that neither
// text shows is one an operator copying the command out of this dashboard
// loses silently — and because the cap this product offers as a remedy is
// worth nothing if the compose it writes does not carry it.
func TestBothRenderingsCarryTheLogCap(t *testing.T) {
	spec := ContainerSpec{Image: "nginx:alpine", Name: "web", Logging: CappedLogging()}

	run := spec.RunCommand()
	for _, want := range []string{"--log-driver json-file", "--log-opt max-file=3", "--log-opt max-size=10m"} {
		if !strings.Contains(run, want) {
			t.Errorf("the run command is missing %q:\n%s", want, run)
		}
	}

	yaml := spec.ComposeService("web")
	for _, want := range []string{"logging:", "driver: json-file", `max-size: "10m"`, `max-file: "3"`} {
		if !strings.Contains(yaml, want) {
			t.Errorf("the compose service is missing %q:\n%s", want, yaml)
		}
	}
	// max-file must be a string. Unquoted it is an int to every YAML parser,
	// and the daemon refuses an int here — which fails at `up`, long after the
	// preview said the file was fine.
	if strings.Contains(yaml, "max-file: 3\n") {
		t.Error("max-file rendered as an integer; the daemon requires a string")
	}
}

// Rendering must not reorder itself between two identical requests. Go
// randomises map iteration, so an unsorted options map makes the live preview
// shuffle its own lines as the operator types.
func TestLogOptionsRenderInAStableOrder(t *testing.T) {
	spec := ContainerSpec{Image: "nginx", Logging: LogConfig{
		Driver:  "json-file",
		Options: map[string]string{"max-size": "10m", "max-file": "3", "compress": "true"},
	}}
	first := spec.RunCommand()
	for i := 0; i < 20; i++ {
		if got := spec.RunCommand(); got != first {
			t.Fatalf("render %d differed from the first:\n%s\n%s", i, first, got)
		}
	}
}

// Compose takes a health test as a list only behind its marker; the spec's
// one-word test is a shell line (HealthSpec.toEngine), several words are an
// exec form. `docker compose config` refuses `test: ["true"]`.
func TestComposeHealthTestCarriesItsMarker(t *testing.T) {
	for _, c := range []struct {
		test []string
		want string
	}{
		{[]string{"curl -f http://localhost/"}, `test: ["CMD-SHELL", "curl -f http://localhost/"]`},
		{[]string{"pg_isready", "-U", "app"}, `test: ["CMD", "pg_isready", "-U", "app"]`},
		{[]string{"CMD", "true"}, `test: ["CMD", "true"]`},
		{[]string{"CMD-SHELL", "true"}, `test: ["CMD-SHELL", "true"]`},
	} {
		spec := ContainerSpec{Image: "alpine", Health: &HealthSpec{Test: c.test, IntervalSec: 5}}
		if got := spec.ComposeService("web"); !strings.Contains(got, "      "+c.want+"\n") {
			t.Errorf("%q: compose lacks %s:\n%s", c.test, c.want, got)
		}
	}
}

// --health-cmd is one line a shell runs, so the words of an exec form are
// quoted: a word with a space stays one word.
func TestRunLineQuotesTheWordsOfAnExecHealthTest(t *testing.T) {
	for _, c := range []struct {
		test []string
		want string
	}{
		{[]string{"CMD", "sh", "-c", "test -f /ready"}, `--health-cmd 'sh -c '\''test -f /ready'\'''`},
		{[]string{"pg_isready", "-U", "app user"}, `--health-cmd 'pg_isready -U '\''app user'\'''`},
		{[]string{"curl -f http://localhost/"}, `--health-cmd 'curl -f http://localhost/'`},
		{[]string{"CMD-SHELL", "curl -f http://localhost/ || exit 1"}, `--health-cmd 'curl -f http://localhost/ || exit 1'`},
	} {
		spec := ContainerSpec{Image: "alpine", Health: &HealthSpec{Test: c.test}}
		if got := spec.RunCommand(); !strings.Contains(got, c.want) {
			t.Errorf("%q: run lacks %s:\n%s", c.test, c.want, got)
		}
	}
}

// --mount and the long --network are one line of CSV to the CLI, so a field
// with a comma or a quote is quoted: Docker takes an alias such as "a,b".
func TestRunLineQuotesACommaInAMountOrNetworkField(t *testing.T) {
	spec := ContainerSpec{
		Image:            "alpine",
		Networks:         []string{"net"},
		NetworkEndpoints: map[string]EndpointSpec{"net": {Aliases: []string{"a,b", `c"d`, "plain"}}},
		Mounts:           []MountSpec{{Type: "volume", Source: "vol", Target: "/data,old"}},
	}
	got := spec.RunCommand()
	for _, want := range []string{
		`--network 'name=net,"alias=a,b","alias=c""d",alias=plain'`,
		`--mount 'type=volume,source=vol,"target=/data,old"'`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("run lacks %s:\n%s", want, got)
		}
	}
	plain := ContainerSpec{Image: "alpine", Mounts: []MountSpec{{Type: "volume", Source: "vol", Target: "/data"}}}
	if got := plain.RunCommand(); !strings.Contains(got, "--mount type=volume,source=vol,target=/data") {
		t.Errorf("a plain mount is quoted:\n%s", got)
	}
}

// Compose refuses a pids_limit beside a deploy.resources.limits that does
// not hold the same figure, so the figure goes with the other limits when
// there are any. Memory-node pinning has no compose key and is said.
func TestComposeHoldsTheProcessLimitWhereComposeTakesIt(t *testing.T) {
	alone := ContainerSpec{Image: "alpine", Limits: ResourceLimits{PidsLimit: 100}}
	if got := alone.ComposeService("web"); !strings.Contains(got, "    pids_limit: 100\n") || strings.Contains(got, "deploy:") {
		t.Errorf("a process limit alone:\n%s", got)
	}
	beside := ContainerSpec{Image: "alpine", Limits: ResourceLimits{MemoryMB: 128, PidsLimit: 100, CpusetMems: "0"}}
	got := beside.ComposeService("web")
	if !strings.Contains(got, "        limits:\n          memory: 128M\n          pids: 100\n") || strings.Contains(got, "pids_limit") {
		t.Errorf("a process limit beside a memory limit:\n%s", got)
	}
	if !strings.Contains(got, "    # compose has no key for --cpuset-mems 0;") {
		t.Errorf("memory-node pinning is not said:\n%s", got)
	}
}

// Compose reads `$NAME` in any value as one of its own variables and some
// plain scalars as numbers or dates, so the file has to say each value as the
// container has it: a password with a dollar in it, Traefik's `$apr1$` hash,
// a shell's `$HOME`, and the strings 0x1F, 0o17, 1_000, 2024-01-01 and .inf.
func TestComposeKeepsDollarsAndNumberLikeStringsAsWritten(t *testing.T) {
	spec := ContainerSpec{
		Image:   "alpine",
		Command: []string{"sh", "-c", "echo $HOME"},
		Env: []EnvVar{
			{Name: "PASSWORD", Value: "pa$word"},
			{Name: "HEX", Value: "0x1F"},
			{Name: "OCTAL", Value: "0o17"},
			{Name: "GROUPED", Value: "1_000"},
			{Name: "DAY", Value: "2024-01-01"},
			{Name: "INFINITE", Value: ".inf"},
			{Name: "FLAG", Value: "-v"},
		},
		Labels: []LabelSpec{{Name: "traefik.http.middlewares.auth.basicauth.users", Value: "admin:$apr1$x$y"}},
	}
	got := spec.ComposeService("app")
	for _, want := range []string{
		`command: ["sh", "-c", "echo $$HOME"]`,
		`PASSWORD: pa$$word`,
		`HEX: "0x1F"`,
		`OCTAL: "0o17"`,
		`GROUPED: "1_000"`,
		`DAY: "2024-01-01"`,
		`INFINITE: ".inf"`,
		`FLAG: "-v"`,
		`traefik.http.middlewares.auth.basicauth.users: "admin:$$apr1$$x$$y"`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in:\n%s", want, got)
		}
	}
}
