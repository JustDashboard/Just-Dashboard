package keyrotation

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func fixture(t *testing.T) (rotation, *store.Store, *auth.Sealer) {
	t.Helper()
	r := rotation{data: t.TempDir(), install: t.TempDir(), key: strings.Repeat("42", 32), out: io.Discard}
	st, err := storetest.Open(r.data)
	must(t, err)
	s, err := auth.NewSealer(r.key)
	must(t, err)
	must(t, os.WriteFile(filepath.Join(r.install, ".env"), []byte("# test\r\nJD_MASTER_KEY='"+r.key+"' # retained\r\nOTHER=preserved"), 0600))
	must(t, st.SetSetting(t.Context(), "marker", seal(t, s, "fixture")))
	return r, st, s
}

func seal(t *testing.T, s *auth.Sealer, text string) string {
	t.Helper()
	token, err := s.Seal(text)
	must(t, err)
	return token
}

func envKey(t *testing.T, r rotation) string {
	b, err := os.ReadFile(filepath.Join(r.install, ".env"))
	must(t, err)
	i, err := keyOffset(b)
	must(t, err)
	return string(b[i : i+64])
}

func TestRotateNestedValuesAndDryRun(t *testing.T) {
	ctx := t.Context()
	r, st, old := fixture(t)
	leaf := seal(t, old, "fixture-value")
	middle := seal(t, old, `{ "unrelated":1e+002, "duplicate": "`+leaf+`", "duplicate": "`+leaf+`" }`)
	outer := seal(t, old, middle)
	// JSON encoded as a string within JSON. Its \u escapes, including
	// escaped quotes, must survive even though an interior token changes.
	doc := `[ "\u007b \u0022x\u0022 : \"` + outer + `\" }", "unchanged", 3.00 ]`
	_, err := st.DB.Exec(`CREATE TABLE "unusual"" name" (a INTEGER,b TEXT,"check" TEXT,PRIMARY KEY(a,b)) WITHOUT ROWID;
		INSERT INTO "unusual"" name" VALUES (2,'a',?),(2,'b','unchanged')`, doc)
	must(t, err)
	_, err = st.DB.Exec(`CREATE TABLE sealed_keys(k TEXT PRIMARY KEY,other TEXT) WITHOUT ROWID;
		INSERT INTO sealed_keys VALUES(?,?),(?,?)`, leaf, "constant", seal(t, old, "other"), leaf)
	must(t, err)
	must(t, st.SetSetting(ctx, "key-as-token", `{"`+leaf+`":"`+seal(t, old, "")+`"}`))
	must(t, st.Close())
	var report bytes.Buffer
	r.dry, r.out = true, &report
	must(t, r.run(ctx))
	if envKey(t, r) != r.key || !strings.Contains(report.String(), `"settings"  4`) || !strings.Contains(report.String(), `name"  4`) {
		t.Fatal("unexpected dry run totals or .env changed")
	}
	copies, _ := filepath.Glob(filepath.Join(r.data, "master-key-*"))
	if len(copies) != 0 {
		t.Fatal("dry run left recovery files")
	}
	st, err = store.Open(r.data)
	must(t, err)
	var after string
	must(t, st.DB.QueryRow(`SELECT "check" FROM "unusual"" name" WHERE b='a'`).Scan(&after))
	if after != doc {
		t.Fatal("dry run changed a row")
	}
	must(t, st.Close())
	r.dry = false
	must(t, r.run(ctx))
	key := envKey(t, r)
	if key == r.key || strings.Contains(report.String(), key) || strings.Contains(report.String(), r.key) || strings.Contains(report.String(), leaf) || strings.Contains(report.String(), "fixture-value") {
		t.Fatal("key unchanged or secret in output")
	}
	// Check the live files before a normal store open could checkpoint or
	// optimize them. The recovery copy is intentionally left untouched.
	dbPath := filepath.Join(r.data, store.DatabaseFile)
	live, err := os.ReadFile(dbPath)
	must(t, err)
	if bytes.Contains(live, []byte(leaf)) || bytes.Contains(live, []byte(outer)) {
		t.Fatal("old ciphertext left in database pages")
	}
	if wal, err := os.Stat(dbPath + "-wal"); !os.IsNotExist(err) && (err != nil || wal.Size() != 0) {
		t.Fatal("untruncated WAL")
	}
	updated, err := readFile(filepath.Join(r.install, ".env"), true)
	must(t, err)
	if string(updated) != "# test\r\nJD_MASTER_KEY='"+key+"' # retained\r\nOTHER=preserved" {
		t.Fatal("configuration rewritten outside master key")
	}
	st, err = store.Open(r.data)
	must(t, err)
	defer st.Close()
	s, err := auth.SealerForStore(ctx, st.DB, key)
	must(t, err)
	if _, err = auth.SealerForStore(ctx, st.DB, r.key); err == nil {
		t.Fatal("old key accepted at startup")
	}
	must(t, st.DB.QueryRow(`SELECT "check" FROM "unusual"" name" WHERE b='a'`).Scan(&after))
	var parts []any
	must(t, json.Unmarshal([]byte(after), &parts))
	var obj map[string]string
	must(t, json.Unmarshal([]byte(parts[0].(string)), &obj))
	var pk string
	must(t, st.DB.QueryRow("SELECT k FROM sealed_keys WHERE other='constant'").Scan(&pk))
	if opened, err := s.Open(pk); err != nil || opened != "fixture-value" {
		t.Fatal("sealed primary key lost")
	}
	if strings.Replace(after, obj["x"], outer, 1) != doc {
		t.Fatal("JSON outside a nested token changed")
	}
	inner, err := s.Open(obj["x"])
	must(t, err)
	plain, err := s.Open(inner)
	must(t, err)
	if strings.Count(plain, "duplicate") != 2 || !strings.Contains(plain, "1e+002") {
		t.Fatal("sealed document rewritten")
	}
	var mapJSON map[string]any
	must(t, json.Unmarshal([]byte(plain), &mapJSON))
	value, err := s.Open(mapJSON["duplicate"].(string))
	if err != nil || value != "fixture-value" {
		t.Fatal("nested value lost")
	}
	if _, err = old.Open(obj["x"]); err == nil {
		t.Fatal("old key opened rotated secret")
	}
	copies, _ = filepath.Glob(filepath.Join(r.data, "master-key-recovery-*.db"))
	if len(copies) != 1 || !strings.Contains(report.String(), copies[0]) {
		t.Fatal("missing recovery path")
	}
	copyDB, err := sql.Open("sqlite", databaseURI(copies[0], "mode=ro&immutable=1"))
	must(t, err)
	defer copyDB.Close()
	must(t, copyDB.QueryRow(`SELECT "check" FROM "unusual"" name" WHERE b='a'`).Scan(&after))
	if after != doc {
		t.Fatal("recovery lost original bytes")
	}
}

