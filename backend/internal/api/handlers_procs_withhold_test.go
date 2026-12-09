package api

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/procs"
)

// A mount's What= and Options= (a CIFS share's password), LogExtraFields'
// pairs and SetCredential's credential are withheld below system.admin as
// ExecStart is; an administrator reads each.
func TestUnitShowWithholdsAMountsOptionsAndACredential(t *testing.T) {
	s, _ := engineHost(t, map[string]string{"systemctl": `
printf '%s\n' 'Id=mnt-nas.mount' 'ActiveState=active' 'What=//nas/share' 'Options=rw,username=bob,password=s3cret-opt' 'SetCredential=dbpass:s3cret-cred' 'LogExtraFields=API_TOKEN=s3cret-field SITE=shop' 'Description=NAS share'
`})
	read := func(c *client) map[string]string {
		t.Helper()
		w := c.do(http.MethodGet, "/api/v1/systemd/mnt-nas.mount", "", nil)
		var body struct{ Properties map[string]string }
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil {
			t.Fatalf("show: %d %s", w.Code, w.Body.String())
		}
		return body.Properties
	}
	admin := read(&client{t: t, h: s.Routes(), cookie: signIn(t, s)})
	for _, secret := range []string{"s3cret-opt", "s3cret-cred", "s3cret-field"} {
		text, _ := json.Marshal(admin)
		if !strings.Contains(string(text), secret) {
			t.Fatalf("the administrator lost %q: %v", secret, admin)
		}
	}
	mask := dockerx.RedactedEnvValue
	for _, role := range []auth.Role{auth.RoleLimited, auth.RoleReadOnly} {
		props := read(&client{t: t, h: s.Routes(), cookie: signInAs(t, s, "mount-"+string(role), role)})
		if props["Options"] != "rw,username=bob,password="+mask || props["What"] != "//nas/share" ||
			props["SetCredential"] != mask || props["LogExtraFields"] != "API_TOKEN="+mask+" SITE=shop" ||
			props["Description"] != "NAS share" {
			t.Fatalf("%s properties = %v", role, props)
		}
	}
}

// A mount unit's Options= line is read as ExecStart= is, and the size sent
// beside a masked file is the masked text's, which says nothing of how long
// what was hidden is.
func TestAMountUnitFileWithholdsItsOptionsAndTheirLength(t *testing.T) {
	fragment := filepath.Join(t.TempDir(), "mnt-nas.mount")
	const unit = "[Mount]\nWhat=//nas/share\nWhere=/mnt/nas\nType=cifs\nOptions=rw,username=bob,password=s3cret-mount-option\n"
	if err := os.WriteFile(fragment, []byte(unit), 0o644); err != nil {
		t.Fatal(err)
	}
	s, _ := engineHost(t, map[string]string{"systemctl": `
printf '%s\n' 'FragmentPath=` + fragment + `' 'DropInPaths=' 'NeedDaemonReload=no'
`})
	read := func(c *client) procs.UnitFile {
		t.Helper()
		w := c.do(http.MethodGet, "/api/v1/systemd/mnt-nas.mount/files", "", nil)
		var body procs.UnitFiles
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil || len(body.Files) != 1 {
			t.Fatalf("files: %d %s", w.Code, w.Body.String())
		}
		return body.Files[0]
	}
	if f := read(&client{t: t, h: s.Routes(), cookie: signIn(t, s)}); f.Content != unit || f.Size != int64(len(unit)) {
		t.Fatalf("administrator's file = %+v", f)
	}
	f := read(&client{t: t, h: s.Routes(), cookie: signInAs(t, s, "mount-files", auth.RoleReadOnly)})
	want := strings.Replace(unit, "s3cret-mount-option", dockerx.RedactedEnvValue, 1)
	if f.Content != want || f.Size != int64(len(want)) {
		t.Fatalf("reader's file = %+v, want %q", f, want)
	}
}

