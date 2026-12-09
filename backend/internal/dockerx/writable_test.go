package dockerx

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/docker/docker/client"
)

func TestMigrationCommandsCopyFromTheWritableLayer(t *testing.T) {
	commands := migrationCommands("automations-n8n-1", "automations_n8n_cache", "/home/node/.cache/n8n", true, "n8n", "")
	script := strings.Join(commands, "\n")
	// --volumes-from shares only volumes, never the writable layer the path lives in.
	if strings.Contains(script, "--volumes-from") {
		t.Fatalf("copy reaches the container through its volumes, which do not hold the path:\n%s", script)
	}
	// The copy is kept as an archive too: recreating the container removes the original.
	want := "docker cp automations-n8n-1:/home/node/.cache/n8n/. - | tee automations_n8n_cache.tar | docker run --rm -i -v automations_n8n_cache:/dest alpine tar -xf - -C /dest"
	if commands[3] != want {
		t.Fatalf("copy command = %q, want %q", commands[3], want)
	}
	if commands[len(commands)-1] != "docker compose up -d n8n" {
		t.Fatalf("compose service does not start again: %q", commands[len(commands)-1])
	}
	// Compose reads the file in the folder it runs from, so the line goes there.
	inStack := migrationCommands("automations-n8n-1", "automations_n8n_cache", "/home/node/.cache/n8n", true, "n8n", "/srv/stacks/my automations")
	if got := inStack[len(inStack)-1]; got != "cd '/srv/stacks/my automations' && docker compose up -d n8n" {
		t.Fatalf("compose line from the stack's folder = %q", got)
	}
}

func TestMigrationCommandsQuoteAPathWithSpaces(t *testing.T) {
	commands := migrationCommands("web", "web_data", "/srv/my data", false, "", "")
	if !strings.HasPrefix(commands[3], `docker cp 'web:/srv/my data/.' - |`) {
		t.Fatalf("path with a space is not quoted as one argument: %q", commands[3])
	}
	if commands[len(commands)-1] != "# recreate the container with -v 'web_data:/srv/my data'" {
		t.Fatalf("standalone container ends with %q", commands[len(commands)-1])
	}
}

// -v reads what follows a second colon as its options ("invalid mode", or a
// mount somewhere else), so a path with one is mounted with --mount, whose
// value is a CSV row.
func TestMigrationCommandsMountAPathWithAColon(t *testing.T) {
	for target, want := range map[string]string{
		"/srv/a:b":          "# recreate the container with --mount type=volume,source=web_data,target=/srv/a:b",
		"/srv/a:b, c":       `# recreate the container with --mount 'type=volume,source=web_data,"target=/srv/a:b, c"'`,
		`/srv/say "a:b"`:    `# recreate the container with --mount 'type=volume,source=web_data,"target=/srv/say ""a:b"""'`,
		"/srv/it's a:place": `# recreate the container with --mount 'type=volume,source=web_data,target=/srv/it'\''s a:place'`,
	} {
		commands := migrationCommands("web", "web_data", target, false, "", "")
		if got := commands[len(commands)-1]; got != want {
			t.Fatalf("%q: standalone line = %q, want %q", target, got, want)
		}
	}
}

// The compose change is in the long syntax, so a colon in the path is part of
// the path (the short "VOL:PATH" made "/srv/a: b" a mount at /srv/a), and the
// volume is external, so compose mounts the one the commands filled rather
// than an empty one named after the project.
func TestMigrationComposePatchMountsTheFilledVolume(t *testing.T) {
	got := migrationComposePatch("web", "web-data", "/srv/odd: name #1")
	want := "services:\n  web:\n    volumes:\n      - type: volume\n        source: web-data\n" +
		"        target: \"/srv/odd: name #1\"\n\nvolumes:\n  web-data:\n    external: true\n"
	if got != want {
		t.Fatalf("compose patch =\n%s\nwant\n%s", got, want)
	}
}

// statHeader is how the Engine answers a HEAD on a container's archive: the
// path's stat, base64 JSON in a header.
func statHeader(mode os.FileMode, link string) string {
	return base64.StdEncoding.EncodeToString([]byte(fmt.Sprintf(
		`{"name":"x","size":4096,"mode":%d,"mtime":"2026-12-09T00:00:00Z","linkTarget":%q}`, uint32(mode), link)))
}