func TestRotationCrashProcess(t *testing.T) {
	point := os.Getenv("JD_ROTATION_TEST_POINT")
	if point == "" {
		t.Skip("child process only")
	}
	r := rotation{data: os.Getenv("JD_ROTATION_TEST_DATA"), install: os.Getenv("JD_ROTATION_TEST_INSTALL"), out: io.Discard}
	r.key = envKey(t, r)
	r.interrupt = func(step string) error {
		if step == point {
			os.Exit(42) // no deferred rollback, checkpoint or file close
		}
		return nil
	}
	if err := r.run(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Fatal("missed crash point")
}

func TestInterruptedRotationResumesWithStagedKey(t *testing.T) {
	for _, point := range []string{"copy", "stage", "commit", "env-staged", "rename", "cleanup"} {
		t.Run(point, func(t *testing.T) {
			r, st, _ := fixture(t)
			must(t, st.Close())
			cmd := exec.Command(os.Args[0], "-test.run=^TestRotationCrashProcess$")
			cmd.Env = []string{"JD_ROTATION_TEST_POINT=" + point, "JD_ROTATION_TEST_DATA=" + r.data, "JD_ROTATION_TEST_INSTALL=" + r.install}
			var exit *exec.ExitError
			if out, err := cmd.CombinedOutput(); !errors.As(err, &exit) || exit.ExitCode() != 42 {
				t.Fatalf("interruption not reached: %v %s", err, out)
			}
			var journal pending
			if point != "copy" {
				raw, err := readFile(filepath.Join(r.data, store.RotationPending), true)
				must(t, err)
				must(t, json.Unmarshal(raw, &journal))
				if opened, err := store.Open(r.data); err == nil {
					opened.Close()
					t.Fatal("server started with pending rotation")
				}
			}
			r.key = envKey(t, r)
			must(t, r.run(t.Context()))
			key := envKey(t, r)
			if point != "copy" && key != journal.Key {
				t.Fatal("resumption generated a third key")
			}
			st, err := store.Open(r.data)
			must(t, err)
			defer st.Close()
			var n int
			must(t, st.DB.QueryRow("SELECT count(*) FROM audit_log WHERE actor='cli' AND username='root' AND action='dashboard.master-key.rotate' AND success=1").Scan(&n))
			if n != 1 {
				t.Fatal("wrong audit count")
			}
			s, err := auth.SealerForStore(t.Context(), st.DB, key)
			must(t, err)
			v, ok, err := st.Setting(t.Context(), "marker")
			must(t, err)
			if plain, err := s.Open(v); !ok || err != nil || plain != "fixture" {
				t.Fatal("lost secret")
			}
		})
	}
}

func TestVerificationRollsBackSameCountSubstitution(t *testing.T) {
	r, st, _ := fixture(t)
	// After the writer's walk has recorded what should be at this row,
	// cause a same-count substitution by the same key at another location.
	_, err := st.DB.Exec(`CREATE TRIGGER substitute AFTER UPDATE OF value ON settings WHEN NEW.key='victim' AND NEW.value != (SELECT value FROM settings WHERE key='marker')
		BEGIN UPDATE settings SET value=(SELECT value FROM settings WHERE key='marker') WHERE key='victim'; END`)
	must(t, err)
	sealer, err := auth.NewSealer(r.key)
	must(t, err)
	token := seal(t, sealer, "original")
	must(t, st.SetSetting(t.Context(), "victim", token))
	must(t, st.Close())
	if err = r.run(t.Context()); err == nil {
		t.Fatal("verification accepted a replacement")
	}
	st, err = store.Open(r.data)
	must(t, err)
	defer st.Close()
	if value, _, err := st.Setting(t.Context(), "victim"); err != nil || value != token || envKey(t, r) != r.key {
		t.Fatal("verification failure did not roll back")
	}
}

func TestCleanupIsBoundedAndOnlyAfterCommit(t *testing.T) {
	r, st, _ := fixture(t)
	must(t, st.Close())
	pre := filepath.Join(r.data, "pre-update")
	must(t, os.Mkdir(pre, 0700))
	config, err := os.ReadFile(filepath.Join(r.install, ".env"))
	must(t, err)
	owned := []string{filepath.Join(r.data, "install.env"), filepath.Join(r.install, ".env.backup.1234567890"), filepath.Join(r.install, ".env.jd-port-previous-123"), filepath.Join(r.install, ".env.jd-previous")}
	for _, path := range owned {
		must(t, os.WriteFile(path, config, 0600))
	}
	legacy := filepath.Join(r.install, ".env.backup.1234567893")
	oldConfig := bytes.ReplaceAll(config, []byte("JD_MASTER_KEY"), []byte("VPSD_MASTER_KEY"))
	must(t, os.WriteFile(legacy, oldConfig, 0600))
	owned = append(owned, legacy)
	image, err := os.ReadFile(filepath.Join(r.data, store.DatabaseFile))
	must(t, err)
	copy := filepath.Join(pre, "vpsd-0.8.1-20261010T140000Z.db")
	must(t, os.WriteFile(copy, image, 0600))
	owned = append(owned, copy)
	keep := []string{filepath.Join(r.install, ".env.backup.mine"), filepath.Join(r.install, ".env.jd-port-previous-personal"), filepath.Join(pre, "vpsd-custom.db"), filepath.Join(pre, "vpsd-test-20261010T140000Z.db")}
	for _, path := range keep {
		must(t, os.WriteFile(path, config, 0600))
	}
	foreign := filepath.Join(r.install, ".env.backup.1234567891")
	must(t, os.WriteFile(foreign, []byte("JD_MASTER_KEY="+strings.Repeat("fa", 32)), 0600))
	link := filepath.Join(r.install, ".env.backup.1234567892")
	must(t, os.Symlink(keep[0], link))
	mixed := filepath.Join(r.install, ".env.backup.1234567894")
	must(t, os.WriteFile(mixed, append(append(config, '\n'), oldConfig...), 0600))
	keep = append(keep, foreign, link, mixed)
	r.dry = true
	must(t, r.run(t.Context()))
	for _, path := range owned {
		_, err := os.Stat(path)
		must(t, err)
	}
	r.dry = false
	must(t, r.run(t.Context()))
	for _, path := range owned {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatal("generated copy left behind")
		}
	}
	for _, path := range keep {
		_, err := os.Stat(path)
		must(t, err)
	}
}

