package selfupdate

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// checkout builds a directory that looks like an install: a git checkout with
// a compose file in it.
func checkout(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, ".git"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "docker-compose.yml"), []byte("name: just-dashboard\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func lister(containers ...Sibling) Lister {
	return func(context.Context) ([]Sibling, error) { return containers, nil }
}

// The data directory is the signal that identifies this dashboard's own
// container, because it is the directory holding the database this process has
// open. Everything else on a busy host can look similar; that cannot.
func TestLocateFindsItselfByItsDataDirectory(t *testing.T) {
	dir := checkout(t)
	list := lister(
		Sibling{Name: "someone-elses-app", Service: "backend", WorkDir: "/opt/other",
			Mounts: []Mount{{Source: "/opt/other/data", Destination: "/data"}}},
		Sibling{Name: "just-dashboard-backend-1", Service: "backend",
			Image: "just-dashboard-backend:latest", WorkDir: dir,
			Mounts: []Mount{{Source: "/var/lib/jd", Destination: "/var/lib/jd"}}},
	)
	loc, err := Locate(context.Background(), "", "/var/lib/jd", list)
	if err != nil {
		t.Fatal(err)
	}
	if loc.Dir != dir {
		t.Fatalf("located %s, want %s", loc.Dir, dir)
	}
	if loc.Image != "just-dashboard-backend:latest" {
		t.Fatalf("image %q — the updater would run the wrong thing", loc.Image)
	}
	if loc.Compose != "docker-compose.yml" {
		t.Fatalf("compose file %q", loc.Compose)
	}
}

func TestLocateIgnoresLifecycleHelpers(t *testing.T) {
	backend := Sibling{Name: "jd-backend", Service: "backend", WorkDir: checkout(t),
		Image: "just-dashboard-backend:latest", Mounts: []Mount{{Destination: "/data"}}}
	for _, role := range []string{"reconfigure", "updater", "uninstall"} {
		t.Run(role, func(t *testing.T) {
			helper := backend
			helper.Name, helper.Role = "just-dashboard-"+role, role
			loc, err := Locate(t.Context(), "", "/data", lister(helper, backend))
			if err != nil || loc.Container != backend.Name {
				t.Fatalf("with helper: location %+v, error %v", loc, err)
			}
			if self := SelfContainer("/data", []Sibling{helper}); self != nil {
				t.Fatalf("selected helper alone: %+v", self)
			}
		})
	}
}

// Without a data-directory match there is still the weaker rule, which is what
// answers on an install whose data directory was mounted from somewhere this
// listing does not show.
func TestLocateFallsBackToTheComposeService(t *testing.T) {
	dir := checkout(t)
	list := lister(
		Sibling{Name: "redis", Service: "redis", Image: "redis:7"},
		Sibling{Name: "jd-backend", Service: "backend", Image: "just-dashboard-backend:latest", WorkDir: dir},
	)
	loc, err := Locate(context.Background(), "", "", list)
	if err != nil {
		t.Fatal(err)
	}
	if loc.Dir != dir {
		t.Fatalf("located %s, want %s", loc.Dir, dir)
	}
}

// Two candidates and no way to tell them apart is a case where guessing is
// worse than asking: picking the wrong one would rebuild somebody else's
// stack. The error has to name the way out.
func TestLocateRefusesToGuessBetweenTwoInstalls(t *testing.T) {
	a, b := checkout(t), checkout(t)
	list := lister(
		Sibling{Name: "one", Service: "backend", Image: "just-dashboard-backend:latest", WorkDir: a},
		Sibling{Name: "two", Service: "backend", Image: "just-dashboard-backend:latest", WorkDir: b},
	)
	_, err := Locate(context.Background(), "", "", list)
	if err == nil {
		t.Fatal("picked one of two indistinguishable installs")
	}
	if !strings.Contains(err.Error(), "JD_UPDATE_DIR") {
		t.Fatalf("error %q does not say how to resolve it", err)
	}
}

