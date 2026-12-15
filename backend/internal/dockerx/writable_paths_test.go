package dockerx

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/docker/docker/client"
)

func TestWrittenPathsMeasureOnlyWhatTheContainerWrote(t *testing.T) {
	changes := []FileChange{
		{Path: "/home", Kind: "modified"},
		{Path: "/home/node/.cache", Kind: "added"},
		{Path: "/etc/app.conf", Kind: "modified"},
		{Path: "/usr/bin/gone", Kind: "deleted"},
		{Path: "/srv/odd\tname", Kind: "added"},
		{Path: "/media", Kind: "added"},
		{Path: "/var/lib/db", Kind: "added"},
		{Path: "/var/lib/db/base", Kind: "added"},
		{Path: "/app/a b ", Kind: "added"},
	}
	mounts := []MountPoint{{Destination: "/media"}, {Destination: "/var/lib/db/"}}
	asked := []string{
		"/home/node/.cache/",   // cleaned to the written path
		"/home/node/.cache",    // the same path twice is measured once
		"/etc/app.conf",        // a written file
		"/etc/shadow",          // never written: not walked, whatever was asked
		"/usr/bin/gone",        // deleted: nothing there to measure
		"relative/path",        // not absolute: could be read as an option
		"-x",                   // an option, not a path
		"/",                    // the whole filesystem is not a written path
		"/srv/odd\tname",       // could not be read back from du's output
		" /home/node/.cache  ", // spaces around are not part of the path
		"/media",               // a mount point: a host folder's contents are not walked
		"/var/lib/db/base",     // under a volume, which keeps it
		"/app/a b ",            // a written path that ends in a space is that path
	}
	got := writtenPaths(asked, changes, mounts)
	want := []string{"/home/node/.cache", "/etc/app.conf", "/app/a b "}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("writtenPaths = %q, want %q", got, want)
	}
}

// A path inside another one asked for is measured as part of it, whichever
// comes first: du walks what it has seen once, so the inner one would read as
// nothing, or the outer one as less, and the two added up would be wrong.
func TestWrittenPathsDoNotOverlap(t *testing.T) {
	changes := []FileChange{
		{Path: "/srv", Kind: "added"},
		{Path: "/srv/data", Kind: "added"},
		{Path: "/srv/data/x", Kind: "added"},
		{Path: "/srvother", Kind: "added"},
		{Path: "/opt/app", Kind: "added"},
	}
	got := writtenPaths([]string{"/srv/data/x", "/srvother", "/srv/data", "/opt/app", "/srv"}, changes, nil)
	want := []string{"/srvother", "/opt/app", "/srv"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("writtenPaths = %q, want %q", got, want)
	}
}

func TestWrittenPathsAreBounded(t *testing.T) {
	changes := []FileChange{}
	asked := []string{}
	for i := 0; i < maxMeasuredPaths+50; i++ {
		p := fmt.Sprintf("/data/%d", i)
		changes = append(changes, FileChange{Path: p, Kind: "added"})
		asked = append(asked, p)
	}
	if got := writtenPaths(asked, changes, nil); len(got) != maxMeasuredPaths {
		t.Fatalf("measured %d paths, want at most %d", len(got), maxMeasuredPaths)
	}
	// Long paths are bounded by their bytes, so du's answer fits what is read.
	changes, asked = nil, nil
	for i := 0; i < 50; i++ {
		p := fmt.Sprintf("/data/%d/%s", i, strings.Repeat("x", 2000))
		changes = append(changes, FileChange{Path: p, Kind: "added"})
		asked = append(asked, p)
	}
	got := writtenPaths(asked, changes, nil)
	if total := len(strings.Join(got, "")); len(got) == 0 || total > maxMeasuredPathBytes {
		t.Fatalf("measured %d paths of %d bytes, want at most %d bytes", len(got), total, maxMeasuredPathBytes)
	}
	if lines := len(got) * (2010 + 22); lines > measuredOutputLimit {
		t.Fatalf("du's answer for %d paths could pass the %d bytes read", len(got), measuredOutputLimit)
	}
}

// du's sizes are read for the paths asked and nothing else: a path is taken
// exactly (one named "cannot-delete" is not a complaint, and spaces are part
// of it), a line for a path nobody asked for or with no size is left out, and
// so is an unfinished last line, whose path may be cut short to another's.
func TestDuSizesAreReadForThePathsAskedOnly(t *testing.T) {
	asked := []string{"/data/cannot-delete", "/app/a b ", "/srv/x", "/srv/xy", "/tmp/cut"}
	out := "12\t/data/cannot-delete\n" +
		"3\t/app/a b \n" +
		"7 /srv/x\n" +
		"du: can't open '/gone': No such file or directory\n" +
		"9\t/etc/shadow\n" +
		"-4\t/tmp/cut\n" +
		"40\t/srv/x"
	got := duSizesOf(out, asked)
	want := map[string]int64{"/data/cannot-delete": 12 << 10, "/app/a b ": 3 << 10, "/srv/x": 7 << 10}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("sizes = %v, want %v", got, want)
	}
	if got := duSizesOf("12\t/srv/x", asked); len(got) != 0 {
		t.Fatalf("an unfinished line was read: %v", got)
	}
}

