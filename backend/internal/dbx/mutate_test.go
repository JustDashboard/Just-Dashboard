package dbx

import (
	"context"
	"strings"
	"testing"
)

// mustDialect resolves a dialect or fails the test, so the builder tests read
// as being about the SQL they produce rather than about error handling.
func mustDialect(t *testing.T, d Driver) Dialect {
	t.Helper()
	dl, err := DialectFor(d)
	if err != nil {
		t.Fatalf("DialectFor(%s): %v", d, err)
	}
	return dl
}

func TestBuildersRejectBadIdentifiers(t *testing.T) {
	// A column name that is not a plain identifier must be rejected rather than
	// interpolated — this is the injection guard for the form-driven edit path.
	if _, err := mustDialect(t, DriverPostgres).QuoteIdent("name\x00drop"); err == nil {
		t.Error("QuoteIdent accepted a non-identifier column name")
	}
	// And the form's own insert refuses it before anything runs.
	db, _ := openTestDB(t)
	ctx := context.Background()
	if _, err := InsertRow(ctx, db, DriverSQLite, "main", "users",
		map[string]any{"id": 9, "email\x00drop": "x"}); err == nil {
		t.Error("InsertRow accepted a non-identifier column name")
	}
	var n int
	if err := db.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE id = 9`).Scan(&n); err != nil || n != 0 {
		t.Errorf("the refused insert wrote %d rows (%v)", n, err)
	}
}

func TestSortedKeysDeterministic(t *testing.T) {
	m := map[string]any{"c": 3, "a": 1, "b": 2}
	got := sortedKeys(m)
	want := []string{"a", "b", "c"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("sortedKeys = %v, want %v", got, want)
		}
	}
}

func TestQuotingEscapesAndAllowsRealNames(t *testing.T) {
	// A hyphenated or spaced table name is legal in every engine here and used
	// to be refused outright, which made such a table visible in the list and
	// impossible to open.
	got, err := qualify(mustDialect(t, DriverPostgres), "", "user-profiles")
	if err != nil {
		t.Fatalf("hyphenated table name rejected: %v", err)
	}
	if !strings.Contains(got, `"user-profiles"`) {
		t.Errorf("expected quoted hyphenated name, got %q", got)
	}

	// A name carrying the quote character must have it doubled, not stripped or
	// passed through — that doubling is the whole escape.
	for _, tc := range []struct {
		driver     Driver
		name, want string
	}{
		{DriverPostgres, `we"ird`, `"we""ird"`},
		{DriverMySQL, "we`ird", "`we``ird`"},
		{DriverMSSQL, "we]ird", "[we]]ird]"},
	} {
		q, err := mustDialect(t, tc.driver).QuoteIdent(tc.name)
		if err != nil {
			t.Fatalf("QuoteIdent(%s, %q): %v", tc.driver, tc.name, err)
		}
		if q != tc.want {
			t.Errorf("QuoteIdent(%s, %q) = %q, want %q", tc.driver, tc.name, q, tc.want)
		}
	}
}
