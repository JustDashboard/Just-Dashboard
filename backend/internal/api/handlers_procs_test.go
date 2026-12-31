package api

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/procs"
)

func TestProcessListReportsTheWholeInventoryBehindAFilter(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet,
		"/api/v1/processes/inventory?limit=50&q=jd-process-name-that-cannot-exist", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET process list: %d: %s", w.Code, w.Body.String())
	}
	var got procs.ProcessList
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Available == 0 {
		t.Fatal("the host process inventory unexpectedly reported no processes")
	}
	if got.Total != 0 || len(got.Processes) != 0 || got.Truncated {
		t.Fatalf("impossible filter returned %+v", got)
	}
}

func TestOriginalProcessListResponseRemainsAnArray(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet, "/api/v1/processes/?limit=50", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET process list: %d: %s", w.Code, w.Body.String())
	}
	var got []procs.Process
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("legacy process list is no longer an array: %v", err)
	}
}

func TestProcessIdentityRefusesAReusedPID(t *testing.T) {
	started := time.Date(2026, 9, 1, 12, 0, 0, 123, time.UTC)
	process := &procs.Process{PID: 42, CreateTime: started}
	if err := requireSameProcess(process, started.Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("same process was refused: %v", err)
	}
	other := started.Add(time.Second).Format(time.RFC3339Nano)
	if err := requireSameProcess(process, other); err == nil {
		t.Fatal("a reused PID was accepted")
	}
	if err := requireSameProcess(process, "not-a-time"); err == nil {
		t.Fatal("an invalid identity was accepted")
	}
}

// Renicing arbitrary host processes changes scheduling for the whole server.
// It belongs to system.admin; the process detail UI hiding the control is only
// an affordance and must not be the permission boundary.
func TestProcessPriorityNeedsSystemAdmin(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "limited-procs", auth.RoleLimited)}
	w := c.do(http.MethodPut, "/api/v1/processes/2/priority", `{"nice":10}`, nil)
	if w.Code != http.StatusForbidden {
		t.Fatalf("limited priority update = %d, want 403: %s", w.Code, w.Body.String())
	}
}

func TestProcessPriorityRequiresANiceValue(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPut, "/api/v1/processes/2/priority", `{}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("missing nice value = %d, want 400: %s", w.Code, w.Body.String())
	}
}

// Starting a program under PM2 runs an operator-named file as a host account.
// That is code execution, not service control, and is gated accordingly.
func TestPM2StartNeedsSystemAdmin(t *testing.T) {
	s := testServer(t)
	c := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "limited-pm2", auth.RoleLimited)}
	w := c.do(http.MethodPost, "/api/v1/pm2/start", `{"account":"deploy","script":"/srv/a.js"}`, nil)
	if w.Code != http.StatusForbidden {
		t.Fatalf("limited pm2 start = %d, want 403: %s", w.Code, w.Body.String())
	}
}

func TestPM2StartRequiresAnAccountAndAScript(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/pm2/start", `{"script":"/srv/a.js"}`, nil)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("missing account = %d, want 400: %s", w.Code, w.Body.String())
	}
}

func TestProcessTreeReportsTheParentChain(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet, "/api/v1/processes/"+strconv.Itoa(os.Getpid())+"/tree", "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET process tree: %d: %s", w.Code, w.Body.String())
	}
	var got procs.ProcessTree
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Ancestors) == 0 || got.Ancestors[len(got.Ancestors)-1].PID != int32(os.Getppid()) {
		t.Fatalf("ancestors = %+v, want the chain ending in ppid %d", got.Ancestors, os.Getppid())
	}
	if got.Children == nil {
		t.Fatal("children must be a list, not null")
	}
	if w := c.do(http.MethodGet, "/api/v1/processes/2147483000/tree", "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("missing pid = %d, want 404", w.Code)
	}
}

func TestProcessDetailReportsSocketsWithoutEnvironment(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodGet, "/api/v1/processes/"+strconv.Itoa(os.Getpid()), "", nil)
	if w.Code != http.StatusOK {
		t.Fatalf("GET process detail: %d: %s", w.Code, w.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if _, leaked := got["environ"]; leaked {
		t.Fatal("process detail must never carry the environment")
	}
	if got["openFilesLimit"] == nil {
		t.Fatalf("open files limit missing from %v", got)
	}
}

// The kernel ignores a signal sent from user space to one of its threads, so
// the route says so instead of reporting a Kill that changed nothing.
func TestSignalRefusesAKernelThread(t *testing.T) {
	stat, err := os.ReadFile("/proc/2/stat")
	if err != nil || !strings.Contains(string(stat), "(kthreadd)") {
		t.Skip("no kthreadd in this PID namespace")
	}
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/processes/2/signal", `{"signal":"SIGCONT"}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "kernel_thread") {
		t.Fatalf("signal to kthreadd = %d %s, want 409 kernel_thread", w.Code, w.Body.String())
	}
}

