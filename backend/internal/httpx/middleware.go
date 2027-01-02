package httpx

import (
	"bufio"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"runtime/debug"
	"strings"
	"time"
)

type statusWriter struct {
	http.ResponseWriter
	status int
	bytes  int
	// Set by Revalidate: whether a 200 of JSON carries an ETag, and the one
	// the caller already holds.
	tagged bool
	held   string
	// before is run once, ahead of the first byte of the answer.
	before func()
}

// BeforeAnswer has fn run when the handler starts to answer, and not at all if
// it never does. It is for what has to be true by the time the caller can ask
// again. It reports false where w is not a request's own writer.
func BeforeAnswer(w http.ResponseWriter, fn func()) bool {
	sw := loggedWriter(w)
	if sw == nil {
		return false
	}
	sw.before = fn
	return true
}

func (w *statusWriter) answering() {
	if fn := w.before; fn != nil {
		w.before = nil
		fn()
	}
}

func (w *statusWriter) WriteHeader(code int) {
	w.answering()
	if w.status == 0 {
		w.status = code
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	w.answering()
	if w.status == 0 {
		w.status = http.StatusOK
	}
	n, err := w.ResponseWriter.Write(b)
	w.bytes += n
	return n, err
}

func (w *statusWriter) Status() int {
	if w.status == 0 {
		return http.StatusOK
	}
	return w.status
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

// Hijack forwards to the underlying writer. Without it a wrapped writer
// silently breaks every WebSocket route in the dashboard: the upgrader needs
// the raw connection, and not every version of it goes through
// http.ResponseController to ask for one.
func (w *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := w.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("response writer does not support hijacking")
	}
	return h.Hijack()
}

// Flush keeps long-lived streaming responses (log exports, archive downloads)
// from being buffered until the handler returns.
func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		if w.status == 0 {
			w.status = http.StatusOK
		}
		f.Flush()
	}
}

func Recoverer(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if rec := recover(); rec != nil {
					if rec == http.ErrAbortHandler {
						panic(rec)
					}
					id := RequestIDFrom(r.Context())
					log.Error("panic serving request",
						"method", r.Method, "path", r.URL.Path, "request", id, "panic", rec, "stack", string(debug.Stack()))
					JSON(w, http.StatusInternalServerError, map[string]any{
						"error": &APIError{Code: "internal", Message: "internal error", RequestID: id},
					})
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

func RequestLogger(log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			sw := &statusWriter{ResponseWriter: w}
			next.ServeHTTP(sw, r)
			log.Debug("request",
				"method", r.Method, "path", r.URL.Path, "status", sw.Status(),
				"bytes", sw.bytes, "dur", time.Since(start).String(), "ip", ClientIP(r),
				"request", RequestIDFrom(r.Context()))
		})
	}
}

// SecurityHeaders keeps the dashboard from being framed or sniffed. The API
// defaults to JSON and streams. The deployment preview wrapper overrides its
// own frame policy explicitly; dashboard documents remain unframeable.
func SecurityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
		h.Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

// RealIP resolves the peer address, consulting X-Forwarded-For only when the
// immediate peer is a configured trusted proxy. Without that check any client
// could spoof its way past the allowlist by setting the header itself.
func RealIP(trusted []*net.IPNet) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			peer := peerIP(r)
			resolved := peer
			if peer != nil && ipInAny(peer, trusted) {
				if len(r.Header.Values("X-Forwarded-For")) != 0 || len(r.Header.Values("X-Real-IP")) != 0 || len(r.Header.Values("Forwarded")) != 0 {
					resolved = forwardedFor(r)
					if resolved == nil {
						// ClientIP falls back to RemoteAddr without an override.
						WriteError(w, r, Err(http.StatusForbidden, "network_denied", "the proxy did not supply a valid client address"))
						return
					}
				}
			}
			if resolved != nil {
				r = r.WithContext(withIP(r.Context(), resolved.String()))
			}
			next.ServeHTTP(w, r)
		})
	}
}

// AllowlistCIDRs rejects any request whose resolved client address is outside
// the operator's allowlist. This runs before authentication so that an
// unauthenticated attacker on the open internet cannot even reach the login
// handler, let alone brute-force it.
func AllowlistCIDRs(allowed []*net.IPNet, log *slog.Logger) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			raw := ClientIP(r)
			ip := net.ParseIP(raw)
			if ip == nil || !ipInAny(ip, allowed) {
				log.Warn("blocked by network allowlist", "ip", raw, "path", r.URL.Path)
				JSON(w, http.StatusForbidden, map[string]any{
					"error": map[string]string{
						"code":    "network_denied",
						"message": "your network is not permitted to reach this dashboard",
					},
				})
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func peerIP(r *http.Request) net.IP {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	return net.ParseIP(host)
}

func forwardedFor(r *http.Request) net.IP {
	// The last element of the last field line is the proxy's observation.
	if lines := r.Header.Values("X-Forwarded-For"); len(lines) > 0 {
		line := lines[len(lines)-1]
		return net.ParseIP(strings.TrimSpace(line[strings.LastIndexByte(line, ',')+1:]))
	}
	if lines := r.Header.Values("X-Real-IP"); len(lines) > 0 {
		return net.ParseIP(strings.TrimSpace(lines[len(lines)-1]))
	}
	return nil
}

func ipInAny(ip net.IP, nets []*net.IPNet) bool {
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}
