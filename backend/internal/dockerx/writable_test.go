package dockerx

import (
	"strings"
	"testing"
)

func TestMigrationCommandsCopyFromTheWritableLayer(t *testing.T) {
	commands := migrationCommands("automations-n8n-1", "automations_n8n_cache", "/home/node/.cache/n8n", true, "n8n")
	script := strings.Join(commands, "\n")
	// --volumes-from shares only volumes, never the writable layer the path lives in.
	if strings.Contains(script, "--volumes-from") {
		t.Fatalf("copy reaches the container through its volumes, which do not hold the path:\n%s", script)
	}
	want := "docker cp automations-n8n-1:/home/node/.cache/n8n/. - | docker run --rm -i -v automations_n8n_cache:/dest alpine tar -xf - -C /dest"
	if commands[3] != want {
		t.Fatalf("copy command = %q, want %q", commands[3], want)
	}
	if commands[len(commands)-1] != "docker compose up -d n8n" {
		t.Fatalf("compose service does not start again: %q", commands[len(commands)-1])
	}
}

func TestMigrationCommandsQuoteAPathWithSpaces(t *testing.T) {
	commands := migrationCommands("web", "web_data", "/srv/my data", false, "")
	if !strings.HasPrefix(commands[3], `docker cp 'web:/srv/my data/.' - |`) {
		t.Fatalf("path with a space is not quoted as one argument: %q", commands[3])
	}
	if commands[len(commands)-1] != "# recreate the container with -v web_data:/srv/my data" {
		t.Fatalf("standalone container ends with %q", commands[len(commands)-1])
	}
}