func TestProcessDetailCarriesItsHistory(t *testing.T) {
	c, _ := newClient(t)
	path := "/api/v1/processes/" + strconv.Itoa(os.Getpid())
	var got procs.Process
	read := func() {
		w := c.do(http.MethodGet, path, "", nil)
		if w.Code != http.StatusOK {
			t.Fatalf("GET detail: %d: %s", w.Code, w.Body.String())
		}
		got = procs.Process{}
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
	}
	read()
	// A read inside the first second keeps the window's start, so the first
	// read after it measures the whole window.
	waitFor(t, "a measured window", func() bool { read(); return got.CPUReady })
	if len(got.History) != 1 {
		t.Fatalf("measured read: %d history points, want one", len(got.History))
	}
}

// The unit list carries each unit's live readings from one `systemctl show`
// over the loaded units, the manager's state, and a CPU share once a unit has
// been read twice; the unit files are listed once for all the reads.
func TestUnitListCarriesReadingsAndTheManager(t *testing.T) {
	s, bin := engineHost(t, map[string]string{"systemctl": `
case "$1" in
list-units)
	echo '[{"unit":"nginx.service","load":"loaded","active":"active","sub":"running","description":"nginx"},{"unit":"ghost.service","load":"not-found","active":"inactive","sub":"dead","description":"ghost.service"}]' ;;
list-unit-files)
	echo '[{"unit_file":"nginx.service","state":"enabled"}]' ;;
show)
	case "$*" in
	*Version*) printf 'Version=257.4-1ubuntu3.2\nSystemState=degraded\n' ;;
	*)
		cpu=3; [ -f "$0.cpu" ] && read cpu < "$0.cpu"
		printf 'Id=nginx.service\nType=forking\nActiveState=active\nInvocationID=a\nMainPID=812\nMemoryCurrent=48234496\nTasksCurrent=5\nCPUUsageNSec=%s000000000\nNRestarts=0\nResult=success\nExecMainCode=0\nExecMainStatus=0\nActiveEnterTimestampMonotonic=1000000\nStateChangeTimestampMonotonic=1000000\nFragmentPath=/usr/lib/systemd/system/nginx.service\n' "$cpu" ;;
	esac ;;
esac
`})
	c := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}

	var body struct {
		Available  bool
		RatesReady bool
		Manager    struct{ Version, State string }
		Units      []procs.Unit
	}
	read := func() {
		w := c.do(http.MethodGet, "/api/v1/systemd/", "", nil)
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil {
			t.Fatalf("list: %d %s", w.Code, w.Body.String())
		}
	}
	read()
	if body.Manager.State != "degraded" || body.Manager.Version != "257.4-1ubuntu3.2" {
		t.Fatalf("manager = %+v", body.Manager)
	}
	if body.RatesReady || len(body.Units) != 2 {
		t.Fatalf("first read: ready %v, %d units", body.RatesReady, len(body.Units))
	}
	// The counter moves three seconds once, and every read after that sees the
	// same: a read inside the first second keeps the window's start, so the
	// first read after it measures the three seconds over a little more than one.
	if err := os.WriteFile(filepath.Join(bin, "systemctl.cpu"), []byte("6\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "a measured window", func() bool { read(); return body.RatesReady })
	nginx := body.Units[0]
	if nginx.Name != "nginx.service" || nginx.MainPID != 812 || nginx.Memory != 48234496 ||
		nginx.Tasks != 5 || nginx.Fragment == "" || nginx.SinceUnix == 0 {
		t.Fatalf("nginx = %+v", nginx)
	}
	// Three seconds of CPU over a window of a little more than one.
	if !body.RatesReady || !nginx.CPUReady || nginx.CPUPercent < 150 || nginx.CPUPercent > 300 {
		t.Fatalf("second read: ready %v, nginx %v%% (%v)", body.RatesReady, nginx.CPUPercent, nginx.CPUReady)
	}
	// A unit systemd has no file for is listed, and not asked about.
	if body.Units[1].Name != "ghost.service" || body.Units[1].CPUReady {
		t.Fatalf("ghost = %+v", body.Units[1])
	}
	log := shimLog(t, bin, "systemctl")
	if strings.Count(log, "list-unit-files") != 1 {
		t.Fatalf("unit files listed %d times over the reads", strings.Count(log, "list-unit-files"))
	}
	if strings.Contains(log, "ghost.service") {
		t.Fatalf("a unit that is not loaded was shown: %q", log)
	}

	// The detail route measures too, and returns the windows kept.
	w := c.do(http.MethodGet, "/api/v1/systemd/nginx.service", "", nil)
	var detail struct{ Unit procs.Unit }
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &detail) != nil {
		t.Fatalf("detail: %d %s", w.Code, w.Body.String())
	}
	if len(detail.Unit.History) == 0 {
		t.Fatalf("detail carried no history: %s", w.Body.String())
	}
}

