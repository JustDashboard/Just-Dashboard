package auth

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store/storetest"
)

// A page opens with its requests all at once, and each used to write when the
// session was last seen and wait for the disk before it answered.
func TestASessionsUseIsNotedOnceAndNotWaitedFor(t *testing.T) {
	svc, user := newTestService(t, false)
	storetest.OwnHandles(t, svc.st)
	session := passwordSession(t, svc, user)
	if _, err := svc.st.DB.Exec(`UPDATE sessions SET last_seen_at = last_seen_at - 40`); err != nil {
		t.Fatal(err)
	}
	seen := func() int64 {
		t.Helper()
		var at int64
		if err := svc.st.DB.QueryRow(`SELECT last_seen_at FROM sessions`).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	before := seen()

	// Something else is writing: the answer does not wait for it.
	tx, err := svc.st.DB.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	var wg sync.WaitGroup
	started := time.Now()
	for range 8 {
		wg.Go(func() {
			if _, _, err := svc.ResolveSession(t.Context(), session.Token); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if waited := time.Since(started); waited > 3*time.Second {
		t.Fatalf("eight requests waited %s for a write", waited)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	svc.st.Settle()
	noted := seen()
	if noted <= before {
		t.Fatalf("last seen at %d, want it moved on from %d", noted, before)
	}
	// CheckSession looks and does not count as use.
	if _, err := svc.st.DB.Exec(`UPDATE sessions SET last_seen_at = last_seen_at - 40`); err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.CheckSession(t.Context(), session.Token); err != nil {
		t.Fatal(err)
	}
	svc.st.Settle()
	if got := seen(); got != noted-40 {
		t.Fatalf("a check moved last seen from %d to %d", noted-40, got)
	}
}

// The session and its account are one kept statement; what was changed about
// either must reach the very next request.
func TestAChangedAccountReachesTheNextRequest(t *testing.T) {
	svc, user := newTestService(t, false)
	session := passwordSession(t, svc, user)
	resolve := func() (*User, error) {
		_, u, err := svc.ResolveSession(t.Context(), session.Token)
		return u, err
	}
	first, err := resolve()
	if err != nil || first.Username != user.Username || first.Role != user.Role || first.DisplayName != user.DisplayName || first.CreatedAt != user.CreatedAt {
		t.Fatalf("read %+v, %v; want %+v", first, err, user)
	}
	if _, err := svc.st.DB.Exec(`UPDATE users SET role = 'readonly', display_name = 'Somebody', avatar = x'00', avatar_at = 7,
		needs_onboarding = 1, hidden_sections = '["files"]', must_change_pw = 1`); err != nil {
		t.Fatal(err)
	}
	u, err := resolve()
	if err != nil {
		t.Fatal(err)
	}
	if u.Role != RoleReadOnly || u.DisplayName != "Somebody" || u.AvatarVersion != 7 || !u.NeedsOnboarding || !u.MustChangePW || len(u.HiddenSections) != 1 {
		t.Fatalf("the change did not reach the next request: %+v", u)
	}
	if _, err := svc.st.DB.Exec(`UPDATE users SET disabled = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := resolve(); err == nil {
		t.Fatal("a disabled account's session was accepted")
	}
	if _, err := svc.st.DB.Exec(`DELETE FROM sessions`); err != nil {
		t.Fatal(err)
	}
	if _, err := resolve(); !errors.Is(err, ErrSessionInvalid) {
		t.Fatalf("an ended session: %v", err)
	}
}

// A picture is kept in the account's own row, before the columns added since,
// so a read of the table to reach them walks its pages on every request.
func TestTheAccountOfARequestIsReadFromItsIndex(t *testing.T) {
	svc, _ := newTestService(t, false)
	for name, query := range map[string]string{
		"session": resolveSessionQuery,
		"account": `SELECT ` + accountCols + ` FROM users u INDEXED BY idx_users_request WHERE u.id = ?`,
	} {
		rows, err := svc.st.DB.Query(`EXPLAIN QUERY PLAN `+query, 1)
		if err != nil {
			t.Fatal(err)
		}
		plan := ""
		for rows.Next() {
			var id, parent, unused int
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			plan += detail + "\n"
		}
		rows.Close()
		if !strings.Contains(plan, "USING COVERING INDEX idx_users_request") {
			t.Errorf("%s: plan %q", name, plan)
		}
	}
}

func TestAKeysUseIsNotedOnceInHalfAMinute(t *testing.T) {
	svc, user := newTestService(t, false)
	_, presented, err := svc.CreateAPIToken(t.Context(), user, "probe", RoleReadOnly, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	used := func() int64 {
		t.Helper()
		if _, _, _, err := svc.ResolveAPIToken(t.Context(), presented); err != nil {
			t.Fatal(err)
		}
		svc.st.Settle()
		var at int64
		if err := svc.st.DB.QueryRow(`SELECT last_used_at FROM api_tokens`).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at
	}
	first := used()
	if time.Since(time.Unix(first, 0)) > time.Minute {
		t.Fatalf("the first use was not noted: %d", first)
	}
	if _, err := svc.st.DB.Exec(`UPDATE api_tokens SET last_used_at = last_used_at - 10`); err != nil {
		t.Fatal(err)
	}
	if got := used(); got != first-10 {
		t.Fatalf("ten seconds later the use was written again: %d", got)
	}
	if _, err := svc.st.DB.Exec(`UPDATE api_tokens SET last_used_at = last_used_at - 60`); err != nil {
		t.Fatal(err)
	}
	if got := used(); got < first {
		t.Fatalf("a minute later the use was not written: %d", got)
	}
}