func TestLocateDoesNotChooseTheFirstBackendWithTheSameMountDestination(t *testing.T) {
	dir := "/var/lib/just-dashboard"
	first := Sibling{Service: "backend", Project: "one", WorkDir: checkout(t), Mounts: []Mount{{Source: "/one", Destination: dir}}}
	second := Sibling{Service: "backend", Project: "two", WorkDir: checkout(t), Mounts: []Mount{{Source: "/two", Destination: dir}}}
	if self := SelfContainer(dir, []Sibling{first, second}); self != nil {
		t.Fatalf("picked ambiguous backend %+v", self)
	}
	s := New(Options{DataDir: dir, List: lister(second, first)})
	if loc, err := s.Location(t.Context()); loc != nil || err == nil {
		t.Fatalf("accepted ambiguous checkout %+v, error %v", loc, err)
	}
	if !s.ProtectsProject(t.Context(), "one") || !s.ProtectsProject(t.Context(), "two") || s.ProtectsProject(t.Context(), "other") {
		t.Fatal("did not protect exactly the two candidate projects")
	}
	first.ConfigFiles = []string{"docker-compose.yml", "one.yml"}
	second.ConfigFiles = []string{"docker-compose.yml", "two.yml"}
	explicit := New(Options{DataDir: dir, UpdateDir: first.WorkDir, List: lister(first, second)})
	if loc, err := explicit.Location(t.Context()); loc != nil || err == nil {
		t.Fatalf("explicit directory bypassed ambiguous Compose files: %+v, %v", loc, err)
	}
	if loc, err := explicit.discovery(t.Context()).checkout(); loc != nil || err == nil {
		t.Fatalf("accepted ambiguous ownership repair: %+v, %v", loc, err)
	}
	first.ID, second.ID = strings.Repeat("a", 64), strings.Repeat("b", 64)
	got := matchBackendID([]*Sibling{&first, &second}, second.ID[:12])
	if len(got) != 1 || got[0] != &second {
		t.Fatal("ignored Docker's default container hostname")
	}
}

func TestLocateRefusesToDropComposeOverrides(t *testing.T) {
	dir := checkout(t)
	list := lister(Sibling{Name: "jd", Service: "backend", Image: "just-dashboard-backend:latest",
		WorkDir: dir, ConfigFiles: []string{filepath.Join(dir, "docker-compose.yml"), filepath.Join(dir, "custom.yml")}})
	for _, explicit := range []string{"", dir} {
		loc, err := Locate(t.Context(), explicit, "", list)
		if err == nil || loc != nil || !strings.Contains(err.Error(), "multiple Compose files") {
			t.Fatalf("explicit=%q got %+v, %v", explicit, loc, err)
		}
	}
}

func TestProjectAndCheckoutSurviveComposeOverrides(t *testing.T) {
	dir := checkout(t)
	list := lister(Sibling{Service: "backend", Image: "just-dashboard-backend:latest", Project: "panel",
		WorkDir: dir, ConfigFiles: []string{"docker-compose.yml", "override.yml"}})
	for _, explicit := range []string{"", dir} {
		s := New(Options{DataDir: t.TempDir(), UpdateDir: explicit, List: list})
		if !s.ProtectsProject(t.Context(), "panel") {
			t.Fatalf("explicit=%q lost project identity", explicit)
		}
		loc, err := s.discovery(t.Context()).checkout()
		if err != nil || loc.Visible != dir {
			t.Fatalf("explicit=%q checkout for ownership repair = %+v, %v", explicit, loc, err)
		}
		if loc, err := s.Location(t.Context()); err == nil || loc != nil || !strings.Contains(err.Error(), "multiple Compose files") {
			t.Fatalf("explicit=%q lifecycle location = %+v, %v", explicit, loc, err)
		}
	}
}

func TestProjectSurvivesAnInvalidCheckout(t *testing.T) {
	s := New(Options{DataDir: t.TempDir(), List: lister(Sibling{
		Service: "backend", Image: "just-dashboard-backend:latest", Project: "panel", WorkDir: t.TempDir(),
	})})
	if loc, err := s.Location(t.Context()); err == nil || loc != nil {
		t.Fatalf("accepted an invalid checkout: %+v, %v", loc, err)
	}
	if !s.ProtectsProject(t.Context(), "panel") {
		t.Fatal("lost project identity without a git checkout")
	}
}

