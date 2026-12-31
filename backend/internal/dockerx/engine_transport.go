package dockerx

import (
	"context"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/docker/docker/client"
)

// newEngineClient is the SDK client for a daemon address, with every change
// made through it reported to changed.
func newEngineClient(host string, changed func(), options ...client.Opt) (*client.Client, error) {
	// The SDK's own transport settings: it configures this one for the
	// address, and keeps the http.Client it is given.
	web := &http.Client{
		Transport:     &http.Transport{MaxIdleConns: 6, IdleConnTimeout: 30 * time.Second},
		CheckRedirect: client.CheckRedirect,
	}
	cli, err := client.NewClientWithOpts(slices.Concat([]client.Opt{client.WithHTTPClient(web), client.WithHost(host)}, options)...)
	if err != nil {
		return nil, err
	}
	web.Transport = engineTransport{next: web.Transport, changed: changed, within: readWithin}
	return cli, nil
}

// readWithin is how long the Engine has to answer a plain read in full. Such a
// read takes milliseconds, and a daemon that takes it and says nothing (one
// stuck on its storage does) held every open page's request for as long as the
// page was open.
const readWithin = time.Minute

// engineTransport is this package's one way to the Engine, so what holds for every
// request is here and no caller has to remember it: a plain read is bounded
// (readWithin), and changed is told of every request that can have changed a
// container, once the Engine has answered it, whatever it answered: a stop that
// timed out may still have stopped it.
type engineTransport struct {
	next    http.RoundTripper
	changed func()
	within  time.Duration
}

func (w engineTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if plainRead(r) {
		ctx, cancel := context.WithTimeout(r.Context(), w.within)
		resp, err := w.next.RoundTrip(r.WithContext(ctx))
		if err != nil {
			cancel()
			return nil, err
		}
		resp.Body = boundedBody{resp.Body, cancel}
		return resp, nil
	}
	if !changesNothing(r) {
		defer w.changed()
	}
	return w.next.RoundTrip(r)
}

type boundedBody struct {
	io.ReadCloser
	release context.CancelFunc
}

func (b boundedBody) Close() error {
	defer b.release()
	return b.ReadCloser.Close()
}

// enginePath is a request's path without its API version.
func enginePath(r *http.Request) []string {
	segments := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if strings.HasPrefix(segments[0], "v1.") {
		segments = segments[1:]
	}
	return segments
}

// plainRead knows the reads that ask only what the Engine has at hand: a list
// or an inspection. Everything that streams, or walks a disk to answer (sizes,
// disk usage, a container's written files), takes the time it takes.
func plainRead(r *http.Request) bool {
	path := enginePath(r)
	if r.Method != http.MethodGet || len(path) == 0 || r.URL.Query().Get("size") == "1" {
		return false
	}
	switch path[0] {
	case "containers":
		return path[len(path)-1] == "json" && len(path) <= 3
	case "networks", "volumes":
		return len(path) <= 2
	case "info", "version":
		return len(path) == 1
	}
	return false
}

// changesNothing knows the requests that leave every container as it was: a
// read, and the posts by which the Engine is asked to run something inside
// one, wait for it, or resize its terminal.
func changesNothing(r *http.Request) bool {
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		return true
	}
	if r.Method != http.MethodPost {
		return false
	}
	path := enginePath(r)
	if len(path) != 3 {
		return false
	}
	switch path[0] {
	case "exec":
		return true
	case "containers":
		return slices.Contains([]string{"exec", "attach", "resize", "wait"}, path[2])
	}
	return false
}
