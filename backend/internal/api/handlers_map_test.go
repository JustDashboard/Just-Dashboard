package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
)

// mapTestRouter mounts the map's routes behind a principal the test names by
// header, so two accounts and a key can be told apart in one test.
func mapTestRouter(t *testing.T) (*Server, http.Handler) {
	t.Helper()
	s := testServer(t)
	for _, u := range []struct {
		id   int64
		role auth.Role
	}{{1, auth.RoleAdmin}, {2, auth.RoleReadOnly}} {
		if _, err := s.Store.DB.Exec(`INSERT INTO users(id, username, password_hash, role, created_at) VALUES(?, ?, 'x', ?, 1)`,
			u.id, "user"+string(rune('0'+u.id)), string(u.role)); err != nil {
			t.Fatal(err)
		}
	}
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			p := &httpx.Principal{User: &auth.User{ID: 1, Username: "user1"}, Role: auth.RoleAdmin, Kind: "session", IP: "127.0.0.1"}
			switch req.Header.Get("X-Test-As") {
			case "reader":
				p = &httpx.Principal{User: &auth.User{ID: 2, Username: "user2"}, Role: auth.RoleReadOnly, Kind: "session", IP: "127.0.0.1"}
			case "key":
				p = &httpx.Principal{User: &auth.User{ID: 1, Username: "user1"}, Role: auth.RoleAdmin, Kind: "token", TokenID: 9, IP: "127.0.0.1"}
			}
			next.ServeHTTP(w, req.WithContext(httpx.WithPrincipal(req.Context(), p)))
		})
	})
	s.mountMapRoutes(r)
	return s, r
}

func mapCall(t *testing.T, h http.Handler, method, path, as, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if as != "" {
		req.Header.Set("X-Test-As", as)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// Each account keeps its own arrangement, an API key keeps none, and a
// document the map could not read back is refused.
func TestMapLayoutIsEachAccountsOwn(t *testing.T) {
	_, h := mapTestRouter(t)
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "", ""); rec.Code != http.StatusOK ||
		!strings.Contains(rec.Body.String(), `"layout":null`) {
		t.Fatalf("an unarranged map = %d %s", rec.Code, rec.Body.String())
	}
	doc := `{"layout":{"version":1,"positions":{"server":{"x":4,"y":8}},"collapsed":["branch:jobs"]}}`
	if rec := mapCall(t, h, http.MethodPut, "/map/layout", "", doc); rec.Code != http.StatusOK ||
		!strings.Contains(rec.Body.String(), `"updatedAt"`) {
		t.Fatalf("save = %d %s", rec.Code, rec.Body.String())
	}
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "", ""); !strings.Contains(rec.Body.String(), `"branch:jobs"`) {
		t.Fatalf("read back = %s", rec.Body.String())
	}
	// Another account's map is its own, and the readonly role keeps one too.
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "reader", ""); !strings.Contains(rec.Body.String(), `"layout":null`) {
		t.Fatalf("a second account read the first one's arrangement: %s", rec.Body.String())
	}
	if rec := mapCall(t, h, http.MethodPut, "/map/layout", "reader", `{"layout":{"version":1}}`); rec.Code != http.StatusOK {
		t.Fatalf("a readonly account could not keep its arrangement: %d %s", rec.Code, rec.Body.String())
	}
	if rec := mapCall(t, h, http.MethodPut, "/map/layout", "key", doc); rec.Code != http.StatusForbidden {
		t.Errorf("an API key saved an arrangement: %d", rec.Code)
	}
	for _, bad := range []string{`{"layout":[1]}`, `{"layout":null}`, `{"layout":"x"}`, `{}`} {
		if rec := mapCall(t, h, http.MethodPut, "/map/layout", "", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("PUT %s = %d, want 400", bad, rec.Code)
		}
	}
	oversized := `{"layout":{"note":"` + strings.Repeat("x", maxMapLayoutBytes) + `"}}`
	if rec := mapCall(t, h, http.MethodPut, "/map/layout", "", oversized); rec.Code != http.StatusBadRequest {
		t.Errorf("an oversized arrangement = %d, want 400", rec.Code)
	}
	if rec := mapCall(t, h, http.MethodDelete, "/map/layout", "", ""); rec.Code != http.StatusNoContent {
		t.Fatalf("forget = %d %s", rec.Code, rec.Body.String())
	}
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "", ""); !strings.Contains(rec.Body.String(), `"layout":null`) {
		t.Fatalf("forgetting left the arrangement: %s", rec.Body.String())
	}
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "reader", ""); strings.Contains(rec.Body.String(), `"layout":null`) {
		t.Fatal("forgetting one account's arrangement took another's")
	}
}

