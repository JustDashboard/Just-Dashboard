package api

import (
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/go-chi/chi/v5"
)

const readAheadPages = "../../../frontend/src/lib/read-ahead-pages.ts"

var (
	// ["/ssh/config", "system.admin"]: a read with the capability it needs.
	readAheadWithCapability = regexp.MustCompile(`\[\s*"(/[^"]*)",\s*"([a-z.]+)",?\s*\]`)
	// ["/docker/images", [ or ["/deploy/:id", PROJECT: the page the reads are for.
	readAheadPage = regexp.MustCompile(`\[\s*"/[^"]*",\s*(?:\[|[A-Z])`)
	readAheadRead = regexp.MustCompile(`"(/[^"]*)"`)
	readAheadName = regexp.MustCompile(`:[a-z]+`)
)

// The frontend asks for a page's first reads while its link is being pressed,
// for whoever is signed in (frontend/src/lib/read-ahead-pages.ts). One that
// needs a capability has to say so there: a read-only account would otherwise
// be refused something it never asked for, with an entry in the browser's
// console for every link its pointer rests on. The gates are read off the
// router's middleware chains, as routes_gates_test.go reads them, and no
// handler is called.
func TestEveryReadAskedAheadNamesTheCapabilityItNeeds(t *testing.T) {
	source, err := os.ReadFile(readAheadPages)
	if err != nil {
		t.Fatal(err)
	}
	named := map[string]auth.Capability{}
	rest := readAheadWithCapability.ReplaceAllStringFunc(string(source), func(entry string) string {
		m := readAheadWithCapability.FindStringSubmatch(entry)
		named[m[1]] = auth.Capability(m[2])
		return ""
	})
	for _, m := range readAheadRead.FindAllStringSubmatch(readAheadPage.ReplaceAllString(rest, ""), -1) {
		if was, ok := named[m[1]]; ok && was != "" {
			t.Errorf("%s is listed both with %q and without", m[1], was)
		}
		named[m[1]] = ""
	}
	if len(named) < 20 {
		t.Fatalf("only %d reads found in %s; its shape has changed under this test", len(named), readAheadPages)
	}

	router, ok := testServer(t).Routes().(chi.Routes)
	if !ok {
		t.Fatal("Routes() no longer returns something chi can walk")
	}
	needs := map[string][]auth.Capability{}
	err = chi.Walk(router, func(method, pattern string, _ http.Handler, mws ...func(http.Handler) http.Handler) error {
		if method != http.MethodGet {
			return nil
		}
		needs[pattern] = nil
		for _, mw := range mws {
			if strings.Contains(middlewareName(mw), ".RequireCapability.") {
				needs[pattern] = append(needs[pattern], probeCapability(t, pattern, mw))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for read, says := range named {
		path, _, _ := strings.Cut(read, "?")
		path = "/api/v1" + readAheadName.ReplaceAllString(path, "1")
		asks, mounted := needs[router.Find(chi.NewRouteContext(), http.MethodGet, path)]
		if !mounted {
			// An area's list is mounted with a slash and served without one too.
			asks, mounted = needs[router.Find(chi.NewRouteContext(), http.MethodGet, path+"/")]
		}
		if !mounted {
			t.Errorf("%s: no GET route answers it", read)
			continue
		}
		above := slices.DeleteFunc(asks, auth.RoleReadOnly.Can)
		switch {
		case says == "" && len(above) > 0:
			t.Errorf("%s: its route asks for %v; list it as [%q, %q]", read, above, read, above[0])
		case says != "" && !slices.Contains(above, says):
			t.Errorf("%s: is listed as needing %q, and its route asks for %v", read, says, above)
		}
	}
}
