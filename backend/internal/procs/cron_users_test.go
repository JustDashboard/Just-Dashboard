package procs

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestOnlyAnAccountWithASpoolFileIsAskedForItsCrontab(t *testing.T) {
	const passwd = "root:x:0:0:root:/root:/bin/bash\ndaemon:x:1:1::/:/bin/false\nalex:x:1000:1000::/home/alex:/bin/bash\nsam:x:1001:1001::/home/sam:/bin/bash\n"
	var asked []string
	c := &Cron{run: func(_ context.Context, user, _ string, _ bool) (*CommandResult, error) {
		asked = append(asked, user)
		if user == "alex" {
			return &CommandResult{Stdout: "@daily /usr/bin/true\n"}, nil
		}
		return &CommandResult{}, nil
	}}

	root := t.TempDir()
	at := func(path string) string { return filepath.Join(root, path) }
	if _, known := spooled(at); known {
		t.Fatal("a server without a spool has one")
	}
	if err := os.MkdirAll(at("/var/spool/cron/crontabs"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"alex", "sam", "gone"} {
		if err := os.WriteFile(at("/var/spool/cron/crontabs/"+name), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	names, known := spooled(at)
	users, err := c.crontabUsers(t.Context(), passwd, names, known)
	if err != nil || !slices.Equal(users, []string{"alex"}) || !slices.Equal(asked, []string{"alex", "sam"}) {
		t.Fatalf("users %v, asked %v, %v", users, asked, err)
	}

	// A spool that is there and cannot be read says nothing about anybody.
	if err := os.WriteFile(at("/var/spool/cron/tabs"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if names, known := spooled(at); known || names != nil {
		t.Fatalf("a closed spool answered %v", names)
	}

	asked = nil
	users, err = c.crontabUsers(t.Context(), passwd, nil, false)
	if err != nil || !slices.Equal(users, []string{"alex"}) || len(asked) != 4 {
		t.Fatalf("without a spool: users %v, asked %v, %v", users, asked, err)
	}
}
