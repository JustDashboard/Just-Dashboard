package httpx

import (
	"bytes"
	"encoding/json"
	"hash/maphash"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// Most of what a page asks again every few seconds has not changed since it
// asked last. Revalidate lets such a read be answered "what you hold is still
// right" (304, no body) instead of the whole answer once more, which spares
// the sending, the parsing and the drawing of it.
//
// It is not a cache: nothing is kept here and nothing is answered early. The
// allowlist, the session, the capability and the rate limit have all been
// asked by the time a handler runs, the handler reads what it always read, and
// only then is the body it wrote compared with the one the caller names. A
// caller is told "unchanged" of exactly the bytes they would have been sent,
// so the answer holds nothing another account, or a permission since taken
// away, could have left behind. The answers keep Cache-Control: no-store:
// what a page holds, it holds in its own memory.
//
// It goes inside the authentication middleware. Only what JSON writes with a
// 200 is tagged; streams, downloads and upgraded connections never pass here.
func Revalidate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			if sw := loggedWriter(w); sw != nil {
				sw.tagged, sw.held = true, strings.Trim(strings.Join(r.Header.Values("If-None-Match"), ","), " \t")
			}
		}
		next.ServeHTTP(w, r)
	})
}

// loggedWriter is the statusWriter RequestLogger put around every request, and
// nil where a handler is called without it (a test, an MCP tool's inner
// request), which then answers as if nobody had asked.
func loggedWriter(w http.ResponseWriter) *statusWriter {
	for {
		switch at := w.(type) {
		case *statusWriter:
			return at
		case interface{ Unwrap() http.ResponseWriter }:
			w = at.Unwrap()
		default:
			return nil
		}
	}
}

// bodyTagSeed is this process's own, so a tag says nothing about a body to
// somebody who does not hold it, and none outlives a restart.
var bodyTagSeed = maphash.MakeSeed()

// bodyTag is weak ("equivalent", not "the same bytes on the wire") because the
// proxy in front compresses the answer and would otherwise rewrite the tag.
func bodyTag(body []byte) string {
	return `W/"` + strconv.FormatUint(maphash.Bytes(bodyTagSeed, body), 36) + `"`
}

// TagHeld reports whether an If-None-Match header names tag, written without
// its quotes. A proxy that compresses an answer rewrites the tag on the way
// out (nginx makes it weak, W/"…"; Caddy appends the encoding, "…-gzip") and
// not every one undoes that on the way back in, so both spellings are read as
// the tag they came from.
func TagHeld(header, tag string) bool {
	header = strings.Trim(header, " \t")
	if header == "*" {
		return true
	}
	// Commas and backslashes are ordinary bytes inside an opaque tag.
	// Read through its closing quote before looking for a separator.
	matched := false
	for header != "" {
		header = strings.TrimLeft(header, " \t,")
		if header == "" {
			break
		}
		quoted, ok := strings.CutPrefix(strings.TrimPrefix(header, "W/"), `"`)
		if !ok {
			return false
		}
		candidate, rest, ok := strings.Cut(quoted, `"`)
		if !ok {
			return false
		}
		header = strings.TrimLeft(rest, " \t")
		if header != "" && header[0] != ',' {
			return false
		}
		if candidate == tag || strings.TrimSuffix(candidate, "-gzip") == tag ||
			strings.TrimSuffix(candidate, "-zstd") == tag || strings.TrimSuffix(candidate, "-br") == tag {
			matched = true
		}
	}
	return matched && tag != ""
}

// bodies holds the buffers answers are encoded into. One that grew past what
// an ordinary answer needs is left to the collector instead of being kept.
var bodies = sync.Pool{New: func() any { return new(bytes.Buffer) }}

const keptBodyBuffer = 256 << 10

// writeTagged is JSON for a read that may be answered with a 304. The body is
// encoded before the status is sent, because the status depends on it.
func (w *statusWriter) writeTagged(to http.ResponseWriter, v any) {
	buf := bodies.Get().(*bytes.Buffer)
	buf.Reset()
	defer func() {
		if buf.Cap() <= keptBodyBuffer {
			bodies.Put(buf)
		}
	}()
	if err := json.NewEncoder(buf).Encode(v); err != nil {
		// What JSON does with one: the status it was asked for and no body.
		slog.Error("write json response", "err", err)
		to.WriteHeader(http.StatusOK)
		return
	}
	tag := bodyTag(buf.Bytes())
	to.Header().Set("ETag", tag)
	if w.held != "" && w.held != "*" && TagHeld(w.held, strings.Trim(tag[2:], `"`)) {
		to.Header().Del("Content-Type")
		to.WriteHeader(http.StatusNotModified)
		return
	}
	to.WriteHeader(http.StatusOK)
	if _, err := to.Write(buf.Bytes()); err != nil {
		slog.Debug("send json response", "err", err)
	}
}
