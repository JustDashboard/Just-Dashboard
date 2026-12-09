package dockerx

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
)

// Every way a builder records an instruction reads as the instruction: the
// classic builder's `#(nop)` metadata and `/bin/sh -c` RUN, its RUN with
// build arguments in scope (count and arguments first, no `/bin/sh -c` in
// front), and BuildKit's lines, which already carry their verb.
func TestAHistoryLineReadsAsItsInstruction(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"/bin/sh -c #(nop)  ENV NGINX_VERSION=1.27.2", "ENV NGINX_VERSION=1.27.2"},
		{"/bin/sh -c #(nop) ADD file:abc in / ", "ADD file:abc in /"},
		{"/bin/sh -c apk add --no-cache curl", "RUN apk add --no-cache curl"},
		{"|2 VERSION=1.2 TARGETARCH=amd64 /bin/sh -c apk add nginx=${VERSION}", "RUN |2 VERSION=1.2 TARGETARCH=amd64 /bin/sh -c apk add nginx=${VERSION}"},
		{"RUN |1 VERSION=1.2 /bin/sh -c make # buildkit", "RUN |1 VERSION=1.2 /bin/sh -c make # buildkit"},
		{"COPY . /app # buildkit", "COPY . /app # buildkit"},
		{"  ", ""},
	} {
		if got := cleanHistoryLine(tc.in); got != tc.want {
			t.Errorf("cleanHistoryLine(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// A build argument with a credential's name is withheld below an
// administrator wherever the history line puts it.
func TestABuildArgumentInAHistoryLineIsWithheld(t *testing.T) {
	d := &ImageDetail{Layers: []ImageLayer{{CreatedBy: cleanHistoryLine("|1 DB_PASSWORD=s3cret-arg /bin/sh -c ./migrate")}}}
	WithholdImageDetail(d)
	if strings.Contains(d.Layers[0].CreatedBy, "s3cret-arg") {
		t.Fatalf("history line kept the argument: %q", d.Layers[0].CreatedBy)
	}
	if !strings.HasPrefix(d.Layers[0].CreatedBy, "RUN |1 DB_PASSWORD=") || !strings.HasSuffix(d.Layers[0].CreatedBy, "./migrate") {
		t.Fatalf("history line = %q", d.Layers[0].CreatedBy)
	}
}

// A history Docker could not read is said as the error it was, not as an
// image that kept none; and a container listed without an image id is not
// counted among any image's users.
func TestAnImageDetailSaysWhyItHasNoHistoryAndCountsOnlyItsOwnUsers(t *testing.T) {
	c := cacheTestClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch path := strings.TrimPrefix(r.URL.Path, "/v1.47"); path {
		case "/images/sha256:abc/json":
			fmt.Fprint(w, `{"Id":"sha256:abc","RepoTags":["example/app:1"],"RepoDigests":["example/app@sha256:def"],"Config":{}}`)
		case "/images/sha256:abc/history":
			w.WriteHeader(http.StatusInternalServerError)
			fmt.Fprint(w, `{"message":"layer store is busy"}`)
		case "/containers/json":
			fmt.Fprint(w, `[{"Id":"web","Names":["/web"],"ImageID":"sha256:abc","State":"running"},
				{"Id":"odd","Names":["/odd"],"ImageID":"","State":"exited"},
				{"Id":"other","Names":["/other"],"ImageID":"sha256:fff","State":"running"}]`)
		default:
			t.Errorf("unexpected request: %s", path)
			w.WriteHeader(http.StatusNotFound)
		}
	})
	d, err := c.InspectImage(cacheTestContext(t), "sha256:abc")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(d.HistoryError, "layer store is busy") || len(d.Layers) != 0 {
		t.Fatalf("history = %+v, error %q", d.Layers, d.HistoryError)
	}
	if len(d.UsedBy) != 1 || d.UsedBy[0].ID != "web" {
		t.Fatalf("used by = %+v", d.UsedBy)
	}
}
