package dockerx

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
)

// fakeComposeBy puts a docker on PATH that writes its argv, the compose
// variables it was given and its stdin to a file, one invocation per line,
// and answers `config --format json` with portsJSON and anything else with
// answer. It is never the real docker.
func fakeComposeBy(t *testing.T, answer, portsJSON string) (capture string) {
	t.Helper()
	bin := t.TempDir()
	capture = filepath.Join(t.TempDir(), "capture")
	script := `#!/bin/sh
stdin=""
case " $* " in *" -f - "*) stdin=$(cat | tr '\n' '~') ;; esac
printf 'argv=%s env=%s|%s|%s stdin=%s\n' "$*" "${COMPOSE_FILE-unset}" "${COMPOSE_PROJECT_NAME-unset}" "${COMPOSE_ENV_FILES-unset}" "$stdin" >> "$JD_FAKE_COMPOSE_CAPTURE"
case " $* " in
*" config --format json "*) printf '%s' "$JD_FAKE_COMPOSE_JSON" ;;
*) printf '%s' "$JD_FAKE_COMPOSE_ANSWER" ;;
esac
`
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("JD_FAKE_COMPOSE_CAPTURE", capture)
	t.Setenv("JD_FAKE_COMPOSE_ANSWER", answer)
	t.Setenv("JD_FAKE_COMPOSE_JSON", portsJSON)
	return capture
}

// A draft of a stack's file is checked as Deploy reads it: in that file's
// place among the stack's others, with its name and env file, and none of
// the dashboard's own COMPOSE_* variables. Checked alone, a file an override
// completes was refused and the env file's variables read as unset.
func TestADraftIsValidatedAsTheStackIsRun(t *testing.T) {
	st, dir := labelledStack(t)
	capture := fakeComposeBy(t, "web\n", "")
	t.Setenv("COMPOSE_FILE", "/elsewhere/compose.yaml")
	t.Setenv("COMPOSE_PROJECT_NAME", "elsewhere")
	t.Setenv("COMPOSE_ENV_FILES", "/elsewhere/.env")

	draft := "services:\n  web:\n    image: nginx:1.27\n"
	v, err := New("").ValidateStackCompose(context.Background(), StackProject(st), filepath.Join(dir, "compose.yaml"), draft)
	if err != nil || !v.Valid || strings.Join(v.Services, ",") != "web" {
		t.Fatalf("ValidateStackCompose = %+v, %v", v, err)
	}
	runs := capturedRuns(t, capture)
	if len(runs) != 3 {
		t.Fatalf("runs = %q", runs)
	}
	want := "argv=compose --project-name shop --project-directory " + dir +
		" -f - -f " + filepath.Join(dir, "compose.prod.yaml") +
		" --env-file " + filepath.Join(dir, "prod.env") + " config --quiet env=unset|unset|unset stdin=" + strings.ReplaceAll(draft, "\n", "~")
	if runs[0] != want {
		t.Fatalf("validation\n got %s\nwant %s", runs[0], want)
	}

	// A file the stack is not run with is read first, before the stack's own.
	other := filepath.Join(dir, "compose.extra.yaml")
	writeFiles(t, dir, map[string]string{"compose.extra.yaml": "services: {}\n"})
	if _, err := New("").ValidateStackCompose(context.Background(), StackProject(st), other, draft); err != nil {
		t.Fatal(err)
	}
	runs = capturedRuns(t, capture)
	if last := runs[len(runs)-1]; !strings.HasPrefix(last, "argv=compose --project-name shop --project-directory "+dir+" -f - -f "+filepath.Join(dir, "compose.yaml")+" -f ") {
		t.Fatalf("a file outside the stack's list = %s", last)
	}
}

