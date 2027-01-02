package api

import (
	"net/http"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
)

// A 304 is the answer the caller would have had, so it is refused with
// everything else once the session that read it is gone or may no longer read
// it, however right the tag still is.
func TestA304IsRefusedLikeTheAnswerItStandsFor(t *testing.T) {
	s := testServer(t)
	h := s.Routes()
	admin := &client{t: t, h: h, cookie: signIn(t, s)}
	const path = "/api/v1/dashboard-users/"

	first := admin.do(http.MethodGet, path, "", nil)
	tag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || tag == "" {
		t.Fatalf("the read: %d, ETag %q: %s", first.Code, tag, first.Body)
	}
	held := map[string]string{"If-None-Match": tag}
	if w := admin.do(http.MethodGet, path, "", held); w.Code != http.StatusNotModified || w.Body.Len() != 0 {
		t.Fatalf("read again: %d %s", w.Code, w.Body)
	}
	if w := (&client{t: t, h: h}).do(http.MethodGet, path, "", held); w.Code != http.StatusUnauthorized {
		t.Fatalf("the tag without a session: %d", w.Code)
	}

	if _, err := s.Store.DB.Exec(`UPDATE users SET role = ? WHERE username = 'tester'`, string(auth.RoleReadOnly)); err != nil {
		t.Fatal(err)
	}
	if w := admin.do(http.MethodGet, path, "", held); w.Code != http.StatusForbidden {
		t.Fatalf("the tag after the role was taken away: %d %s", w.Code, w.Body)
	}
	if w := admin.do(http.MethodPost, "/api/v1/auth/logout", "", map[string]string{"X-JD-CSRF": "1"}); w.Code >= 300 {
		t.Fatalf("signing out: %d %s", w.Code, w.Body)
	}
	if w := admin.do(http.MethodGet, path, "", held); w.Code != http.StatusUnauthorized {
		t.Fatalf("the tag after signing out: %d", w.Code)
	}
}
