package assistant

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/dbx"
)

// What the model is told about a database, and what it is not.

// shop is a SQLite file with rows in it whose values must never be sent: a
// row, a default and a comment that each say so.
func shop(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "shop.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	for _, stmt := range []string{
		`CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, tier TEXT DEFAULT 'row-value-in-a-default')`,
		`CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total NUMERIC, status TEXT NOT NULL) -- row-value-in-a-comment`,
		`CREATE TABLE audit_events (id INTEGER PRIMARY KEY, at TEXT)`,
		`CREATE VIEW shipped AS SELECT id, total FROM orders WHERE status = 'shipped'`,
		`INSERT INTO customers(email, tier) VALUES ('row-value@example.com', 'gold')`,
		`INSERT INTO orders(customer_id, total, status) VALUES (1, 42.5, 'row-value-status')`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			t.Fatalf("%v\n%s", err, stmt)
		}
	}
	return db
}

func TestTheSchemaTextCarriesTheStructureAndNoRows(t *testing.T) {
	db := shop(t)
	snapshot, err := ReadSchema(context.Background(), db, dbx.DriverSQLite, "", "count the orders by customer")
	if err != nil {
		t.Fatal(err)
	}
	text, stats := SchemaText(snapshot, "count the orders by customer")
	for _, want := range []string{
		"Schema in focus: main",
		"TABLE orders\n", "customer_id INTEGER NOT NULL REFERENCES customers(id)",
		"email TEXT NOT NULL UNIQUE", "id INTEGER PRIMARY KEY", "VIEW shipped",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("the schema text lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "row-value") {
		t.Fatalf("a value from inside the database reached the schema text:\n%s", text)
	}
	if stats.Described != 4 || stats.Named != 0 || stats.Omitted != 0 || stats.Schema != "main" {
		t.Errorf("stats %+v", stats)
	}
	// The named tables come first, then what they reference.
	if strings.Index(text, "TABLE orders") > strings.Index(text, "TABLE customers") ||
		strings.Index(text, "TABLE customers") > strings.Index(text, "TABLE audit_events") {
		t.Errorf("the tables the question names are not first:\n%s", text)
	}
}

// A schema of any size is a prompt of a known size: described tables up to
// one budget, names up to another, the rest counted.
func TestTheSchemaTextIsBoundedHoweverLargeTheSchema(t *testing.T) {
	s := &Snapshot{Schema: "public"}
	for i := range 3000 {
		name := fmt.Sprintf("table_%04d", i)
		s.Names = append(s.Names, TableName{Schema: "public", Name: name, Kind: "table"})
		if i < graphTables {
			cols := []Column{{Name: "id", Type: "bigint", PrimaryKey: true}}
			for c := range 40 {
				cols = append(cols, Column{Name: fmt.Sprintf("a_rather_long_column_name_%02d", c), Type: "character varying(255)", Nullable: true})
			}
			s.Tables = append(s.Tables, Table{TableName: s.Names[i], Columns: cols})
		}
	}
	text, stats := SchemaText(s, "what is in table_0149")
	if len(text) > describedBudget+namesBudget+200 {
		t.Errorf("the schema text is %d characters", len(text))
	}
	if stats.Described == 0 || stats.Described == graphTables || stats.Named == 0 || stats.Omitted == 0 {
		t.Errorf("stats %+v", stats)
	}
	if stats.Described+stats.Named+stats.Omitted != len(s.Names) {
		t.Errorf("tables lost from the count: %+v of %d", stats, len(s.Names))
	}
	if !strings.HasPrefix(strings.SplitN(text, "\n\n", 2)[1], "TABLE table_0149") {
		t.Error("the table the question named was not described first")
	}
	if !strings.Contains(text, fmt.Sprintf("and %d more not named here", stats.Omitted)) {
		t.Error("the tables left out are not counted")
	}
}

func TestMentionedFindsWholeWordsOnly(t *testing.T) {
	names := []TableName{{Name: "orders"}, {Name: "order_items"}, {Name: "Users"}, {Name: "user"}}
	var got []string
	for _, n := range Mentioned("join ORDERS to users, not order", names) {
		got = append(got, n.Name)
	}
	if strings.Join(got, ",") != "orders,Users" {
		t.Errorf("mentioned %v", got)
	}
}