// What Deploy refuses, the check says: a stack whose other file is a pipe
// is invalid for that reason, and compose is not asked.
func TestADraftOfAStackThatDoesNotCheckOutIsInvalid(t *testing.T) {
	st, dir := labelledStack(t)
	fifo := filepath.Join(dir, "compose.prod.yaml")
	if err := os.Remove(fifo); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skip("no fifo here:", err)
	}
	capture := fakeComposeBy(t, "", "")
	v, err := New("").ValidateStackCompose(context.Background(), StackProject(st), filepath.Join(dir, "compose.yaml"), "services: {}\n")
	if err != nil || v.Valid || !strings.Contains(v.Error, "not a regular file") {
		t.Fatalf("ValidateStackCompose = %+v, %v", v, err)
	}
	if runs := capturedRuns(t, capture); len(runs) != 0 {
		t.Fatalf("compose ran for a stack that does not check out: %q", runs)
	}
	gone := StackProject(st)
	gone.Dir = filepath.Join(dir, "gone")
	if v, err := New("").ValidateStackCompose(context.Background(), gone, "compose.yaml", "services: {}\n"); err != nil || v.Valid ||
		!strings.Contains(v.Error, "is not on disk") {
		t.Fatalf("a missing folder = %+v, %v", v, err)
	}
}

// A service name reaches compose's argv after the verb, where `--volumes`
// or `-t0` is an option: only a name compose accepts is passed.
func TestAServiceNameIsNeverAFlag(t *testing.T) {
	// _x and .y are names Compose 5.6 lists from `config --services`.
	for _, name := range []string{"web", "db_1", "api.v2", "W-9", "_migrate", ".hidden", "_"} {
		if !ValidComposeService(name) {
			t.Errorf("%q is a compose service name", name)
		}
	}
	for _, name := range []string{"-t0", "--volumes", "-", "-_x", ".", "..", "web app", "web;rm", "../x", "a/b", "", strings.Repeat("a", 129)} {
		if ValidComposeService(name) {
			t.Errorf("%q passed as a service name", name)
		}
	}
	st, _ := labelledStack(t)
	capture := fakeComposeBy(t, "", "")
	if _, err := New("").RunCompose(context.Background(), StackProject(st), ComposeStop, "--timeout=0"); err == nil {
		t.Fatal("RunCompose ran with a flag for a service")
	}
	out := make(chan LogLine, 8)
	if _, err := New("").RunComposeStream(context.Background(), StackProject(st), ComposeRestart, "-t0", out); err == nil {
		t.Fatal("RunComposeStream ran with a flag for a service")
	}
	if runs := capturedRuns(t, capture); len(runs) != 0 {
		t.Fatalf("compose ran: %q", runs)
	}
}

// The POST routes and the streaming runner run one table of steps: build,
// update and recreate answered "unknown action" from the POST without
// running, and update is the pull and then the up.
func TestRunComposeRunsTheRunnersSteps(t *testing.T) {
	st, _ := labelledStack(t)
	for action, want := range map[ComposeAction][]string{
		ComposeBuild:    {" build --pull web "},
		ComposeRecreate: {" up -d --force-recreate --remove-orphans web "},
		ComposeUpdate:   {" pull web ", " up -d --remove-orphans web "},
		ComposeDown:     {" down --remove-orphans "},
	} {
		capture := fakeComposeBy(t, "", "")
		res, err := New("").RunCompose(context.Background(), StackProject(st), action, "web")
		if err != nil || res.ExitCode != 0 {
			t.Fatalf("%s: RunCompose = %+v, %v", action, res, err)
		}
		runs := capturedRuns(t, capture)
		if len(runs) != len(want) {
			t.Fatalf("%s: runs = %q", action, runs)
		}
		for i, part := range want {
			if !strings.Contains(runs[i], part+"env=") {
				t.Errorf("%s step %d = %s, want %q", action, i, runs[i], part)
			}
		}
	}
}

// A failed pull stops an update before anything is recreated.
func TestRunComposeStopsAnUpdateAtAFailedPull(t *testing.T) {
	st, _ := labelledStack(t)
	bin := t.TempDir()
	capture := filepath.Join(t.TempDir(), "capture")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"" + capture + "\"\ncase \" $* \" in *\" pull \"*) exit 1 ;; esac\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	res, err := New("").RunCompose(context.Background(), StackProject(st), ComposeUpdate, "")
	if err != nil || res.ExitCode == 0 {
		t.Fatalf("RunCompose = %+v, %v", res, err)
	}
	if runs := capturedRuns(t, capture); len(runs) != 1 || !strings.HasSuffix(runs[0], " pull") {
		t.Fatalf("runs after a failed pull = %q", runs)
	}
}