// A canvas writes only its own board: the server map's part and the
// databases map's, written in either order and each from what that canvas
// read before the other wrote, are both kept.
func TestMapLayoutBoardWritesKeepEachOther(t *testing.T) {
	_, h := mapTestRouter(t)
	stored := func() map[string]any {
		t.Helper()
		var res struct {
			Layout map[string]any `json:"layout"`
		}
		rec := mapCall(t, h, http.MethodGet, "/map/layout", "", "")
		if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
			t.Fatalf("read back = %s", rec.Body.String())
		}
		return res.Layout
	}
	put := func(board, body string) {
		t.Helper()
		if rec := mapCall(t, h, http.MethodPut, "/map/layout?board="+board, "", body); rec.Code != http.StatusOK {
			t.Fatalf("PUT board=%s = %d %s", board, rec.Code, rec.Body.String())
		}
	}
	// The first write of an account's document is a board's.
	put("databases", `{"layout":{"version":2,"positions":{"system:db:1/db:1":{"x":1,"y":1}}}}`)
	put("server", `{"layout":{"version":2,"focus":"system:project:1"}}`)
	put("databases", `{"layout":{"version":2,"positions":{"system:db:1/db:1":{"x":2,"y":2}}}}`)
	// The server map's tab, open since before the move above, saves again.
	put("server", `{"layout":{"version":2,"focus":"system:project:2"}}`)
	doc := stored()
	if doc["focus"] != "system:project:2" {
		t.Errorf("the server map's part = %v", doc)
	}
	databases := doc["boards"].(map[string]any)["databases"].(map[string]any)
	if x := databases["positions"].(map[string]any)["system:db:1/db:1"].(map[string]any)["x"]; x != 2.0 {
		t.Errorf("the server map's save put back the databases map's older part: %v", databases)
	}
	// A third board is kept beside both, and the server map's write keeps every board.
	put("fleet", `{"layout":{"version":2}}`)
	put("server", `{"layout":{"version":2}}`)
	boards := stored()["boards"].(map[string]any)
	if _, ok := boards["fleet"]; !ok || boards["databases"] == nil {
		t.Errorf("boards after the server map's write = %v", boards)
	}
	if _, ok := stored()["focus"]; ok {
		t.Error("the server map's part was merged rather than replaced")
	}
	// The whole document, as the route always took it, replaces every part.
	if rec := mapCall(t, h, http.MethodPut, "/map/layout", "", `{"layout":{"version":2}}`); rec.Code != http.StatusOK {
		t.Fatalf("whole PUT = %d %s", rec.Code, rec.Body.String())
	}
	if _, ok := stored()["boards"]; ok {
		t.Error("a write of the whole document kept the boards it did not carry")
	}
	// Another account's document is not touched by this one's board writes.
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "reader", ""); !strings.Contains(rec.Body.String(), `"layout":null`) {
		t.Errorf("a board write reached another account: %s", rec.Body.String())
	}
}

// What a board write cannot be: a name the page never uses, the server
// map's part carrying the boards it would write over, a part that is not an
// object, or one that makes the whole document larger than the cap.
func TestMapLayoutBoardWritesRefuseWhatTheyCannotKeep(t *testing.T) {
	_, h := mapTestRouter(t)
	for _, path := range []string{"/map/layout?board=", "/map/layout?board=Databases", "/map/layout?board=a.b", "/map/layout?board=" + strings.Repeat("a", 33)} {
		if rec := mapCall(t, h, http.MethodPut, path, "", `{"layout":{"version":2}}`); rec.Code != http.StatusBadRequest {
			t.Errorf("PUT %s = %d, want 400", path, rec.Code)
		}
	}
	if rec := mapCall(t, h, http.MethodPut, "/map/layout?board=server", "", `{"layout":{"version":2,"boards":{}}}`); rec.Code != http.StatusBadRequest {
		t.Errorf("the server map's part with boards = %d, want 400", rec.Code)
	}
	for _, bad := range []string{`{"layout":[1]}`, `{"layout":null}`, `{}`} {
		if rec := mapCall(t, h, http.MethodPut, "/map/layout?board=databases", "", bad); rec.Code != http.StatusBadRequest {
			t.Errorf("PUT board=databases %s = %d, want 400", bad, rec.Code)
		}
	}
	half := `{"layout":{"note":"` + strings.Repeat("x", maxMapLayoutBytes/2+16) + `"}}`
	if rec := mapCall(t, h, http.MethodPut, "/map/layout?board=server", "", half); rec.Code != http.StatusOK {
		t.Fatalf("half the cap = %d %s", rec.Code, rec.Body.String())
	}
	if rec := mapCall(t, h, http.MethodPut, "/map/layout?board=databases", "", half); rec.Code != http.StatusBadRequest {
		t.Errorf("a board that takes the whole document over the cap = %d, want 400", rec.Code)
	}
	// Refused, it wrote nothing.
	if rec := mapCall(t, h, http.MethodGet, "/map/layout", "", ""); strings.Contains(rec.Body.String(), `"boards"`) {
		t.Error("a refused board write was kept")
	}
	// A stored document that is not an object is taken as empty, not as a failure.
	s, h := mapTestRouter(t)
	if _, err := s.Store.DB.Exec(`INSERT INTO map_layouts(user_id, layout, updated_at) VALUES(1, '[1]', 1)`); err != nil {
		t.Fatal(err)
	}
	if rec := mapCall(t, h, http.MethodPut, "/map/layout?board=databases", "", `{"layout":{"version":2}}`); rec.Code != http.StatusOK ||
		!strings.Contains(rec.Body.String(), `"boards":{"databases":{"version":2}}`) {
		t.Errorf("a board written over a document that is not an object = %d %s", rec.Code, rec.Body.String())
	}
}

