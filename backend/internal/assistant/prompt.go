package assistant

import (
	"fmt"
	"strings"
	"unicode/utf8"
)

// The bounds on what one conversation carries about the schema. Past the
// first, tables are named without their columns; past the second, they are
// counted. A schema of a thousand tables is then a prompt of a known size
// rather than one that grows with the database.
const (
	describedBudget = 48_000
	namesBudget     = 12_000
)

// ContextStats is what the schema text holds, for the page to say and the
// audit entry to record.
type ContextStats struct {
	Schema    string `json:"schema"`
	Described int    `json:"described"`
	Named     int    `json:"named"`
	Omitted   int    `json:"omitted"`
}

// SchemaText writes a snapshot out as the model reads it: the tables the
// question names first, then the tables they reference and are referenced
// by, then the rest in the catalogue's order, each with its columns until the
// first budget is spent; then the names of the others until the second is.
func SchemaText(s *Snapshot, question string) (string, ContextStats) {
	stats := ContextStats{Schema: s.Schema}
	order := prioritised(s, question)
	var b strings.Builder
	if s.Schema != "" {
		fmt.Fprintf(&b, "Schema in focus: %s\n", s.Schema)
	}
	described := map[string]bool{}
	for _, t := range order {
		text := tableText(t, s.Schema)
		if b.Len()+len(text) > describedBudget {
			continue
		}
		b.WriteString("\n")
		b.WriteString(text)
		described[t.Schema+"\x00"+t.Name] = true
		stats.Described++
	}
	var rest []string
	for _, n := range s.Names {
		if !described[n.Schema+"\x00"+n.Name] {
			rest = append(rest, qualified(n.Schema, n.Name, s.Schema))
		}
	}
	if len(rest) == 0 {
		return b.String(), stats
	}
	var names strings.Builder
	for _, name := range rest {
		if names.Len()+len(name)+2 > namesBudget {
			break
		}
		if names.Len() > 0 {
			names.WriteString(", ")
		}
		names.WriteString(name)
		stats.Named++
	}
	stats.Omitted = len(rest) - stats.Named
	b.WriteString("\nAlso in this schema, without their columns: ")
	b.WriteString(names.String())
	if stats.Omitted > 0 {
		fmt.Fprintf(&b, ", and %d more not named here", stats.Omitted)
	}
	b.WriteString(".\n")
	return b.String(), stats
}

func prioritised(s *Snapshot, question string) []Table {
	index := map[string]int{}
	for i, t := range s.Tables {
		index[t.Schema+"\x00"+t.Name] = i
	}
	rank := make([]int, len(s.Tables))
	for i := range rank {
		rank[i] = 2
	}
	names := make([]TableName, len(s.Tables))
	for i, t := range s.Tables {
		names[i] = t.TableName
	}
	for _, m := range Mentioned(question, names) {
		rank[index[m.Schema+"\x00"+m.Name]] = 0
	}
	// A named table's neighbours are what a join of it reaches: the tables
	// it references, and the tables that reference it.
	for i, t := range s.Tables {
		for _, c := range t.Columns {
			if c.References == "" {
				continue
			}
			to, ok := index[referencedKey(c.References, t.Schema)]
			if !ok {
				continue
			}
			if rank[i] == 0 && rank[to] > 1 {
				rank[to] = 1
			}
			if rank[to] == 0 && rank[i] > 1 {
				rank[i] = 1
			}
		}
	}
	out := make([]Table, 0, len(s.Tables))
	for want := 0; want <= 2; want++ {
		for i, t := range s.Tables {
			if rank[i] == want {
				out = append(out, t)
			}
		}
	}
	return out
}

// referencedKey is the table half of a reference, "schema.table(column)".
func referencedKey(ref, schema string) string {
	table, _, _ := strings.Cut(ref, "(")
	if s, t, ok := strings.Cut(table, "."); ok {
		return s + "\x00" + t
	}
	return schema + "\x00" + table
}

func qualified(schema, name, focus string) string {
	if schema == "" || schema == focus {
		return name
	}
	return schema + "." + name
}

func tableText(t Table, focus string) string {
	var b strings.Builder
	kind := strings.ToUpper(strings.TrimSpace(t.Kind))
	if kind == "" || kind == "BASE TABLE" {
		kind = "TABLE"
	}
	fmt.Fprintf(&b, "%s %s\n", kind, qualified(t.Schema, t.Name, focus))
	for _, c := range t.Columns {
		fmt.Fprintf(&b, "  %s %s", c.Name, strings.TrimSpace(c.Type))
		switch {
		case c.PrimaryKey:
			b.WriteString(" PRIMARY KEY")
		case !c.Nullable:
			b.WriteString(" NOT NULL")
		}
		if c.Unique && !c.PrimaryKey {
			b.WriteString(" UNIQUE")
		}
		if c.References != "" {
			ref := c.References
			if strings.HasPrefix(ref, focus+".") && focus != "" {
				ref = strings.TrimPrefix(ref, focus+".")
			}
			b.WriteString(" REFERENCES " + ref)
		}
		b.WriteString("\n")
	}
	return b.String()
}

// clip shortens text to a bound, saying that it did.
func clip(s string, bound int) string {
	if utf8.RuneCountInString(s) <= bound {
		return s
	}
	runes := []rune(s)
	return string(runes[:bound]) + "\n[the rest was cut]"
}
