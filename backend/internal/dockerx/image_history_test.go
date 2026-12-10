package dockerx

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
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
		if got := cleanHistoryLine(tc.in, defaultHistoryShell); got != tc.want {
			t.Errorf("cleanHistoryLine(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// A build argument with a credential's name is withheld below an
// administrator wherever the history line puts it.
func TestABuildArgumentInAHistoryLineIsWithheld(t *testing.T) {
	d := &ImageDetail{Layers: []ImageLayer{{CreatedBy: cleanHistoryLine("|1 DB_PASSWORD=s3cret-arg /bin/sh -c ./migrate", defaultHistoryShell)}}}
	WithholdImageDetail(d)
	if strings.Contains(d.Layers[0].CreatedBy, "s3cret-arg") {
		t.Fatalf("history line kept the argument: %q", d.Layers[0].CreatedBy)
	}
	if !strings.HasPrefix(d.Layers[0].CreatedBy, "RUN |1 DB_PASSWORD=") || !strings.HasSuffix(d.Layers[0].CreatedBy, "./migrate") {
		t.Fatalf("history line = %q", d.Layers[0].CreatedBy)
	}
}

// A classic build under a SHELL step, as `docker history --no-trunc` printed
// it (Docker 29, DOCKER_BUILDKIT=0, `SHELL ["/bin/sh","-o","errexit","-c"]`),
// newest first: the metadata lines carry the shell in force as their wrapper,
// the SHELL step's own the shell it sets, and a RUN with no build arguments
// is that shell and its command.
func TestAClassicHistoryUnderASetShellReadsAsItsInstructions(t *testing.T) {
	got := cleanHistoryLines([]string{
		"/bin/sh -o errexit -c #(nop)  ONBUILD RUN ./configure --password s3cret-onbuild",
		"/bin/sh -o errexit -c echo plain",
		"|2 DB_PASSWORD=s3cret-arg NOTE=two words /bin/sh -o errexit -c echo custom-shell > /c",
		"/bin/sh -o errexit -c #(nop)  SHELL [/bin/sh -o errexit -c]",
		"|2 DB_PASSWORD=s3cret-arg NOTE=two words true",
		"/bin/sh -c echo shell-form > /a",
		"/bin/sh -c #(nop)  ENV API_TOKEN=s3cret-env PLAIN=yes",
	})
	want := []string{
		"ONBUILD RUN ./configure --password s3cret-onbuild",
		"RUN echo plain",
		"RUN |2 DB_PASSWORD=s3cret-arg NOTE=two words /bin/sh -o errexit -c echo custom-shell > /c",
		"SHELL [/bin/sh -o errexit -c]",
		"RUN |2 DB_PASSWORD=s3cret-arg NOTE=two words true",
		"RUN echo shell-form > /a",
		"ENV API_TOKEN=s3cret-env PLAIN=yes",
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("line %d = %q, want %q", i, got[i], want[i])
		}
	}
}

// A builder records ENV, ARG, LABEL and a RUN's build arguments with their
// values unquoted (these lines are BuildKit's and the classic builder's, as
// `docker history --no-trunc` printed them on Docker 29). A credential's
// value is withheld whole, to the next assignment or the shell, not just its
// first word; in exec form a RUN's last argument is one word, as the page
// reads it.
func TestAHistoryLinesCredentialIsWithheldWhole(t *testing.T) {
	layers := []ImageLayer{
		{CreatedBy: "RUN |2 DB_PASSWORD=s3cret one NOTE=two words /bin/sh -o errexit -c echo --password s3cret-flag > /c # buildkit"},
		{CreatedBy: "SHELL [/bin/sh -o errexit -c]"},
		{CreatedBy: "RUN |2 NOTE=two words SECRET_PHRASE=s3cret-last true # buildkit"},
		{CreatedBy: "RUN |2 DB_PASSWORD=s3cret two NOTE=two words /bin/sh -c echo shell-form > /a # buildkit"},
		{CreatedBy: "LABEL app.webhook.secret=s3cret label value plain=yes"},
		{CreatedBy: "ENV SECRET_PHRASE=s3cret horse battery OTHER=kept words"},
		{CreatedBy: "ENV DATABASE_URL=postgres://u:s3cret-url@db/app"},
		{CreatedBy: "ARG NPM_TOKEN=s3cret-npm"},
		{CreatedBy: "ARG NPM_TOKEN"},
	}
	d := &ImageDetail{Layers: layers}
	WithholdImageDetail(d)
	want := []string{
		"RUN |2 DB_PASSWORD=" + RedactedEnvValue + " NOTE=two words /bin/sh -o errexit -c echo --password " + RedactedEnvValue + " > /c # buildkit",
		"SHELL [/bin/sh -o errexit -c]",
		"RUN |2 NOTE=two words SECRET_PHRASE=" + RedactedEnvValue + " true # buildkit",
		"RUN |2 DB_PASSWORD=" + RedactedEnvValue + " NOTE=two words /bin/sh -c echo shell-form > /a # buildkit",
		"LABEL app.webhook.secret=" + RedactedEnvValue + " plain=yes",
		"ENV SECRET_PHRASE=" + RedactedEnvValue + " OTHER=kept words",
		"ENV DATABASE_URL=" + RedactedEnvValue,
		"ARG NPM_TOKEN=" + RedactedEnvValue,
		"ARG NPM_TOKEN",
	}
	for i := range want {
		if got := d.Layers[i].CreatedBy; got != want[i] {
			t.Errorf("layer %d = %q, want %q", i, got, want[i])
		}
		if strings.Contains(d.Layers[i].CreatedBy, "s3cret") || strings.Contains(d.Layers[i].CreatedBy, "horse") {
			t.Errorf("layer %d kept a credential: %q", i, d.Layers[i].CreatedBy)
		}
	}
	if layers[5].CreatedBy != "ENV SECRET_PHRASE=s3cret horse battery OTHER=kept words" {
		t.Fatalf("the layers given were written to: %q", layers[5].CreatedBy)
	}
}

// Withholding a history line is linear in its length, however its
// assignments are built: a build argument's value is whatever the build was
// given.
func TestWithholdingAHistoryLineIsLinear(t *testing.T) {
	const size = 1 << 19
	for _, body := range []string{
		strings.Repeat(" A", size/2),
		strings.Repeat(" A=", size/3),
		strings.Repeat(" PASSWORD=x", size/11),
		strings.Repeat(" a.b-c", size/6),
		strings.Repeat(" /bin/sh", size/8),
	} {
		start := time.Now()
		for _, line := range []string{"ENV" + body, "LABEL" + body, "RUN |999999" + body, "RUN |2" + body + " /bin/sh -c x"} {
			withholdHistory([]ImageLayer{{CreatedBy: line}, {CreatedBy: "SHELL [/bin/bash -c]"}})
		}
		if took := time.Since(start); took > 5*time.Second {
			t.Errorf("a %d-byte line (%q…) took %v", len(body), body[:12], took)
		}
	}
}

// An ONBUILD trigger is kept as the Dockerfile wrote it (these are the
// triggers `docker image inspect` printed on Docker 29): a credential is
// withheld whole, quoted, escaped or in ENV's old form, and any other trigger
// is read as a command line.
func TestABuildTriggersCredentialIsWithheldWhole(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{`ENV SECRET_PHRASE="correct horse battery"`, `ENV SECRET_PHRASE=` + RedactedEnvValue},
		{`ENV SECRET_PHRASE=correct\ horse\ battery OTHER=1`, `ENV SECRET_PHRASE=` + RedactedEnvValue + ` OTHER=1`},
		{`ENV OLD_PASSWORD old style secret`, `ENV OLD_PASSWORD ` + RedactedEnvValue},
		{`ENV OLD_NAME old style value`, `ENV OLD_NAME old style value`},
		{`ARG NPM_TOKEN=npm_onbuild_abc`, `ARG NPM_TOKEN=` + RedactedEnvValue},
		{`ARG NPM_TOKEN`, `ARG NPM_TOKEN`},
		{`LABEL "app.webhook.secret"='s3cret label value' plain=yes`, `LABEL "app.webhook.secret"=` + RedactedEnvValue + ` plain=yes`},
		{`LABEL org.opencontainers.image.authors="A Person"`, `LABEL org.opencontainers.image.authors="A Person"`},
		{`env DATABASE_URL=postgres://u:pw@db/app`, `env DATABASE_URL=` + RedactedEnvValue},
		{`RUN curl -u admin:hunter2 https://example.com`, `RUN curl -u admin:` + RedactedEnvValue + ` https://example.com`},
		{`COPY . /app`, `COPY . /app`},
	} {
		if got := MaskBuildTrigger(tc.in); got != tc.want {
			t.Errorf("MaskBuildTrigger(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	// Reading one is linear in its length, however its quotes are laid.
	const size = 1 << 19
	for _, body := range []string{
		strings.Repeat(`A="`, size/3),
		strings.Repeat(`\ `, size/2),
		strings.Repeat(`PASSWORD=x `, size/11),
		strings.Repeat(`'a b`, size/4),
	} {
		start := time.Now()
		MaskBuildTrigger("ENV " + body)
		MaskBuildTrigger("LABEL " + body)
		if took := time.Since(start); took > 5*time.Second {
			t.Errorf("a %d-byte trigger (%q…) took %v", len(body), body[:12], took)
		}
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