// A page can leave while it waits for the background listing. The next
// caller may be checking whether a container can be shared on the tailnet.
func TestCancelledSharedDiscoveryDoesNotHideTheDashboard(t *testing.T) {
	first, cancel := context.WithCancel(t.Context())
	defer cancel()
	dir := checkout(t)
	panel := Sibling{Service: "backend", Project: "panel", Image: "just-dashboard-backend:latest", WorkDir: dir}
	reports := 0
	s := New(Options{DataDir: t.TempDir(), UpdateDir: dir, List: lister(panel),
		Kept: func(ctx context.Context) ([]Sibling, error) {
			reports++
			if reports == 1 {
				cancel()
				return nil, ctx.Err()
			}
			return []Sibling{panel}, nil
		}})
	if got := s.Report(first, Cached).Install; got.Supported || got.Reason == "" {
		t.Errorf("cancelled discovery accepted an explicit checkout: %+v", got)
	}
	if !s.ProtectsProject(t.Context(), "panel") || s.ProtectsProject(t.Context(), "other") {
		t.Error("the next listing must protect exactly the dashboard's project")
	}
	if loc, err := s.Location(t.Context()); err != nil || loc.Project != "panel" || reports != 1 {
		t.Fatalf("fresh discovery: %+v, %v, %d background listings", loc, err, reports)
	}
	for range 2 {
		if got := s.Report(t.Context(), Cached).Install; !got.Supported || reports != 2 {
			t.Fatalf("wanted one retry and reuse of the report: %+v, %d background listings", got, reports)
		}
	}
}

func TestReportDiscoveryCannotClearProjectOrComposeGuards(t *testing.T) {
	dir := checkout(t)
	panel := Sibling{Service: "backend", Project: "panel", Image: "just-dashboard-backend:latest",
		WorkDir: dir, ConfigFiles: []string{"docker-compose.yml", "override.yml"}}
	s := New(Options{DataDir: t.TempDir(), UpdateDir: dir, Kept: noContainers, List: lister(panel)})
	if got := s.Report(t.Context(), Cached).Install; !got.Supported {
		t.Fatalf("report without a match: %+v", got)
	}
	if !s.ProtectsProject(t.Context(), "panel") {
		t.Error("an older background listing allowed sharing the dashboard")
	}
	if loc, err := s.discovery(t.Context()).checkout(); err != nil || loc.Project != "panel" {
		t.Errorf("ownership repair missed the running project: %+v, %v", loc, err)
	}
	if loc, err := s.Location(t.Context()); err == nil || loc != nil || !strings.Contains(err.Error(), "multiple Compose files") {
		t.Fatalf("an older background listing bypassed Compose overrides: %+v, %v", loc, err)
	}
}

func TestProjectProtectionNeedsACompleteListing(t *testing.T) {
	if !New(Options{}).ProtectsProject(t.Context(), "panel") {
		t.Error("allowed sharing without a container lister")
	}
	dir := checkout(t)
	unavailable := true
	s := New(Options{DataDir: t.TempDir(), UpdateDir: dir, List: func(context.Context) ([]Sibling, error) {
		if unavailable {
			return nil, errors.New("Docker unavailable")
		}
		return nil, nil
	}})
	if s.ProtectsProject(t.Context(), "") {
		t.Fatal("checked a container outside Compose")
	}
	if !s.ProtectsProject(t.Context(), "panel") {
		t.Error("allowed sharing when the listing failed")
	}
	if loc, err := s.discovery(t.Context()).checkout(); err == nil || loc != nil {
		t.Errorf("failed listing allowed ownership repair: %+v, %v", loc, err)
	}
	if loc, err := s.Location(t.Context()); err == nil || loc != nil {
		t.Errorf("failed listing accepted an explicit checkout: %+v, %v", loc, err)
	}
	unavailable = false
	cancelled, cancel := context.WithCancel(t.Context())
	cancel()
	if !s.ProtectsProject(cancelled, "panel") {
		t.Error("accepted a listing despite cancellation")
	}
	// A successful listing without a match is a manual install. It can
	// use JD_UPDATE_DIR and has no Compose project to protect.
	if s.ProtectsProject(t.Context(), "panel") {
		t.Error("refused an unrelated project after an empty listing")
	}
	if loc, err := s.Location(t.Context()); err != nil || loc.Dir != dir {
		t.Fatalf("manual install: %+v, %v", loc, err)
	}
}

// The compose config_files label is compose's own record of which file made
// the stack, and is right even where nothing would have guessed the name.
func TestLocateUsesTheComposeFileTheStackWasMadeFrom(t *testing.T) {
	dir := checkout(t)
	if err := os.WriteFile(filepath.Join(dir, "stack.yml"), []byte("name: jd\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	list := lister(Sibling{
		Name: "jd", Service: "backend", Image: "just-dashboard-backend:latest",
		WorkDir: dir, ConfigFiles: []string{filepath.Join(dir, "stack.yml")},
	})
	for _, explicit := range []string{"", dir} {
		loc, err := Locate(context.Background(), explicit, "", list)
		if err != nil {
			t.Fatal(err)
		}
		if loc.Compose != "stack.yml" {
			t.Fatalf("compose file %q, want stack.yml", loc.Compose)
		}
	}
}

