package dbx

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"strings"
)

// Entry points only the package's tests call. Most are the shorter forms of a
// path the API reaches by another name (Plan* and Exec, Browse and
// ExportSelection with options, the *WithLimit reads, SingleStatementFor and
// ClassifyFor, MongoClassifyPipeline). DetectHost, NewORMSchema and
// GenerateORM are the first forms of the host discovery and the ORM route,
// which the API has since reached through Discover's grouping by process
// and options; the tests still read the shared rules through them, so they
// live here rather than in the build.

// buildWhere renders the filter list into a WHERE clause and its bound
// arguments. argStart is the first placeholder number to use, so the caller can
// place the filters before or after its own paging parameters.
func buildWhere(d Dialect, filters []Filter, argStart int) (string, []any, error) {
	return buildWhereMatch(d, filters, false, argStart, nil)
}

// run executes a plan and returns its text either way, so a failed change
// still reports the statement the engine refused.
func (p *DDLPlan) run(ctx context.Context, db *sql.DB) (string, error) {
	return p.String(), p.Exec(ctx, db)
}

// CreateTable renders and executes.
func CreateTable(ctx context.Context, db *sql.DB, driver Driver, schema, table string, cols []NewColumn) (string, error) {
	plan, err := PlanCreateTable(driver, schema, table, cols)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

func DropTable(ctx context.Context, db *sql.DB, driver Driver, schema, table string) (string, error) {
	plan, err := PlanDropTable(driver, schema, table)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

func TruncateTable(ctx context.Context, db *sql.DB, driver Driver, schema, table string) (string, error) {
	plan, err := PlanTruncate(driver, schema, table)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

func AddColumn(ctx context.Context, db *sql.DB, driver Driver, schema, table string, col NewColumn) (string, error) {
	plan, err := PlanAddColumn(driver, schema, table, col)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

func DropColumn(ctx context.Context, db *sql.DB, driver Driver, schema, table, column string) (string, error) {
	plan, err := PlanDropColumn(ctx, db, driver, schema, table, column)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

func RenameTable(ctx context.Context, db *sql.DB, driver Driver, schema, table, to string) (string, error) {
	plan, err := PlanRenameTable(driver, schema, table, to)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

// CreateIndex builds a plain index over one or more columns.
func CreateIndex(ctx context.Context, db *sql.DB, driver Driver, schema, table, name string, columns []string, unique bool) (string, error) {
	if len(columns) == 0 {
		return "", fmt.Errorf("an index needs at least one column")
	}
	if _, err := validIdent(driver, name); err != nil {
		return "", err
	}
	plan, err := PlanCreateIndex(ctx, db, driver, IndexSpec{
		Schema: schema, Table: table, Name: name, Columns: columns, Unique: unique,
	})
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

// validIdent quotes a name the caller must have supplied.
func validIdent(driver Driver, name string) (string, error) {
	d, err := DialectFor(driver)
	if err != nil {
		return "", err
	}
	return d.QuoteIdent(name)
}

func DropIndex(ctx context.Context, db *sql.DB, driver Driver, schema, table, name string) (string, error) {
	plan, err := PlanDropIndex(driver, schema, table, name)
	if err != nil {
		return "", err
	}
	return plan.run(ctx, db)
}

// DetectHost recognises a database server from a listening socket, returning
// nil for a socket that is not one this dashboard knows how to speak to.
//
// A container's published port is deliberately not matched here: the host sees
// it as `docker-proxy`, which is in no rule, so the Docker half stays the one
// place a container is described. A container on the host's own network
// namespace is the exception — it looks exactly like a native server, which is
// why the caller de-duplicates by address before adopting anything.
func DetectHost(l HostListener) *Candidate {
	if l.Protocol != "" && !strings.EqualFold(l.Protocol, "tcp") {
		return nil
	}
	if l.Port <= 0 {
		return nil
	}
	// The name is matched exactly, allowing for the kernel cutting it at 15
	// characters. A prefix match read "postgres_exporter" as a Postgres.
	p := productForProcess(l.Process, l.Cmdline)
	if p == nil || p.driver == "" || p.sidePort(l.Port) {
		// A socket the server holds that its driver cannot speak to — MySQL's
		// X protocol, ClickHouse's HTTP interface — is not a way in.
		return nil
	}
	return &Candidate{
		Driver:           p.driver,
		Source:           SourceHost,
		Process:          l.Process,
		Host:             hostAddress(l.Address),
		Port:             l.Port,
		User:             p.user,
		Database:         p.database,
		NeedsCredentials: !p.open,
	}
}

// splitSQLStatements reads a whole text through statementReader.
func splitSQLStatements(driver Driver, text string) []string {
	r := newStatementReader(driver, strings.NewReader(text))
	var out []string
	for {
		s, err := r.next()
		if err != nil {
			return out
		}
		out = append(out, s)
	}
}

// StreamExport is streamExport over a pool with only a format and a cap.
func StreamExport(ctx context.Context, db *sql.DB, query string, args []any, format ExportFormat, w io.Writer, maxRows int) (int, bool, error) {
	return streamExport(ctx, db, query, args, ExportOptions{Format: format, MaxRows: maxRows}, w)
}

// ExportBrowse is ExportSelection with only a format and a cap.
func ExportBrowse(ctx context.Context, db *sql.DB, driver Driver, opts BrowseOptions, format ExportFormat, w io.Writer, maxRows int) (int, bool, error) {
	return ExportSelection(ctx, db, driver, opts, ExportOptions{Format: format, MaxRows: maxRows}, w)
}

// ExportTable streams an entire table to w, unfiltered and unordered.
func ExportTable(ctx context.Context, db *sql.DB, driver Driver, schema, table string, format ExportFormat, w io.Writer, maxRows int) (int, bool, error) {
	return ExportBrowse(ctx, db, driver, BrowseOptions{Schema: schema, Table: table}, format, w, maxRows)
}

func Outline(ctx context.Context, db *sql.DB, driver Driver, schema string) (*SchemaOutline, error) {
	return OutlineWithLimit(ctx, db, driver, schema, DefaultOutlineTables)
}

func BuildSchemaGraph(ctx context.Context, db *sql.DB, driver Driver, schema string) (*SchemaGraph, error) {
	return BuildSchemaGraphWithLimit(ctx, db, driver, schema, DefaultGraphTables)
}

// MongoWritesInPipeline reports whether running a pipeline must be treated as
// a write. A pipeline that cannot be parsed is one: the caller is asking
// whether it is safe, and "cannot tell" is not yes.
func MongoWritesInPipeline(pipelineText string) bool {
	info, err := MongoClassifyPipeline(pipelineText)
	return err != nil || info.Destructive()
}

// GenerateORM renders a target with its default options from the structures
// the rest of the package already introspects. It is the form the route used
// before options existed, kept because it is also the shortest way to ask.
func GenerateORM(target ORMTarget, driver Driver, tables []Table, details map[string]*TableDetail) (string, error) {
	if !driver.IsSQL() {
		return "", errors.New(ormNonSQLReason(driver))
	}
	if !target.Valid() {
		return "", fmt.Errorf("unsupported ORM target %q", target)
	}
	opts, err := ORMRequest{Target: target}.Options()
	if err != nil {
		return "", err
	}
	res, err := GenerateORMFiles(NewORMSchema(driver, tables, details), opts)
	if err != nil {
		return "", errors.New(ORMRequestMessage(err))
	}
	return res.Schema, nil
}

// NewORMSchema builds the generator's structure from what ListTables and Detail
// return. Details are looked up by "schema.name" first and by bare name second:
// the bare form is what older callers pass, and it is only trusted when the
// detail says it belongs to the same schema, so two schemas' same-named tables
// no longer borrow each other's columns.
func NewORMSchema(driver Driver, tables []Table, details map[string]*TableDetail) *ORMSchema {
	s := &ORMSchema{Driver: driver}
	for _, t := range tables {
		d := details[t.Schema+"."+t.Name]
		if d == nil {
			d = details[t.Name]
			if d != nil && d.Schema != "" && t.Schema != "" && d.Schema != t.Schema {
				d = nil
			}
		}
		if d == nil {
			continue
		}
		s.AddTable(t, d)
	}
	return s
}

// RowInsertSQL renders a row as an INSERT statement for the engine it came
// from, so pasting it into that engine's own client works unaltered.
func RowInsertSQL(driver Driver, schema, table string, row map[string]any) (string, error) {
	return rowInsertSQL(driver, schema, table, nil, row)
}

// RowsInsertSQL renders several rows, one statement each. Separate statements
// rather than a multi-row VALUES list: the rows in a selection do not
// necessarily share a column set, and a partial paste of separate statements
// still gets most of the rows in.
func RowsInsertSQL(driver Driver, schema, table string, rows []map[string]any) (string, error) {
	return rowsInsertSQL(driver, schema, table, nil, rows)
}

func quoteLiteral(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// Classify is ClassifyFor with no engine named.
func Classify(query string) Risk { return ClassifyFor("", query) }

// SingleStatement is SingleStatementFor with no engine named, which reads the
// text by the strictest rules.
func SingleStatement(query string) (string, error) {
	st, err := SingleStatementFor("", query)
	if err != nil {
		return "", err
	}
	return st.SQL, nil
}