// What a reader below system.admin is shown in place of a value is never
// saved as one, with or without the revision it was read at. The route
// writes through the host's crontab, so the account named is one no host
// has: were the refusal ever lost, a run as root would fail on the account
// rather than replace root's crontab.
func TestSavingACrontabRefusesTheMask(t *testing.T) {
	admin, _ := newClient(t)
	body, _ := json.Marshal(map[string]string{"content": "0 3 * * * pg_dump --password=" + dockerx.RedactedEnvValue + " app\n"})
	w := admin.do(http.MethodPut, "/api/v1/cron/user/jd-no-such-account", string(body), nil)
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "mask") {
		t.Fatalf("save with the mask: %d %s", w.Code, w.Body.String())
	}
}

// A crontab's comments are read as its lines are, below system.admin, with
// the real rules: a variable put aside and an old command kept as a note.
func TestACrontabsCommentsAreWithheldBelowAnAdministrator(t *testing.T) {
	raw := "#PGPASSWORD=s3cret-aside\n# was: mysqldump -uroot -ps3cret-note app\n0 3 * * * backup\n"
	parse := func() *procs.Crontab {
		ct := &procs.Crontab{Raw: raw, Revision: "real", Comment: []string{"PGPASSWORD=s3cret-aside", "was: mysqldump -uroot -ps3cret-note app"},
			Env: []string{}, Jobs: []procs.CronJob{{Line: 3, Command: "backup", Raw: "0 3 * * * backup", Comment: "was: mysqldump -uroot -ps3cret-note app"}}}
		return ct
	}
	admin := parse()
	withholdCrontab(specRequest(t, auth.RoleAdmin), admin)
	if admin.Raw != raw {
		t.Fatalf("administrator's crontab changed: %q", admin.Raw)
	}
	reader := parse()
	withholdCrontab(specRequest(t, auth.RoleReadOnly), reader)
	text, _ := json.Marshal(reader)
	if strings.Contains(string(text), "s3cret") {
		t.Fatalf("the reader's crontab holds a secret: %s", text)
	}
	mask := dockerx.RedactedEnvValue
	if want := "#PGPASSWORD=" + mask + "\n# was: mysqldump -uroot -p" + mask + " app\n0 3 * * * backup\n"; reader.Raw != want {
		t.Fatalf("reader's raw = %q, want %q", reader.Raw, want)
	}
}

// The map names a cron job by its command line: below system.admin it is
// withheld before it is cut short, as the Scheduled page withholds it.
func TestTheMapWithholdsACronJobsCommandBelowAnAdministrator(t *testing.T) {
	tab := procs.Crontab{Source: "/etc/cron.d/backup"}
	job := procs.CronJob{Line: 1, Schedule: "0 3 * * *", User: "root",
		Command: "PGPASSWORD=s3cret-map-env pg_dump -h db.example.test -U app --format=custom app > /backups/app.dump"}
	if got := mapCron(tab, job, false).Name; !strings.Contains(got, "s3cret-map-env") {
		t.Fatalf("administrator's name = %q", got)
	}
	got := mapCron(tab, job, true).Name
	if strings.Contains(got, "s3cret") || !strings.HasPrefix(got, "PGPASSWORD="+dockerx.RedactedEnvValue+" pg_dump") ||
		!strings.HasSuffix(got, "…") || !utf8Valid(got) {
		t.Fatalf("reader's name = %q", got)
	}
	// A cut that lands inside the mask's dots still cuts at a character.
	job.Command = strings.Repeat("x", 55) + " --password=s3cret-cut"
	if got := mapCron(tab, job, true).Name; !utf8Valid(got) || strings.Contains(got, "s3cret") {
		t.Fatalf("a cut through the mask = %q", got)
	}
}

func utf8Valid(s string) bool { return strings.ToValidUTF8(s, "�") == s }

// A process's name is the first argument's last path part where the kernel's
// name is cut short, and a program that rewrote its arguments into one title
// puts its command line there: below system.admin it is read as one.
func TestAProcessNameIsReadAsACommandLineBelowAnAdministrator(t *testing.T) {
	rows := []procs.Process{{PID: 7, Name: "queue-worker-prod --token s3cret-title", Cmdline: "queue-worker-prod --token s3cret-title"}}
	withholdCmdlines(rows)
	want := "queue-worker-prod --token " + dockerx.RedactedEnvValue
	if rows[0].Name != want || rows[0].Cmdline != want {
		t.Fatalf("row = %+v", rows[0])
	}
}