// A dashboard installed some other way is a perfectly good install. It simply
// has nothing to pull or rebuild, and the whole point of reporting that
// precisely is that the UI can say so instead of offering a button that fails.
func TestLocateRefusesSomethingThatIsNotAnInstall(t *testing.T) {
	t.Run("not a checkout", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, "docker-compose.yml"), []byte("x\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		_, err := Locate(context.Background(), dir, "", nil)
		if err == nil || !strings.Contains(err.Error(), "not a git checkout") {
			t.Fatalf("error %v does not name the missing repository", err)
		}
	})
	t.Run("no compose file", func(t *testing.T) {
		dir := t.TempDir()
		if err := os.MkdirAll(filepath.Join(dir, ".git"), 0o755); err != nil {
			t.Fatal(err)
		}
		_, err := Locate(context.Background(), dir, "", nil)
		if err == nil || !strings.Contains(err.Error(), "docker-compose.yml") {
			t.Fatalf("error %v does not name the missing compose file", err)
		}
	})
	t.Run("no containers at all", func(t *testing.T) {
		_, err := Locate(context.Background(), "", "", lister())
		if err == nil || !strings.Contains(err.Error(), "JD_UPDATE_DIR") {
			t.Fatalf("error %v does not say how to resolve it", err)
		}
	})
	t.Run("no docker", func(t *testing.T) {
		_, err := Locate(context.Background(), "", "", nil)
		if err == nil {
			t.Fatal("located an install with no way to look for one")
		}
	})
}

// An explicit directory is believed, and is the escape hatch for every install
// this cannot recognise.
func TestLocateBelievesAnExplicitDirectory(t *testing.T) {
	dir := checkout(t)
	loc, err := Locate(context.Background(), dir, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if loc.Dir != dir {
		t.Fatalf("located %s, want %s", loc.Dir, dir)
	}
	if loc.Image != fallbackImage {
		t.Fatalf("image %q, want the documented default when the listing cannot say", loc.Image)
	}
}

// The listing reports a bare image ID once the tag has moved off the running
// container's image, and that ID is the one thing on the machine that a
// containerd-store daemon will collect out from under a running container. So
// it is not a reference the updater may be given: the pinned name is.
//
// This is what "could not start the updater: No such image: sha256:…" was,
// reported to an operator whose dashboard was working perfectly at the time.
func TestLocateWillNotRunTheUpdaterFromAnImageID(t *testing.T) {
	dir := checkout(t)
	for _, id := range []string{
		"sha256:8980bbe27b5066bc1fe1c0d6b46a27119f206df484209451acea07c08d912086",
		"8980bbe27b50",
	} {
		list := lister(Sibling{
			Name: "just-dashboard-backend-1", Service: "backend", Image: id, WorkDir: dir,
			Mounts: []Mount{{Source: "/var/lib/jd", Destination: "/var/lib/jd"}},
		})
		loc, err := Locate(context.Background(), "", "/var/lib/jd", list)
		if err != nil {
			t.Fatal(err)
		}
		if loc.Image != fallbackImage {
			t.Fatalf("image %q for a listing reporting %q — the updater cannot run an ID that has been collected", loc.Image, id)
		}
	}
}

// And the other direction, which is the ordinary case: a name is a name, even
// one this project did not choose, and must be passed through untouched.
func TestLocateKeepsAnImageName(t *testing.T) {
	dir := checkout(t)
	for _, name := range []string{
		"just-dashboard-backend:latest",
		"ghcr.io/wayy01/just-dashboard-backend:0.6",
		"deadbeef.example.com/backend:latest",
	} {
		list := lister(Sibling{
			Name: "just-dashboard-backend-1", Service: "backend", Image: name, WorkDir: dir,
			Mounts: []Mount{{Source: "/var/lib/jd", Destination: "/var/lib/jd"}},
		})
		loc, err := Locate(context.Background(), "", "/var/lib/jd", list)
		if err != nil {
			t.Fatal(err)
		}
		if loc.Image != name {
			t.Fatalf("image %q, want %q — the operator's own name was replaced", loc.Image, name)
		}
	}
}
