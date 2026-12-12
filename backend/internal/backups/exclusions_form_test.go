package backups

import (
	"bytes"
	"encoding/json"
	"flag"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The new-backup form judges exclusions with a port of filepath.Match,
// Excluded and excludedUnder (frontend/src/components/backups/exclusions.ts),
// tested against these two files. Asking Go for every answer in them keeps
// them Go's answers and not someone's guess at what Go says.
const formExclusionCases = "../../../frontend/src/components/backups/"

// The path rows are drawn at random from a seed, so the file can be made
// again, and a run far larger than the file can be had to compare the port
// with Go on (round 2 of the 0.9.3 review compared 200,000):
//
//	go test ./internal/backups -run PathCasesAreGoAnswers -update-exclusion-paths \
//	  -exclusion-paths-rows 200000 -exclusion-paths-seed 2
//	(cd ../frontend && bun test src/components/backups/exclusions.test.js)
//
// then put the file back with -update-exclusion-paths alone (400 rows, seed
// 1) and run Prettier on it.
var (
	updateExclusionPaths = flag.Bool("update-exclusion-paths", false, "rewrite exclusions.go-paths.json from Go's answers")
	exclusionPathsRows   = flag.Int("exclusion-paths-rows", 400, "rows -update-exclusion-paths draws")
	exclusionPathsSeed   = flag.Uint64("exclusion-paths-seed", 1, "seed -update-exclusion-paths draws from")
)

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

// exclusionPathRow is one row of the path file: pattern, source, path, the
// path cleaned, whether the path is within the source, whether the cleaned
// path is excluded, whether a walk of the source passes over it, and whether
// a save refuses the pattern as one that cannot be matched.
func exclusionPathRow(pattern, source, path string) []any {
	clean := filepath.Clean(path)
	in := within(source, path)
	_, bad := filepath.Match(pattern, "")
	return []any{pattern, source, path, clean, in, Excluded(clean, []string{pattern}),
		in && excludedUnder(source, path, []string{pattern}), bad != nil}
}

// drawExclusionPaths draws rows from pieces that reach every branch of the
// matcher: stars, classes (negated, ranged, escaped, unclosed), escapes, a
// trailing backslash, letters past U+FFFF, and paths with ., .., // and a
// trailing slash, half of them under the source. A third of the patterns are
// made from the path itself, with letters turned to ? and stars added, so
// that many rows match.
func drawExclusionPaths(rows int, seed uint64) [][]any {
	r := rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15))
	pick := func(from []string) string { return from[r.IntN(len(from))] }
	good := []string{"a", "b", "x.log", "data", "log", "é", "😀", "*", "*", "?", "[a-c]", "[^b]",
		"[\\]a]", "[é-😀]", "\\*", "]", "-", "/", "*.log"}
	bad := []string{"[", "[]", "[a-]", "[-a]", "[^]", "\\"}
	segments := []string{"a", "b", "ab", "é", "😀", "x.log", "data", "log", "*", ".", "..", "", "a[b", "c\\d"}
	segmentsOf := func(n int) string {
		parts := make([]string, n)
		for i := range parts {
			parts[i] = pick(segments)
		}
		return strings.Join(parts, "/")
	}
	blur := func(name string) string {
		var out strings.Builder
		if r.IntN(3) == 0 {
			out.WriteString("*")
		}
		for _, c := range name {
			if r.IntN(4) == 0 {
				out.WriteString("?")
			} else {
				out.WriteRune(c)
			}
		}
		if r.IntN(3) == 0 {
			out.WriteString("*")
		}
		return out.String()
	}
	out := make([][]any, 0, rows)
	for len(out) < rows {
		source := "/" + segmentsOf(1+r.IntN(3))
		if r.IntN(3) == 0 {
			source += "/"
		}
		path := "/" + segmentsOf(1+r.IntN(4))
		if r.IntN(2) == 0 {
			path = source + "/" + segmentsOf(r.IntN(4))
		}
		if r.IntN(4) == 0 {
			path += "/"
		}
		var pattern strings.Builder
		if parts := strings.Split(strings.Trim(filepath.Clean(path), "/"), "/"); r.IntN(3) == 0 {
			at := r.IntN(len(parts))
			if r.IntN(3) == 0 {
				pattern.WriteString("/" + strings.Join(parts[:at], "/"))
				if at > 0 {
					pattern.WriteString("/")
				}
			}
			pattern.WriteString(blur(parts[at]))
		} else {
			if r.IntN(3) == 0 {
				pattern.WriteString("/")
			}
			for range 1 + r.IntN(4) {
				if r.IntN(10) == 0 {
					pattern.WriteString(pick(bad))
				} else {
					pattern.WriteString(pick(good))
				}
			}
		}
		out = append(out, exclusionPathRow(pattern.String(), source, path))
	}
	return out
}

func TestBackupsFormExclusionPathCasesAreGoAnswers(t *testing.T) {
	if *updateExclusionPaths {
		var body bytes.Buffer
		body.WriteString("[\n")
		for i, row := range drawExclusionPaths(*exclusionPathsRows, *exclusionPathsSeed) {
			var line bytes.Buffer
			encoder := json.NewEncoder(&line)
			encoder.SetEscapeHTML(false)
			if err := encoder.Encode(row); err != nil {
				t.Fatal(err)
			}
			body.WriteString("  " + strings.TrimSpace(line.String()))
			if i < *exclusionPathsRows-1 {
				body.WriteString(",")
			}
			body.WriteString("\n")
		}
		body.WriteString("]\n")
		if err := os.WriteFile(formExclusionCases+"exclusions.go-paths.json", body.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	raw, err := os.ReadFile(formExclusionCases + "exclusions.go-paths.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows [][]any
	if err := json.Unmarshal(raw, &rows); err != nil {
		t.Fatal(err)
	}
	if len(rows) < 300 {
		t.Fatalf("only %d rows", len(rows))
	}
	for _, row := range rows {
		if len(row) != 8 {
			t.Fatalf("a row of %d fields: %v", len(row), row)
		}
		pattern, source, path := row[0].(string), row[1].(string), row[2].(string)
		clean, in, excluded, under := row[3].(string), row[4].(bool), row[5].(bool), row[6].(bool)
		if _, err := filepath.Match(pattern, ""); (err != nil) != row[7].(bool) {
			t.Errorf("Match(%q, \"\") refused: %v, the file says %v", pattern, err != nil, row[7])
		}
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