// startProbe starts a sleeping child with an environment of its own, for a
// route to read or signal; it is ended when the test is.
func startProbe(t *testing.T, name string, arg ...string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(name, arg...)
	cmd.Env = []string{"PATH=/usr/bin:/bin", "JD_PROBE_TOKEN=s3cret-probe"}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	return cmd
}

// The process page's slower read carries the environment, which carries
// credentials: an administrator reads them, anybody else reads them masked,
// as a container's are.
func TestProcessInspectMasksCredentialsForAnyoneButAnAdministrator(t *testing.T) {
	probe := startProbe(t, "sleep", "30")
	path := "/api/v1/processes/" + strconv.Itoa(probe.Process.Pid) + "/inspect"
	read := func(c *client) procs.ProcessInspect {
		t.Helper()
		var got procs.ProcessInspect
		for range 50 {
			w := c.do(http.MethodGet, path, "", nil)
			if w.Code != http.StatusOK {
				t.Fatalf("GET inspect: %d: %s", w.Code, w.Body.String())
			}
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			// The child is a copy of the test until exec lands.
			if len(got.Argv) > 0 && got.Argv[0] == "sleep" {
				return got
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatalf("argv = %q, want sleep's", got.Argv)
		return got
	}

	admin, _ := newClient(t)
	got := read(admin)
	if !got.EnvironmentReadable || !slices.Contains(got.Environment, "JD_PROBE_TOKEN=s3cret-probe") {
		t.Fatalf("administrator's environment = %v", got.Environment)
	}
	if !got.Identity.Ready || got.ThreadsTotal == 0 || !got.Files.Ready || got.CreateTime.IsZero() {
		t.Fatalf("inspect = %+v", got)
	}

	s := testServer(t)
	limited := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "limited-inspect", auth.RoleLimited)}
	masked := read(limited)
	if slices.Contains(masked.Environment, "JD_PROBE_TOKEN=s3cret-probe") || !slices.Contains(masked.Environment, "JD_PROBE_TOKEN="+dockerx.RedactedEnvValue) {
		t.Fatalf("limited environment = %v, want the token masked", masked.Environment)
	}
	if w := admin.do(http.MethodGet, "/api/v1/processes/2147483000/inspect", "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("missing pid = %d, want 404", w.Code)
	}
}