// docker diff lists every mount point as added, a --tmpfs one's too, and the
// folders made to hold one as added or changed (read from Engine 29.9 for
// -v VOL:/var/lib/appvol, -v HOST:/opt/conf/bound and --tmpfs /srv/cache/tmp).
// None of that is data the container wrote: what is left is what it did.
func TestUnmountedChangesLeaveOutWhatAMountKeeps(t *testing.T) {
	changes := []FileChange{
		{Path: "/srv", Kind: "modified"},
		{Path: "/srv/data", Kind: "added"},
		{Path: "/srv/data/c", Kind: "added"},
		{Path: "/srv/cache", Kind: "added"},
		{Path: "/srv/cache/tmp", Kind: "added"},
		{Path: "/var", Kind: "modified"},
		{Path: "/var/lib", Kind: "modified"},
		{Path: "/var/lib/appvol", Kind: "added"},
		{Path: "/opt", Kind: "modified"},
		{Path: "/opt/conf", Kind: "added"},
		{Path: "/opt/conf/bound", Kind: "added"},
		{Path: "/opt/conf/app.ini", Kind: "added"},
		{Path: "/etc", Kind: "modified"},
		{Path: "/etc/gone", Kind: "deleted"},
	}
	mounts := []MountPoint{{Destination: "/var/lib/appvol"}, {Destination: "/opt/conf/bound/"}, {Type: "tmpfs", Destination: "/srv/cache/tmp"}}
	var got []string
	for _, change := range unmountedChanges(changes, mounts) {
		got = append(got, change.Kind[:1]+" "+change.Path)
	}
	want := []string{"m /srv", "a /srv/data", "a /srv/data/c", "m /opt", "a /opt/conf", "a /opt/conf/app.ini", "m /etc", "d /etc/gone"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("unmountedChanges =\n%q\nwant\n%q", got, want)
	}
	if got := unmountedChanges(changes, nil); len(got) != len(changes) {
		t.Fatalf("with no mount, %d of %d changes were kept", len(got), len(changes))
	}
}

// A folder mounted with --tmpfs is in HostConfig.Tmpfs and not in Mounts,
// which stays Docker's list; the mounts that keep a path out of the writable
// layer are both.
func TestKeepingMountsCountTmpfsFolders(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/app/json"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"Id":"app","Name":"/app","State":{"Status":"running","Running":true},"Config":{"Image":"app:1"},
				"HostConfig":{"Tmpfs":{"/srv/cache/tmp":"","/run/scratch":"size=1m"}},
				"Mounts":[{"Type":"tmpfs","Destination":"/scratchy"},{"Type":"volume","Name":"v","Destination":"/var/lib/appvol"}]}`)
		case strings.HasSuffix(r.URL.Path, "/containers/app/changes"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `[{"Path":"/srv","Kind":0},{"Path":"/srv/cache","Kind":1},{"Path":"/srv/cache/tmp","Kind":1},
				{"Path":"/scratchy","Kind":1},{"Path":"/var","Kind":0},{"Path":"/var/lib","Kind":0},{"Path":"/var/lib/appvol","Kind":1},
				{"Path":"/srv/data","Kind":1}]`)
		default:
			w.WriteHeader(http.StatusNotFound)
			fmt.Fprint(w, `{"message":"not found"}`)
		}
	}))
	defer server.Close()
	api, err := client.NewClientWithOpts(client.WithHost(server.URL), client.WithVersion("1.47"))
	if err != nil {
		t.Fatal(err)
	}
	defer api.Close()
	c := &Client{cli: api}
	detail, err := c.Inspect(t.Context(), "app")
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Mounts) != 2 {
		t.Fatalf("Mounts = %+v, want Docker's two", detail.Mounts)
	}
	var kept []string
	for _, m := range detail.keepingMounts() {
		kept = append(kept, m.Destination)
	}
	if want := []string{"/scratchy", "/var/lib/appvol", "/run/scratch", "/srv/cache/tmp"}; !reflect.DeepEqual(kept, want) {
		t.Fatalf("keepingMounts = %q, want %q", kept, want)
	}
	changes, err := c.WrittenChanges(t.Context(), "app")
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, change := range changes {
		paths = append(paths, change.Path)
	}
	if want := []string{"/srv", "/srv/data"}; !reflect.DeepEqual(paths, want) {
		t.Fatalf("WrittenChanges = %q, want %q", paths, want)
	}
}
