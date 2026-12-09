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
	commands := migrationCommands("automations-n8n-1", "automations_n8n_cache", "/home/node/.cache/n8n",
		&migrationStack{project: "automations", service: "n8n"})
	script := strings.Join(commands, "\n")
	// --volumes-from shares only volumes, never the writable layer the path lives in.
	if strings.Contains(script, "--volumes-from") {
		t.Fatalf("copy reaches the container through its volumes, which do not hold the path:\n%s", script)
	}
	// The archive is written whole, never over a file already there, and the
	// volume is filled from it: recreating the container removes the original.
	want := "(set -C && docker cp automations-n8n-1:/home/node/.cache/n8n/. - > automations_n8n_cache.tar) && " +
		"docker run --rm -i -v automations_n8n_cache:/dest alpine tar -xf - -C /dest < automations_n8n_cache.tar"
	if commands[3] != want {
		t.Fatalf("copy command = %q, want %q", commands[3], want)
	}
	if commands[len(commands)-1] != "docker compose -p automations up -d n8n" {
		t.Fatalf("compose service does not start again: %q", commands[len(commands)-1])
	}
	// Compose finds the project by the name and files it recorded, from the
	// folder it ran in.
	inStack := migrationCommands("automations-n8n-1", "automations_n8n_cache", "/home/node/.cache/n8n", &migrationStack{
		project: "automations", service: "n8n", workdir: "/srv/stacks/my automations",
		files: []string{"/srv/stacks/my automations/compose.yml", "/srv/stacks/my automations/compose.prod.yml"},
	})
	if got := inStack[len(inStack)-1]; got != "cd '/srv/stacks/my automations' && docker compose -p automations "+
		"-f '/srv/stacks/my automations/compose.yml' -f '/srv/stacks/my automations/compose.prod.yml' up -d n8n" {
		t.Fatalf("compose line from the stack's folder = %q", got)
	}
	// Started with --env-file, the project is started again with it: from
	// the folder alone compose read its .env and the service came back with
	// other values (live, Compose 5.6).
	withEnv := migrationCommands("automations-n8n-1", "automations_n8n_cache", "/home/node/.cache/n8n", &migrationStack{
		project: "automations", service: "n8n", workdir: "/srv/stacks/n8n", files: []string{"/srv/stacks/n8n/compose.yml"},
		envFiles: []string{"/srv/stacks/n8n/prod.env", "/srv/stacks/n8n/my secrets.env"},
	})
	if got := withEnv[len(withEnv)-1]; got != "cd /srv/stacks/n8n && docker compose -p automations -f /srv/stacks/n8n/compose.yml "+
		"--env-file /srv/stacks/n8n/prod.env --env-file '/srv/stacks/n8n/my secrets.env' up -d n8n" {
		t.Fatalf("compose line with its environment files = %q", got)
	}
	if !(&migrationStack{project: "automations", service: "n8n", envFiles: []string{"/srv/\u202eprod.env"}}).unsafe() {
		t.Fatal("an environment file with a right-to-left override would be pasted as something other than it shows")
	}
}

func TestMigrationCommandsQuoteAPathWithSpaces(t *testing.T) {
	commands := migrationCommands("web", "web_data", "/srv/my data", nil)
	if !strings.HasPrefix(commands[3], `(set -C && docker cp 'web:/srv/my data/.' - > web_data.tar) && `) {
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
		commands := migrationCommands("web", "web_data", target, nil)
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
				"com.docker.compose.project.working_dir":"/srv/stacks/shop",
				"com.docker.compose.project.config_files":"/srv/stacks/shop/compose.yml,/srv/stacks/shop/compose.prod.yml",
				"com.docker.compose.project.environment_file":"/srv/stacks/shop/prod.env"}},
				"HostConfig":{"Tmpfs":{"/srv/cache":"size=64m"}},
				"Mounts":[{"Type":"volume","Name":"shop_db","Destination":"/var/lib/db"}]}`)
		case strings.HasSuffix(r.URL.Path, "/containers/odd/json"):
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"Id":"odd","Name":"/odd","Image":"sha256:img","State":{"Status":"exited"},
				"Config":{"Image":"odd:1","Labels":{"com.docker.compose.project":"shop","com.docker.compose.service":"odd",
				"com.docker.compose.project.working_dir":"/srv/stacks/\u202eshop"}},"HostConfig":{},"Mounts":[]}`)
		case strings.Contains(r.URL.Path, "/volumes/"):
			name := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
			if !volumes[name] {
				w.WriteHeader(http.StatusNotFound)
				fmt.Fprint(w, `{"message":"no such volume"}`)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"Name":%q,"Driver":"local"}`, name)
		case strings.Contains(r.URL.Path, "/archive") && r.Method == http.MethodHead:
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
		// A --tmpfs folder is in HostConfig.Tmpfs, not in Mounts.
		"/srv/cache/x": "already backed by the mount at /srv/cache",
		"/var/lib/db":  "already backed by the mount at /var/lib/db",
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
	if last := plan.Commands[len(plan.Commands)-1]; last != "cd /srv/stacks/shop && docker compose -p shop "+
		"-f /srv/stacks/shop/compose.yml -f /srv/stacks/shop/compose.prod.yml --env-file /srv/stacks/shop/prod.env up -d web" {
		t.Fatalf("compose line = %q", last)
	}
	// A compose label that would paste as something other than it shows.
	if _, err := c.PlanMigration(ctx, "odd", "/srv/my data"); err == nil || !strings.Contains(err.Error(), "invisible formatting character") {
		t.Fatalf("a plan from a working folder with a right-to-left override: %v", err)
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
