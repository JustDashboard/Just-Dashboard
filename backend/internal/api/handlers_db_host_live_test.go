package api

import (
	"context"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
)

// The host account path against a real native PostgreSQL, run as root on a
// machine that has one:
//
//	JD_TEST_HOST_PG_PORT=5432 sudo -E go test ./internal/api -run TestLiveHostPostgresAccount -v
//
// It makes (or resets) a throwaway role over the Unix socket as the host's
// postgres account, proves the generated password works over TCP, and drops
// the role again. Skipped, never failed, where there is no server or no root.
func TestLiveHostPostgresAccount(t *testing.T) {
	port, _ := strconv.Atoi(os.Getenv("JD_TEST_HOST_PG_PORT"))
	if port == 0 {
		t.Skip("JD_TEST_HOST_PG_PORT not set")
	}
	if os.Geteuid() != 0 {
		t.Skip("needs root to switch to the postgres account")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	password, err := generatePassword()
	if err != nil {
		t.Fatal(err)
	}
	const role = "jd_live_test_role"
	if _, err := hostPostgresAccount(ctx, port, role, password, true); err != nil {
		t.Fatalf("make account: %v", err)
	}
	// Twice: the second run is the reset path, which must not fail on an
	// account that already exists.
	if _, err := hostPostgresAccount(ctx, port, role, password, false); err != nil {
		t.Fatalf("reset account: %v", err)
	}
	dsn := dbx.BuildDSN(dbx.Candidate{
		Driver: dbx.DriverPostgres, Host: "127.0.0.1", Port: port, User: role, Database: "postgres",
	}, password)
	version, err := dbx.Probe(ctx, dbx.DriverPostgres, dsn)
	if err != nil {
		t.Fatalf("the account was made but TCP sign-in failed: %v", err)
	}
	t.Logf("signed in over TCP as %s: %s", role, version)

	pg, err := hostAccount("postgres")
	if err != nil {
		t.Fatal(err)
	}
	_ = pg
	cleanup, err := hostPostgresDrop(ctx, port, role)
	if err != nil {
		t.Fatalf("drop: %v (%s)", err, cleanup)
	}
}

// hostPostgresDrop removes a role the same way it was made. Used by the live
// test to leave the server as it found it.
func hostPostgresDrop(ctx context.Context, port int, account string) (string, error) {
	pg, err := hostAccount("postgres")
	if err != nil {
		return "", err
	}
	stmt := "DROP ROLE IF EXISTS " + `"` + strings.ReplaceAll(account, `"`, `""`) + `"`
	args := []string{"-X", "-q", "-v", "ON_ERROR_STOP=1", "-p", strconv.Itoa(port), "-d", "postgres", "-c", stmt}
	cmd, err := hostexec.CommandOnHostAsUser(ctx, pg, []string{"PGCONNECT_TIMEOUT=10"}, "psql", args...)
	if err != nil {
		return "", err
	}
	return runHostCmd(ctx, cmd)
}
