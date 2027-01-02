package httpx

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
)

// revalidated answers one GET the way the feature routes do, with the tag the
// caller holds, if any.
func revalidated(h http.HandlerFunc, method string, held ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "/x", nil)
	for _, field := range held {
		if field != "" {
			r.Header.Add("If-None-Match", field)
		}
	}
	w := httptest.NewRecorder()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	RequestLogger(log)(SecurityHeaders(Revalidate(h))).ServeHTTP(w, r)
	return w
}

func TestARereadOfAnUnchangedAnswerIsA304(t *testing.T) {
	figure := 1
	read := func(w http.ResponseWriter, _ *http.Request) { JSON(w, http.StatusOK, map[string]int{"figure": figure}) }

	first := revalidated(read, http.MethodGet, "")
	tag := first.Header().Get("ETag")
	if first.Code != http.StatusOK || tag == "" || first.Body.String() != "{\"figure\":1}\n" {
		t.Fatalf("first read: %d, tag %q, %q", first.Code, tag, first.Body)
	}
	again := revalidated(read, http.MethodGet, tag)
	if again.Code != http.StatusNotModified || again.Body.Len() != 0 || again.Header().Get("ETag") != tag {
		t.Fatalf("the same answer again: %d, %q", again.Code, again.Body)
	}
	if got := again.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("a 304 says Cache-Control %q", got)
	}
	// Caddy marks the encoding on a tag it compressed the answer for.
	if w := revalidated(read, http.MethodGet, tag[:len(tag)-1]+`-gzip"`); w.Code != http.StatusNotModified {
		t.Errorf("the tag as a compressing proxy spells it: %d", w.Code)
	}

	figure = 2
	changed := revalidated(read, http.MethodGet, tag)
	if changed.Code != http.StatusOK || changed.Body.String() != "{\"figure\":2}\n" || changed.Header().Get("ETag") == tag {
		t.Fatalf("a changed answer: %d, %q", changed.Code, changed.Body)
	}
}

// "*" matches any answer at all, so it would tell a caller that holds nothing
// that nothing changed.
func TestOnlyANamedTagIsA304(t *testing.T) {
	read := func(w http.ResponseWriter, _ *http.Request) { JSON(w, http.StatusOK, []int{1}) }
	for _, held := range []string{"*", " \t* ", `"1"`, `W/""`, "  ", `"unrelated,*,opaque"`, `"other", *`} {
		if w := revalidated(read, http.MethodGet, held); w.Code != http.StatusOK || w.Body.Len() == 0 {
			t.Errorf("If-None-Match %q: %d, %q", held, w.Code, w.Body)
		}
	}
}

func TestRevalidateReadsCompleteTagsAcrossFields(t *testing.T) {
	read := func(w http.ResponseWriter, _ *http.Request) { JSON(w, http.StatusOK, []int{1}) }
	tag := revalidated(read, http.MethodGet).Header().Get("ETag")
	if w := revalidated(read, http.MethodGet, `"first,opaque"`, tag); w.Code != http.StatusNotModified {
		t.Errorf("match in the second header field: %d", w.Code)
	}
	for _, held := range []string{`"left,abc,right"`, `"abc`, `"abc"extra`, `abc`, `"abc", *`, `"abc-br-gzip"`} {
		if TagHeld(held, "abc") {
			t.Errorf("%q matched abc", held)
		}
	}
	for _, held := range []string{`*`, `"first,opaque", W/"abc"`, `"abc-zstd"`, `"abc-br"`, `"abc-gzip"`} {
		if !TagHeld(held, "abc") {
			t.Errorf("%q did not match abc", held)
		}
	}
}

func TestOnlyA200OfAReadIsTagged(t *testing.T) {
	for name, c := range map[string]struct {
		method string
		h      http.HandlerFunc
	}{
		"a refusal":  {http.MethodGet, func(w http.ResponseWriter, r *http.Request) { WriteError(w, r, ErrForbidden) }},
		"accepted":   {http.MethodGet, func(w http.ResponseWriter, _ *http.Request) { JSON(w, http.StatusAccepted, 1) }},
		"a mutation": {http.MethodPost, func(w http.ResponseWriter, _ *http.Request) { JSON(w, http.StatusOK, 1) }},
		"no body":    {http.MethodGet, func(w http.ResponseWriter, _ *http.Request) { JSON(w, http.StatusOK, nil) }},
		"a stream":   {http.MethodGet, func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("line\n")) }},
	} {
		if got := revalidated(c.h, c.method, "").Header().Get("ETag"); got != "" {
			t.Errorf("%s carries ETag %s", name, got)
		}
	}
	own := revalidated(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("ETag", `"own"`)
		JSON(w, http.StatusOK, 1)
	}, http.MethodGet, "")
	if got := own.Header().Get("ETag"); got != `"own"` {
		t.Errorf("a handler's own tag became %s", got)
	}
}

// Without RequestLogger's writer there is nobody to answer a 304 to.
func TestJSONWithoutRevalidateIsUntagged(t *testing.T) {
	w := httptest.NewRecorder()
	JSON(w, http.StatusOK, 1)
	if w.Header().Get("ETag") != "" || w.Body.String() != "1\n" {
		t.Fatalf("%v, %q", w.Header(), w.Body)
	}
}
