package updates

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// A host root whose var/run is an absolute symlink to /run, as on Debian and
// Ubuntu: followed inside the container it lands in the container's own /run,
// so the flag is only found through <root>/run (#686).
func TestRebootStateFindsTheFlagBehindAnAbsoluteVarRunLink(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "var"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/run", filepath.Join(root, "var", "run")); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "run"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "run", "reboot-required"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	pkgs := "linux-image-6.8.0-151-generic\nlibc6\nlinux-image-6.8.0-151-generic\n"
	if err := os.WriteFile(filepath.Join(root, "run", "reboot-required.pkgs"), []byte(pkgs), 0o644); err != nil {
		t.Fatal(err)
	}
	old := rebootRoots
	rebootRoots = []string{root}
	t.Cleanup(func() { rebootRoots = old })

	need, got := (&Service{}).rebootState(context.Background())
	if !need {
		t.Fatal("reboot flag under <root>/run was not seen")
	}
	if want := []string{"linux-image-6.8.0-151-generic", "libc6"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("packages = %v, want %v", got, want)
	}
}

// A host where /var/run is still a directory of its own keeps working.
func TestRebootStateReadsAVarRunDirectory(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "var", "run"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "var", "run", "reboot-required"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	old := rebootRoots
	rebootRoots = []string{root}
	t.Cleanup(func() { rebootRoots = old })

	if need, _ := (&Service{}).rebootState(context.Background()); !need {
		t.Fatal("reboot flag under <root>/var/run was not seen")
	}
}