func TestRefuseWrongKeyAndAlteredRecovery(t *testing.T) {
	r, st, _ := fixture(t)
	must(t, st.Close())
	original := r.key
	r.key = strings.Repeat("fe", 32)
	if err := r.run(t.Context()); err == nil {
		t.Fatal("accepted an environment override")
	}
	env := filepath.Join(r.install, ".env")
	must(t, os.WriteFile(env, []byte("JD_MASTER_KEY="+r.key), 0600))
	if err := r.run(t.Context()); err == nil {
		t.Fatal("no old seals authenticated")
	}
	r.key = original
	must(t, os.WriteFile(env, []byte("JD_MASTER_KEY="+r.key), 0600))
	r.interrupt = func(step string) error {
		if step == "commit" {
			return errors.New("interrupted")
		}
		return nil
	}
	if err := r.run(t.Context()); err == nil {
		t.Fatal("did not interrupt rotation")
	}
	raw, err := readFile(filepath.Join(r.data, store.RotationPending), true)
	must(t, err)
	var p pending
	must(t, json.Unmarshal(raw, &p))
	r.interrupt = nil
	must(t, os.Truncate(filepath.Join(r.data, p.Copy), 64))
	if err := r.run(t.Context()); err == nil || envKey(t, r) != original {
		t.Fatal("unverified resumption")
	}
}