// A worker pool is ended in one press: the process first, then everything it
// started, and the answer names every PID the signal reached.
func TestASignalWithItsChildrenReachesTheWholeTree(t *testing.T) {
	shell := startProbe(t, "sh", "-c", "sleep 30 & sleep 30 & wait")
	pid := int32(shell.Process.Pid)
	var below []int32
	for range 100 {
		below, _ = procs.Descendants(context.Background(), pid)
		if len(below) == 2 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if len(below) != 2 {
		t.Fatalf("descendants = %v, want the two sleeps", below)
	}
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/processes/"+strconv.Itoa(int(pid))+"/signal",
		`{"signal":"SIGKILL","tree":true}`, nil)
	if w.Code != http.StatusOK {
		t.Fatalf("tree signal = %d: %s", w.Code, w.Body.String())
	}
	var got struct {
		Signalled []int32 `json:"signalled"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Signalled) != 3 || got.Signalled[0] != pid {
		t.Fatalf("signalled = %v, want the shell first and both sleeps", got.Signalled)
	}
	for _, child := range below {
		gone := false
		for range 100 {
			stat, err := os.ReadFile("/proc/" + strconv.Itoa(int(child)) + "/stat")
			if err != nil || strings.Contains(string(stat), ") Z ") {
				gone = true
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		if !gone {
			t.Errorf("child %d is still running", child)
		}
	}
}

// The dashboard's own process is below its parent, so ending the parent with
// its children would end the page that asked; the route refuses it whole.
func TestASignalWithItsChildrenRefusesTheDashboardsOwnTree(t *testing.T) {
	c, _ := newClient(t)
	w := c.do(http.MethodPost, "/api/v1/processes/"+strconv.Itoa(os.Getppid())+"/signal",
		`{"signal":"SIGCONT","tree":true}`, nil)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "own_tree") {
		t.Fatalf("own tree = %d %s, want 409 own_tree", w.Code, w.Body.String())
	}
}

// The out-of-memory bias decides which process the kernel ends first when
// memory runs out: a system administrator's setting, read back from the
// kernel's own file.
func TestTheOutOfMemoryBiasIsSetAndNeedsSystemAdmin(t *testing.T) {
	probe := startProbe(t, "sleep", "30")
	path := "/api/v1/processes/" + strconv.Itoa(probe.Process.Pid) + "/oom"

	s := testServer(t)
	limited := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "limited-oom", auth.RoleLimited)}
	if w := limited.do(http.MethodPut, path, `{"adj":500}`, nil); w.Code != http.StatusForbidden {
		t.Fatalf("limited oom = %d, want 403", w.Code)
	}

	c, _ := newClient(t)
	if w := c.do(http.MethodPut, path, `{}`, nil); w.Code != http.StatusBadRequest {
		t.Fatalf("missing adj = %d, want 400", w.Code)
	}
	if w := c.do(http.MethodPut, path, `{"adj":1001}`, nil); w.Code != http.StatusBadRequest {
		t.Fatalf("adj out of range = %d, want 400", w.Code)
	}
	// Raising a process's own bias needs no privilege, so this runs as any
	// account; lowering it below where it started would need CAP_SYS_RESOURCE.
	if w := c.do(http.MethodPut, path, `{"adj":500}`, nil); w.Code != http.StatusNoContent {
		t.Fatalf("set oom = %d: %s", w.Code, w.Body.String())
	}
	b, err := os.ReadFile("/proc/" + strconv.Itoa(probe.Process.Pid) + "/oom_score_adj")
	if err != nil || strings.TrimSpace(string(b)) != "500" {
		t.Fatalf("oom_score_adj = %q %v, want 500", b, err)
	}
}

// A process's command line carries `--password` as a container's does: below
// system.admin it is withheld on the list, the search, the detail, the tree
// and the inspect read; an administrator reads it.
func TestAProcessCommandLineWithholdsCredentialsBelowAnAdministrator(t *testing.T) {
	probe := startProbe(t, "sh", "-c", "sleep 30; :", "sh", "--password=s3cret-argv", "--port", "8080")
	pid := strconv.Itoa(probe.Process.Pid)
	admin, s := newClient(t)
	reader := &client{t: t, h: s.Routes(), cookie: signInAs(t, s, "argv-reader", auth.RoleReadOnly)}
	detail := func(c *client) procs.Process {
		t.Helper()
		var got procs.Process
		for range 50 {
			w := c.do(http.MethodGet, "/api/v1/processes/"+pid, "", nil)
			if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &got) != nil {
				t.Fatalf("detail: %d %s", w.Code, w.Body.String())
			}
			// The child is a copy of the test until exec lands.
			if strings.Contains(got.Cmdline, "--port 8080") {
				return got
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatalf("cmdline = %q, want the probe's", got.Cmdline)
		return got
	}
	if got := detail(admin).Cmdline; !strings.Contains(got, "--password=s3cret-argv") {
		t.Fatalf("administrator's cmdline = %q", got)
	}
	if got := detail(reader).Cmdline; strings.Contains(got, "s3cret-argv") ||
		!strings.Contains(got, "--password="+dockerx.RedactedEnvValue+" --port 8080") {
		t.Fatalf("reader's cmdline = %q", got)
	}

	// The search reads what the reader is shown, so it cannot test a guess.
	search := func(c *client, q string) bool {
		t.Helper()
		w := c.do(http.MethodGet, "/api/v1/processes/inventory?limit=500&q="+q, "", nil)
		var list procs.ProcessList
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &list) != nil {
			t.Fatalf("inventory: %d %s", w.Code, w.Body.String())
		}
		for _, p := range list.Processes {
			if p.PID == int32(probe.Process.Pid) {
				if strings.Contains(p.Cmdline, "s3cret-argv") && c == reader {
					t.Fatalf("the reader's row holds the password: %q", p.Cmdline)
				}
				return true
			}
		}
		return false
	}
	if !search(admin, "s3cret-argv") || search(reader, "s3cret-argv") || !search(reader, "8080") {
		t.Fatal("the search answered a reader's guess at a password, or lost the process")
	}

	var tree procs.ProcessTree
	w := reader.do(http.MethodGet, "/api/v1/processes/"+strconv.Itoa(os.Getpid())+"/tree", "", nil)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &tree) != nil {
		t.Fatalf("tree: %d %s", w.Code, w.Body.String())
	}
	// Only the probe's row: the test's own ancestors are whatever ran it.
	found := false
	for _, child := range tree.Children {
		if child.PID == int32(probe.Process.Pid) {
			found = true
			if strings.Contains(child.Cmdline, "s3cret-argv") || !strings.Contains(child.Cmdline, dockerx.RedactedEnvValue) {
				t.Fatalf("the reader's tree shows the probe as %q", child.Cmdline)
			}
		}
	}
	if !found {
		t.Fatalf("the tree lost the probe: %+v", tree.Children)
	}

	var inspect procs.ProcessInspect
	w = reader.do(http.MethodGet, "/api/v1/processes/"+pid+"/inspect", "", nil)
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &inspect) != nil {
		t.Fatalf("inspect: %d %s", w.Code, w.Body.String())
	}
	if !slices.Contains(inspect.Argv, "--password="+dockerx.RedactedEnvValue) || slices.Contains(inspect.Argv, "--password=s3cret-argv") {
		t.Fatalf("reader's argv = %q", inspect.Argv)
	}
}

// A crontab holds `PGPASSWORD=` and `--password` as a container does: below
// system.admin both are withheld, in the parsed jobs and variables and in the
// raw text the editor shows, and its revision is the masked text's; an
// administrator, who may save it, reads it whole.
func TestACrontabWithholdsCredentialsBelowAnAdministrator(t *testing.T) {
	raw := "PGPASSWORD=s3cret-env\nMAILTO=ops@example.test\n" +
		"0 3 * * * pg_dump --password=s3cret-flag -h db.example.test app\n" +
		"0 4 * * * curl -fsS https://ops:s3cret-url@hooks.example.test/ping\n"
	crontab := func() *procs.Crontab {
		return &procs.Crontab{
			Raw: raw, Revision: "real", Env: []string{"PGPASSWORD=s3cret-env", "MAILTO=ops@example.test"},
			Jobs: []procs.CronJob{
				{Line: 3, Command: "pg_dump --password=s3cret-flag -h db.example.test app", Raw: strings.Split(raw, "\n")[2]},
				{Line: 4, Command: "curl -fsS https://ops:s3cret-url@hooks.example.test/ping", Raw: strings.Split(raw, "\n")[3]},
			},
		}
	}
	admin := crontab()
	withholdCrontab(specRequest(t, auth.RoleAdmin), admin)
	if admin.Raw != raw || admin.Revision != "real" {
		t.Fatalf("administrator's crontab changed: %+v", admin)
	}
	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		got := crontab()
		withholdCrontab(specRequest(t, role), got)
		text, _ := json.Marshal(got)
		for _, secret := range []string{"s3cret-env", "s3cret-flag", "s3cret-url"} {
			if strings.Contains(string(text), secret) {
				t.Fatalf("%s reads %q: %s", role, secret, text)
			}
		}
		hidden := dockerx.RedactedEnvValue
		want := "PGPASSWORD=" + hidden + "\nMAILTO=ops@example.test\n" +
			"0 3 * * * pg_dump --password=" + hidden + " -h db.example.test app\n" +
			"0 4 * * * curl -fsS https://ops:" + hidden + "@hooks.example.test/ping\n"
		if got.Raw != want || got.Revision == "real" {
			t.Fatalf("%s raw = %q, revision %q", role, got.Raw, got.Revision)
		}
		if got.Env[1] != "MAILTO=ops@example.test" || got.Jobs[0].Command != "pg_dump --password="+hidden+" -h db.example.test app" {
			t.Fatalf("%s: %+v", role, got)
		}
	}
}

func TestUnitSummarySkipsTheManagerAndLiveReadings(t *testing.T) {
	s, bin := engineHost(t, map[string]string{"systemctl": `
case "$1" in
list-units)
	echo '[{"unit":"web.service","load":"loaded","active":"active","sub":"running","description":"web"},{"unit":"failed.service","load":"loaded","active":"failed","sub":"dead"}]' ;;
list-unit-files)
	echo '[]' ;;
esac
`})
	c := &client{t: t, h: s.Routes(), cookie: signIn(t, s)}
	rec := c.do(http.MethodGet, "/api/v1/systemd/?view=summary&state=active", "", nil)
	var summary struct {
		Available bool
		Units     []procs.Unit
	}
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &summary) != nil || !summary.Available ||
		len(summary.Units) != 1 || summary.Units[0].Name != "web.service" || summary.Units[0].ActiveState != "active" ||
		strings.Contains(rec.Body.String(), "description") || strings.Contains(rec.Body.String(), "manager") {
		t.Fatalf("summary: %d %s", rec.Code, rec.Body.String())
	}
	// Which folders hold the units is asked once and is no unit's reading.
	log := strings.ReplaceAll(shimLog(t, bin, "systemctl"), "show -p UnitPath --value", "")
	if strings.Contains(log, "show") {
		t.Fatalf("summary asked for live readings: %s", log)
	}
}