// Board writes of the same account arriving together are applied one after
// the other, so none is lost to another that read the document before it
// landed.
func TestMapLayoutBoardWritesTogetherAreAllKept(t *testing.T) {
	_, h := mapTestRouter(t)
	const n = 12
	var wg sync.WaitGroup
	for i := range n {
		wg.Add(1)
		go func() {
			defer wg.Done()
			body := fmt.Sprintf(`{"layout":{"version":2,"focus":"%d"}}`, i)
			if rec := mapCall(t, h, http.MethodPut, fmt.Sprintf("/map/layout?board=b%d", i), "", body); rec.Code != http.StatusOK {
				t.Errorf("board b%d = %d %s", i, rec.Code, rec.Body.String())
			}
		}()
	}
	wg.Wait()
	var res struct {
		Layout struct {
			Boards map[string]json.RawMessage `json:"boards"`
		} `json:"layout"`
	}
	rec := mapCall(t, h, http.MethodGet, "/map/layout", "", "")
	if err := json.Unmarshal(rec.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if len(res.Layout.Boards) != n {
		t.Errorf("kept %d of %d boards written together: %s", len(res.Layout.Boards), n, rec.Body.String())
	}
}

// A merge patch changes only what it names in the board it names: a place
// set, a place removed by null, every number it did not touch kept exactly
// as written, and the other boards as they were.
func TestMapLayoutPatchChangesOnlyWhatItNames(t *testing.T) {
	_, h := mapTestRouter(t)
	read := func() string {
		t.Helper()
		return mapCall(t, h, http.MethodGet, "/map/layout", "", "").Body.String()
	}
	call := func(method, path, body string, want int) string {
		t.Helper()
		rec := mapCall(t, h, method, path, "", body)
		if rec.Code != want {
			t.Fatalf("%s %s %s = %d %s", method, path, body, rec.Code, rec.Body.String())
		}
		return rec.Body.String()
	}
	call(http.MethodPut, "/map/layout?board=server", `{"layout":{"version":2,"positions":{"a":{"x":0.1234567890123,"y":1},"b":{"x":2,"y":2}},"focus":"s"}}`, http.StatusOK)
	call(http.MethodPut, "/map/layout?board=databases", `{"layout":{"version":2,"positions":{"d":{"x":5,"y":5}}}}`, http.StatusOK)

	call(http.MethodPatch, "/map/layout?board=server", `{"patch":{"positions":{"b":{"x":3},"c":{"x":4,"y":4}},"focus":null}}`, http.StatusOK)
	doc := read()
	for _, want := range []string{`"a":{"x":0.1234567890123,"y":1}`, `"b":{"x":3,"y":2}`, `"c":{"x":4,"y":4}`, `"databases":{"version":2,"positions":{"d":{"x":5,"y":5}}}`} {
		if !strings.Contains(doc, want) {
			t.Errorf("after the server map's patch, %s is missing from %s", want, doc)
		}
	}
	if strings.Contains(doc, `"focus"`) {
		t.Errorf("a member set to null was kept: %s", doc)
	}

	// The databases map's patch, on a part never written, makes it from nothing.
	call(http.MethodPatch, "/map/layout?board=fleet", `{"patch":{"version":2,"frames":{"f":{"x":1,"y":1}}}}`, http.StatusOK)
	call(http.MethodPatch, "/map/layout?board=databases", `{"patch":{"positions":{"d":null}}}`, http.StatusOK)
	doc = read()
	if !strings.Contains(doc, `"fleet":{"frames":{"f":{"x":1,"y":1}},"version":2}`) || !strings.Contains(doc, `"databases":{"positions":{},"version":2}`) {
		t.Errorf("boards after their patches = %s", doc)
	}
	if !strings.Contains(doc, `"b":{"x":3,"y":2}`) {
		t.Errorf("a board's patch changed the server map's part: %s", doc)
	}

	// Without a board, the patch is the whole document's.
	call(http.MethodPatch, "/map/layout", `{"patch":{"boards":{"fleet":null},"version":3}}`, http.StatusOK)
	doc = read()
	if strings.Contains(doc, `"fleet"`) || !strings.Contains(doc, `"version":3`) || !strings.Contains(doc, `"databases"`) {
		t.Errorf("after a whole-document patch = %s", doc)
	}

	// What a patch cannot be.
	call(http.MethodPatch, "/map/layout?board=server", `{"patch":{"boards":null}}`, http.StatusBadRequest)
	call(http.MethodPatch, "/map/layout?board=Bad", `{"patch":{}}`, http.StatusBadRequest)
	for _, bad := range []string{`{"patch":[1]}`, `{"patch":null}`, `{"patch":"x"}`, `{}`} {
		call(http.MethodPatch, "/map/layout?board=databases", bad, http.StatusBadRequest)
	}
	huge := `{"patch":{"note":"` + strings.Repeat("x", maxMapLayoutBytes) + `"}}`
	call(http.MethodPatch, "/map/layout?board=databases", huge, http.StatusBadRequest)
	half := `{"patch":{"note":"` + strings.Repeat("x", maxMapLayoutBytes/2+16) + `"}}`
	call(http.MethodPatch, "/map/layout?board=databases", half, http.StatusOK)
	call(http.MethodPatch, "/map/layout?board=server", half, http.StatusBadRequest)
	var res struct {
		Layout map[string]json.RawMessage `json:"layout"`
	}
	if err := json.Unmarshal([]byte(read()), &res); err != nil {
		t.Fatal(err)
	}
	if _, ok := res.Layout["note"]; ok {
		t.Error("a patch refused for the size it made the document was kept")
	}
	// An API key keeps no arrangement, by patch either.
	if rec := mapCall(t, h, http.MethodPatch, "/map/layout?board=server", "key", `{"patch":{}}`); rec.Code != http.StatusForbidden {
		t.Errorf("an API key patched an arrangement: %d", rec.Code)
	}
}

func TestMergeMapPatchFollowsTheRFC(t *testing.T) {
	// RFC 7396, appendix A.
	for _, c := range []struct{ target, patch, want string }{
		{`{"a":"b"}`, `{"a":"c"}`, `{"a":"c"}`},
		{`{"a":"b"}`, `{"b":"c"}`, `{"a":"b","b":"c"}`},
		{`{"a":"b"}`, `{"a":null}`, `{}`},
		{`{"a":"b","b":"c"}`, `{"a":null}`, `{"b":"c"}`},
		{`{"a":["b"]}`, `{"a":"c"}`, `{"a":"c"}`},
		{`{"a":"c"}`, `{"a":["b"]}`, `{"a":["b"]}`},
		{`{"a":{"b":"c"}}`, `{"a":{"b":"d","c":null}}`, `{"a":{"b":"d"}}`},
		{`{"a":[{"b":"c"}]}`, `{"a":[1]}`, `{"a":[1]}`},
		{`["a","b"]`, `["c","d"]`, `["c","d"]`},
		{`{"a":"b"}`, `["c"]`, `["c"]`},
		{`{"e":null}`, `{"a":1}`, `{"a":1,"e":null}`},
		{`[1,2]`, `{"a":"b","c":null}`, `{"a":"b"}`},
		{`{}`, `{"a":{"bb":{"ccc":null}}}`, `{"a":{"bb":{}}}`},
	} {
		got, err := marshalMapValue(mergeMapPatch(decodeMapValue([]byte(c.target)), decodeMapValue([]byte(c.patch))))
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != c.want {
			t.Errorf("%s patched by %s = %s, want %s", c.target, c.patch, got, c.want)
		}
	}
}

// The map answers on a server with none of its modules running — the test
// server has no Docker, nginx or systemd — every kind it cannot read saying
// so rather than drawing nothing.
func TestServerMapAnswersWhereNothingIsRunning(t *testing.T) {
	_, h := mapTestRouter(t)
	bareHostForTest(t)
	rec := mapCall(t, h, http.MethodGet, "/map/", "", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("map = %d %s", rec.Code, rec.Body.String())
	}
	var m struct {
		Kinds []mapKind `json:"kinds"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if len(m.Kinds) == 0 {
		t.Fatal("the map sent no kinds")
	}
	for _, k := range m.Kinds {
		if k.State == "read" && k.Items == nil {
			t.Errorf("%s was read and sent a null list", k.Key)
		}
		if k.State == "unread" && k.Reason == "" {
			t.Errorf("%s is unread and does not say why", k.Key)
		}
	}
	reader := mapCall(t, h, http.MethodGet, "/map/", "reader", "")
	if strings.Contains(reader.Body.String(), `"key":"accounts"`) {
		t.Error("a readonly account was sent the dashboard's accounts")
	}
}
