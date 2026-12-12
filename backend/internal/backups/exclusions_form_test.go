package backups

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// The new-backup form judges exclusions with a port of filepath.Match,
// Excluded and excludedUnder (frontend/src/components/backups/exclusions.ts),
// tested against these two files. Asking Go for every answer in them keeps
// them Go's answers and not someone's guess at what Go says.
const formExclusionCases = "../../../frontend/src/components/backups/"

func TestBackupsFormExclusionMatchCasesAreGoAnswers(t *testing.T) {
	raw, err := os.ReadFile(formExclusionCases + "exclusions.go-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		P    string `json:"p"`
		N    string `json:"n"`
		Want *bool  `json:"want"`
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases) < 500 {
		t.Fatalf("only %d cases", len(cases))
	}
	for _, c := range cases {
		ok, err := filepath.Match(c.P, c.N)
		switch {
		case c.Want == nil && err == nil:
			t.Errorf("Match(%q, %q) = %v, the file says a bad pattern", c.P, c.N, ok)
		case c.Want != nil && err != nil:
			t.Errorf("Match(%q, %q) is a bad pattern, the file says %v", c.P, c.N, *c.Want)
		case c.Want != nil && ok != *c.Want:
			t.Errorf("Match(%q, %q) = %v, the file says %v", c.P, c.N, ok, *c.Want)
		}
	}
}

func TestBackupsFormExclusionPathCasesAreGoAnswers(t *testing.T) {
	raw, err := os.ReadFile(formExclusionCases + "exclusions.go-paths.json")
	if err != nil {
		t.Fatal(err)
	}
	// Each row: pattern, source, path, the path cleaned, whether the path is
	// within the source, whether the cleaned path is excluded, and whether a
	// walk of the source passes over it.
	var rows [][]any
	if err := json.Unmarshal(raw, &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows) < 300 {
		t.Fatalf("only %d rows", len(rows))
	}
	for _, row := range rows {
		pattern, source, path := row[0].(string), row[1].(string), row[2].(string)
		clean, in, excluded, under := row[3].(string), row[4].(bool), row[5].(bool), row[6].(bool)
		if got := filepath.Clean(path); got != clean {
			t.Errorf("Clean(%q) = %q, the file says %q", path, got, clean)
		}
		if got := within(source, path); got != in {
			t.Errorf("within(%q, %q) = %v, the file says %v", source, path, got, in)
		}
		if got := Excluded(clean, []string{pattern}); got != excluded {
			t.Errorf("Excluded(%q, %q) = %v, the file says %v", clean, pattern, got, excluded)
		}
		if got := in && excludedUnder(source, path, []string{pattern}); got != under {
			t.Errorf("excludedUnder(%q, %q, %q) = %v, the file says %v", source, path, pattern, got, under)
		}
	}
}