func TestRejectAmbiguousOrIndirectAssignment(t *testing.T) {
	good := "JD_MASTER_KEY=" + strings.Repeat("cd", 32)
	for _, raw := range []string{good + "\nexport " + good, good + "\nJD_MASTER_KEY=bad", "JD_MASTER_KEY=$OTHER", "JD_MASTER_KEY=" + strings.Repeat("x", 64)} {
		if _, err := keyOffset([]byte(raw)); err == nil {
			t.Fatal("accepted ambiguous or indirect assignment")
		}
	}
}

func TestRollbackChecksRotationWithoutChangingTheStore(t *testing.T) {
	r, st, _ := fixture(t)
	must(t, CheckDowngrade(t.Context(), r.data))
	must(t, st.Close())
	pending := filepath.Join(r.data, store.RotationPending)
	must(t, os.WriteFile(pending, []byte("pending"), 0600))
	if CheckDowngrade(t.Context(), r.data) == nil {
		t.Fatal("pending rotation allowed downgrade")
	}
	must(t, os.Remove(pending))
	must(t, r.run(t.Context()))
	if err := CheckDowngrade(t.Context(), r.data); err == nil || !strings.Contains(err.Error(), "rotated store") {
		t.Fatalf("wrong downgrade verdict: %v", err)
	}
}

func TestRotationKeepsRecoveryKeyWhenConfigurationChangesDuringCleanup(t *testing.T) {
	r, st, _ := fixture(t)
	must(t, st.Close())
	env := filepath.Join(r.install, ".env")
	original, err := os.ReadFile(env)
	must(t, err)
	r.interrupt = func(step string) error {
		if step == "cleanup" {
			return os.WriteFile(env, original, 0600)
		}
		return nil
	}
	if err := r.run(t.Context()); err == nil || !strings.Contains(err.Error(), "changed during cleanup") {
		t.Fatalf("configuration drift: %v", err)
	}
	if _, err := readFile(filepath.Join(r.data, store.RotationPending), true); err != nil {
		t.Fatal("recovery key missing", err)
	}
	r.interrupt = nil
	must(t, r.run(t.Context()))
	if envKey(t, r) == r.key {
		t.Fatal("the committed rotation was not recovered")
	}
}
