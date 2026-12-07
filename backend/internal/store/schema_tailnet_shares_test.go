package store

import (
	"strings"
	"testing"
)

func TestTailnetShareSchemaOnlyAddsTables(t *testing.T) {
	for _, statement := range strings.Split(sqlComment.ReplaceAllString(tailnetShareSchema, ""), ";") {
		words := strings.Fields(strings.ToUpper(statement))
		if len(words) == 0 {
			continue
		}
		if words[0] != "CREATE" || !strings.Contains(strings.Join(words, " "), " IF NOT EXISTS ") {
			t.Fatal("nonadditive migration", statement)
		}
	}
}

// The table arrives on a new install, and the database itself refuses a
// second share of one tailnet port or of one container's port.
func TestTailnetSharesReachAFreshInstallOneAPort(t *testing.T) {
	st, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	insert := `INSERT INTO tailnet_shares(port, upstream_port, follow_key, container_port, created_at, updated_at) VALUES(?, ?, ?, ?, 1, 1)`
	if _, err := st.DB.Exec(insert, 22000, 43589, "name:web", 3000); err != nil {
		t.Fatal(err)
	}
	if _, err := st.DB.Exec(insert, 22000, 43590, "name:api", 3000); err == nil {
		t.Fatal("a second share of one tailnet port was accepted")
	}
	if _, err := st.DB.Exec(insert, 22001, 43591, "name:web", 3000); err == nil {
		t.Fatal("a second share of one container's port was accepted")
	}
	if _, err := st.DB.Exec(insert, 22001, 43592, "name:web", 8080); err != nil {
		t.Fatal(err)
	}
}