// A container made after a port conflict was made with the dashboard's port
// override, so its hash counts the override's ports: the hashes are read
// with it while it is current, and without it once the stack's own ports
// moved on (a run drops it then).
func TestServiceHashesReadTheCurrentPortOverride(t *testing.T) {
	st, dir := labelledStack(t)
	portsJSON := `{"services":{"web":{"ports":[{"target":80,"published":"8080","protocol":"tcp"}]}}}`
	fingerprint, err := composePortFingerprint([]byte(portsJSON))
	if err != nil {
		t.Fatal(err)
	}
	override := filepath.Join(dir, ".just-dashboard-ports.yml")
	write := func(line string) {
		t.Helper()
		content := composePortsHeader + line + "\nservices:\n  web:\n    ports: !override\n      - target: 80\n        published: \"18080\"\n"
		if err := os.WriteFile(override, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	hashRun := func() string {
		t.Helper()
		capture := fakeComposeBy(t, "web 0123456789abcdef0123456789abcdef\n", portsJSON)
		if _, err := New("").ServiceHashes(context.Background(), StackProject(st)); err != nil {
			t.Fatal(err)
		}
		runs := capturedRuns(t, capture)
		return runs[len(runs)-1]
	}

	if run := hashRun(); strings.Contains(run, ".just-dashboard-ports.yml") {
		t.Fatalf("hashed with an override that is not there: %s", run)
	}
	write(fingerprint)
	if run := hashRun(); !strings.Contains(run, " --env-file "+filepath.Join(dir, "prod.env")+" -f "+override+" config --hash * ") {
		t.Fatalf("not hashed with the current override: %s", run)
	}
	write("# source-ports: stale")
	if run := hashRun(); strings.Contains(run, ".just-dashboard-ports.yml") {
		t.Fatalf("hashed with an override the next run drops: %s", run)
	}
	// An operator's file of that name is not the dashboard's override.
	if err := os.WriteFile(override, []byte("services: {}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if run := hashRun(); strings.Contains(run, ".just-dashboard-ports.yml") {
		t.Fatalf("hashed with an operator's file: %s", run)
	}
}

// A draft checked in its folder alone, for a stack with no file of its own
// to stand in for, is checked without the dashboard's own COMPOSE_*
// variables too, as every run leaves them out.
func TestAFolderDraftIsValidatedWithoutTheDashboardsComposeVariables(t *testing.T) {
	dir := t.TempDir()
	capture := fakeComposeBy(t, "web\n", "")
	t.Setenv("COMPOSE_FILE", "/elsewhere/compose.yaml")
	t.Setenv("COMPOSE_PROJECT_NAME", "elsewhere")
	t.Setenv("COMPOSE_ENV_FILES", "/elsewhere/.env")
	if _, err := New("").ValidateCompose(context.Background(), dir, "services: {}\n"); err != nil {
		t.Fatal(err)
	}
	runs := capturedRuns(t, capture)
	if len(runs) != 3 {
		t.Fatalf("runs = %q", runs)
	}
	for _, run := range runs {
		if !strings.Contains(run, " env=unset|unset|unset ") {
			t.Fatalf("validated with the dashboard's compose variables: %s", run)
		}
	}
}

// An update's up is checked again after its pull, as the streaming runner
// checks it: a file that went while the pull ran stops the up rather than
// running compose without it.
func TestRunComposeChecksTheStackAgainBeforeALaterStep(t *testing.T) {
	st, dir := labelledStack(t)
	bin := t.TempDir()
	capture := filepath.Join(t.TempDir(), "capture")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"" + capture + "\"\ncase \" $* \" in *\" pull \"*) rm -f \"" +
		filepath.Join(dir, "compose.prod.yaml") + "\" ;; esac\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	res, err := New("").RunCompose(context.Background(), StackProject(st), ComposeUpdate, "")
	if err != nil || res.ExitCode == 0 || !strings.Contains(res.Output, "is not on disk") {
		t.Fatalf("RunCompose = %+v, %v", res, err)
	}
	if runs := capturedRuns(t, capture); len(runs) != 1 || !strings.HasSuffix(runs[0], " pull") {
		t.Fatalf("runs after the file went = %q", runs)
	}
}