// The plan is text pasted into a shell and a compose file, and the names in
// it come from inside the container, so a path that cannot be quoted safely is
// refused, and one that is not a folder is refused before a script that
// would stop the service only to fail at its copy.
func TestPlanMigrationRefusesWhatItCannotMove(t *testing.T) {
	paths := map[string]func(w http.ResponseWriter){
		"/srv/my data": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(os.ModeDir|0o755, ""))
		},
		"/srv/afile": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(0o644, ""))
		},
		"/srv/dirlink": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(os.ModeSymlink|0o777, "/srv/my data"))
		},
		"/srv/dirlink/.": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(os.ModeDir|0o755, ""))
		},
		"/srv/filelink": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(os.ModeSymlink|0o777, "/srv/afile"))
		},
		"/srv/filelink/.": func(w http.ResponseWriter) { w.WriteHeader(http.StatusInternalServerError) },
		"/srv/odd: name #1": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(os.ModeDir|0o755, ""))
		},
		"/srv/spaced ": func(w http.ResponseWriter) {
			w.Header().Set("X-Docker-Container-Path-Stat", statHeader(os.ModeDir|0o755, ""))
		},
	}
	// Volumes already there: a plan never reuses one.
	volumes := map[string]bool{"web": true, "web-2": true}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/web/json"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"Id":"web","Name":"/web","Image":"sha256:img","State":{"Status":"exited"},
				"Config":{"Image":"web:1","Labels":{"com.docker.compose.project":"shop","com.docker.compose.service":"web",
				"com.docker.compose.project.working_dir":"/srv/stacks/shop"}},"HostConfig":{},"Mounts":[]}`)
		case strings.Contains(r.URL.Path, "/volumes/"):
			name := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
			if !volumes[name] {
				w.WriteHeader(http.StatusNotFound)
				fmt.Fprint(w, `{"message":"no such volume"}`)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"Name":%q,"Driver":"local"}`, name)
		case strings.HasSuffix(r.URL.Path, "/containers/web/archive") && r.Method == http.MethodHead:
			if answer, ok := paths[r.URL.Query().Get("path")]; ok {
				answer(w)
				return
			}
			w.WriteHeader(http.StatusNotFound)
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
	ctx := context.Background()

	for path, want := range map[string]string{
		"/srv/data\nrm -rf /": "control character",
		"/srv/da\x1bta":       "control character",
		"/srv/\u202eatad":     "invisible formatting character",
		"/srv/da\u2028ta":     "control character",
		"/srv/nothere":        "nothing at /srv/nothere",
		"/srv/afile":          "is a file",
		"/srv/filelink":       "link to a file",
	} {
		if _, err := c.PlanMigration(ctx, "web", path); err == nil || !strings.Contains(err.Error(), want) {
			t.Fatalf("PlanMigration(%q) = %v, want a refusal saying %q", path, err, want)
		}
	}

	for _, path := range []string{"/srv/my data", "/srv/dirlink"} {
		if _, err := c.PlanMigration(ctx, "web", path); err != nil {
			t.Fatalf("PlanMigration(%q) refused a folder: %v", path, err)
		}
	}

	plan, err := c.PlanMigration(ctx, "web", "/srv/odd: name #1")
	if err != nil {
		t.Fatal(err)
	}
	// "web" and "web-2" are taken: creating either again would pour the
	// folder into what it holds.
	if plan.Volume != "web-3" {
		t.Fatalf("volume = %q, want the first free name web-3", plan.Volume)
	}
	// The target is one quoted scalar, not a mapping and a comment.
	if !strings.Contains(plan.ComposePatch, `target: "/srv/odd: name #1"`) ||
		!strings.Contains(plan.ComposePatch, "web-3:\n    external: true") {
		t.Fatalf("compose fragment does not mount the path on the filled volume:\n%s", plan.ComposePatch)
	}
	if last := plan.Commands[len(plan.Commands)-1]; last != "cd /srv/stacks/shop && docker compose up -d web" {
		t.Fatalf("compose line = %q", last)
	}

	// The path is the one asked for, cleaned: a space docker diff listed at
	// its end is part of it, and a ".." is resolved before any check.
	for asked, want := range map[string]string{"/srv/spaced ": "/srv/spaced ", "/srv/x/../my data/": "/srv/my data"} {
		plan, err := c.PlanMigration(ctx, "web", asked)
		if err != nil || plan.Path != want {
			t.Fatalf("PlanMigration(%q) = %v, %v, want the path %q", asked, plan, err, want)
		}
	}
}
