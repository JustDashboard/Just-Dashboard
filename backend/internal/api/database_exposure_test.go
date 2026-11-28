package api

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
)

// A database published beyond this server, and the ways what crosses it was
// left readable: the string handed out for another machine, the pooler, and a
// record of who connected.

const secureDSN = "postgres://jd:pw@127.0.0.1:5433/app?sslmode=verify-full&sslrootcert=/var/lib/just-dashboard/tls/ca.pem"

func saveTLSRecord(t *testing.T, s *Server, id int64, require bool) {
	t.Helper()
	row := &dbTLSRow{Container: "c", Require: require, Names: []string{"127.0.0.1"}, IssuedAt: time.Now(), NotAfter: time.Now().Add(time.Hour)}
	if err := s.saveDBTLSRow(t.Context(), id, row); err != nil {
		t.Fatal(err)
	}
}

// While TLS is only allowed, a program on this server keeps the string it had,
// and one on another machine is told to ask for TLS.
func TestTheStringForAnotherMachineAsksForTheTLSTheServerHas(t *testing.T) {
	h := newConnHarness(t)
	id := h.add("pg", dbx.DriverPostgres, "postgres://jd:pw@127.0.0.1:1/app?sslmode=disable")
	conn := &dbConnection{ID: id, Driver: dbx.DriverPostgres}
	plain := "postgres://jd:pw@127.0.0.1:5433/app?sslmode=disable"
	if got := h.s.outsideDSN(t.Context(), conn, plain); got != plain {
		t.Errorf("a server without TLS: %s", got)
	}
	saveTLSRecord(t, h.s, id, false)
	got := h.s.outsideDSN(t.Context(), conn, secureDSN)
	if !strings.Contains(got, "sslmode=require") || strings.Contains(got, "ca.pem") {
		t.Errorf("TLS allowed: outside string = %s, want it to ask for TLS", got)
	}
	if local := h.s.applicationDSN(t.Context(), conn, secureDSN); !strings.Contains(local, "sslmode=disable") {
		t.Errorf("TLS allowed: a program on this server was given %s", local)
	}
}

func TestTheAccessReadingSaysWhetherThePortIsEncrypted(t *testing.T) {
	h := newConnHarness(t)
	plain := "postgres://jd:pw@127.0.0.1:1/app?sslmode=disable"
	id := h.add("pg", dbx.DriverPostgres, plain)
	conn := &dbConnection{ID: id, Driver: dbx.DriverPostgres}
	if got := h.s.dbEncryption(t.Context(), conn, plain); got != "none" {
		t.Errorf("no TLS = %q", got)
	}
	if got := h.s.dbEncryption(t.Context(), conn, "postgres://jd:pw@127.0.0.1:1/app?sslmode=require"); got != "" {
		t.Errorf("a server that brought its own TLS = %q, want no claim", got)
	}
	if got := h.s.dbEncryption(t.Context(), &dbConnection{ID: id, Driver: dbx.DriverClickHouse}, "clickhouse://default@127.0.0.1:9000/default"); got != "" {
		t.Errorf("an engine whose TLS is not read here = %q", got)
	}
	saveTLSRecord(t, h.s, id, false)
	if got := h.s.dbEncryption(t.Context(), conn, secureDSN); got != "optional" {
		t.Errorf("TLS allowed = %q", got)
	}
	saveTLSRecord(t, h.s, id, true)
	if got := h.s.dbEncryption(t.Context(), conn, secureDSN); got != "required" {
		t.Errorf("TLS required = %q", got)
	}
}

// The pooler speaks no TLS, so the dashboard's verify-full string and its path
// to the authority's file are not handed out for it.
func TestAPooledStringDoesNotAskThePoolerForTLS(t *testing.T) {
	h, id, _, _ := pooledHarness(t)
	got, err := h.s.poolerConnectionURL(t.Context(), &dbConnection{ID: id, Driver: dbx.DriverPostgres}, secureDSN, "container")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, "sslmode=disable") || strings.Contains(got, "sslrootcert") || !strings.Contains(got, poolerDNSName(id)) {
		t.Errorf("pooled string = %s", got)
	}
}

// A database that refuses plain text does not have a pooler published that
// would take it: asked to follow it to anywhere, the pooler stays here.
func TestAPoolerIsNotPublishedBesideADatabaseThatRefusesPlaintext(t *testing.T) {
	h, id, _, _ := pooledHarness(t)
	saveTLSRecord(t, h.s, id, true)
	conn, dsn, err := h.s.dbConnRow(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	out := h.s.followPoolerExposure(t.Context(), nil, conn, dsn, "0.0.0.0")
	if out == nil || out["held"] != "tls" || out["error"] != nil {
		t.Fatalf("outcome = %v, want it held on this server", out)
	}
	if calls := h.engine.did(); len(calls) != 0 {
		t.Errorf("Docker was asked %v", calls)
	}
	if out := h.s.holdPoolerBack(t.Context(), nil, id); out != nil {
		t.Errorf("a pooler already on this server was reported: %v", out)
	}
}

func TestRequiringTLSBringsAPublishedPoolerBack(t *testing.T) {
	h, id, pooler, _ := pooledHarness(t)
	pooler.hostIP = "0.0.0.0"
	saveTLSRecord(t, h.s, id, false)
	if out := h.s.holdPoolerBack(t.Context(), nil, id); out != nil {
		t.Fatalf("TLS only allowed moved the pooler: %v", out)
	}
	saveTLSRecord(t, h.s, id, true)
	out := h.s.holdPoolerBack(t.Context(), nil, id)
	// The test engine serves no networks, so the move cannot be made and the
	// published container is removed rather than left.
	if out == nil || out["held"] != "tls" || out["removed"] != true {
		t.Fatalf("outcome = %v", out)
	}
	if !slices.Contains(h.engine.did(), "remove pg-pgbouncer") {
		t.Errorf("Docker was asked %v", h.engine.did())
	}
}

func TestANewPostgresServerLogsItsConnections(t *testing.T) {
	for _, autoExplain := range []bool{false, true} {
		if script := postgresFirstBoot(autoExplain); !strings.Contains(script, "ALTER SYSTEM SET log_connections = 'on';") {
			t.Errorf("autoExplain=%v:\n%s", autoExplain, script)
		}
	}
}

// These tests write to what they dial, so an unset variable does not reach an
// engine's standard port on this machine unless the operator says it is safe.
func TestAnUnsetTestAddressIsNotThisMachinesStandardPort(t *testing.T) {
	t.Setenv("JD_TEST_LOCAL_FIXTURES", "")
	t.Setenv("JD_TEST_NOT_SET", "")
	got := envOr("JD_TEST_NOT_SET", "postgres://jdtest:jdtest@127.0.0.1:5432/jdtest?sslmode=disable")
	if got != "postgres://jdtest:jdtest@127.0.0.1:1/jdtest?sslmode=disable" {
		t.Errorf("unset = %s", got)
	}
	if got := envOr("JD_TEST_NOT_SET", "unix:///var/run/docker.sock"); got != "unix:///var/run/docker.sock" {
		t.Errorf("an address with no port = %s", got)
	}
	t.Setenv("JD_TEST_LOCAL_FIXTURES", "1")
	if got := envOr("JD_TEST_NOT_SET", "redis://127.0.0.1:6379"); got != "redis://127.0.0.1:6379" {
		t.Errorf("asked for = %s", got)
	}
}
