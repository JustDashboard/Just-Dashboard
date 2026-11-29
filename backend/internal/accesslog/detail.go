package accesslog

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Everything the proxy wrote about one request.
//
// An Entry is what can be kept by the hundred thousand: what the rows, the
// filters and the readings need. The proxy writes far more per request — every
// header both ways, the TLS handshake, the peer that connected — and holding
// that for every request would multiply the memory and the history by ten for
// something read one request at a time. So it is not kept: the one line is
// found again in the ingress's files when a person opens the request
// (lookup.go) and parsed here, for as long as the files still hold it.

// Header is one header as the proxy recorded it.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value"`
	// Hidden says the value was a credential and has been withheld.
	Hidden bool `json:"hidden,omitempty"`
}

// TLSDetail is the handshake of the connection that carried a request.
type TLSDetail struct {
	Version    string `json:"version,omitempty"`
	Cipher     string `json:"cipher,omitempty"`
	ALPN       string `json:"alpn,omitempty"`
	ServerName string `json:"serverName,omitempty"`
	Resumed    bool   `json:"resumed"`
}

// Detail is the part of a request's log line an Entry does not carry.
type Detail struct {
	// PeerIP and PeerPort are the connection's other end, which behind a CDN
	// or another proxy is not the client the entry names.
	PeerIP   string     `json:"peerIp,omitempty"`
	PeerPort string     `json:"peerPort,omitempty"`
	TLS      *TLSDetail `json:"tls,omitempty"`
	// RequestHeaders and ResponseHeaders are every header the proxy recorded,
	// by name; a credential's value is withheld.
	RequestHeaders  []Header `json:"requestHeaders,omitempty"`
	ResponseHeaders []Header `json:"responseHeaders,omitempty"`
	// BytesRead is the size of the request body the proxy read.
	BytesRead *int64 `json:"bytesRead,omitempty"`
	// RemoteUser is the name an HTTP sign-in answered with.
	RemoteUser string `json:"remoteUser,omitempty"`
	// UpstreamTime is how long the application took, in seconds as nginx
	// writes it: one figure per server tried.
	UpstreamTime string `json:"upstreamTime,omitempty"`
	// CacheStatus is the proxy cache's verdict: HIT, MISS, BYPASS.
	CacheStatus string `json:"cacheStatus,omitempty"`
	// Raw is the line itself, with the same values withheld.
	Raw string `json:"raw"`
}

const (
	hidden = "hidden"
	// valueCap bounds one header value: a token-sized cookie is withheld
	// anyway, and nothing a person reads in a column is longer.
	valueCap = 4096
)

// credentialRe names the headers whose value is a secret or stands in for one.
// It errs towards hiding: a header called Something-Key that held nothing
// secret costs a reader one value, and the other mistake costs a credential.
var credentialRe = regexp.MustCompile(`(?i)(auth|cookie|token|secret|passw|api[-_]?key|[-_]key($|[-_])|session|signature|[-_]sig$|credential|assertion|jwt|csrf|xsrf|private|client-cert|hmac|dpop|^key$)`)

// plainNames match credentialRe and hold no credential.
var plainNames = map[string]bool{
	"www-authenticate":                 true,
	"proxy-authenticate":               true,
	"access-control-allow-credentials": true,
}

// secretParamRe names the query parameters of a redirect whose value signs
// somebody in.
var secretParamRe = regexp.MustCompile(`(?i)(token|code|key|secret|passw|sig|auth|session|state|ticket|jwt|credential)`)

// ParseDetail reads what Parse leaves behind, from the same line.
func ParseDetail(line string) (Detail, bool) {
	line = strings.TrimSpace(line)
	if line == "" {
		return Detail{}, false
	}
	if line[0] == '{' {
		return caddyDetail(line)
	}
	return combinedDetail(line)
}

func caddyDetail(line string) (Detail, bool) {
	var raw struct {
		Request struct {
			RemoteIP   string              `json:"remote_ip"`
			RemotePort string              `json:"remote_port"`
			Headers    map[string][]string `json:"headers"`
			TLS        *struct {
				Resumed    bool   `json:"resumed"`
				Version    uint16 `json:"version"`
				Cipher     uint16 `json:"cipher_suite"`
				Proto      string `json:"proto"`
				ServerName string `json:"server_name"`
			} `json:"tls"`
		} `json:"request"`
		RespHeaders map[string][]string `json:"resp_headers"`
		BytesRead   *int64              `json:"bytes_read"`
		UserID      string              `json:"user_id"`
	}
	if json.Unmarshal([]byte(line), &raw) != nil {
		return Detail{}, false
	}
	out := Detail{
		PeerIP: raw.Request.RemoteIP, PeerPort: raw.Request.RemotePort,
		RequestHeaders:  headerList(raw.Request.Headers),
		ResponseHeaders: headerList(raw.RespHeaders),
		BytesRead:       raw.BytesRead, RemoteUser: raw.UserID,
		Raw: redactedJSON(line),
	}
	if t := raw.Request.TLS; t != nil {
		out.TLS = &TLSDetail{ALPN: t.Proto, ServerName: t.ServerName, Resumed: t.Resumed}
		if t.Version != 0 {
			out.TLS.Version = tls.VersionName(t.Version)
		}
		if t.Cipher != 0 {
			out.TLS.Cipher = tls.CipherSuiteName(t.Cipher)
		}
	}
	return out, true
}

// redactValue is a header's value as it may be shown, and whether it was
// withheld. A redirect keeps its address and loses only the parameters that
// would sign somebody in.
func redactValue(name, value string) (string, bool) {
	lower := strings.ToLower(name)
	if !plainNames[lower] && credentialRe.MatchString(name) {
		return hidden, true
	}
	withheld := false
	if lower == "location" || lower == "content-location" || lower == "refresh" || lower == "referer" {
		value, withheld = redactAddress(value)
	}
	if len(value) > valueCap {
		value = value[:valueCap] + "…"
	}
	return value, withheld
}

// redactAddress withholds the signing parameters of an address's query and
// fragment, where an OAuth redirect puts its code and its token.
func redactAddress(value string) (string, bool) {
	cut := strings.IndexAny(value, "?#")
	if cut < 0 {
		return value, false
	}
	head, tail := value[:cut], value[cut:]
	withheld := false
	var b strings.Builder
	b.WriteString(head)
	for len(tail) > 0 {
		mark := tail[:1]
		part := tail[1:]
		if i := strings.IndexAny(part, "&#?"); i >= 0 {
			part, tail = part[:i], part[i:]
		} else {
			tail = ""
		}
		b.WriteString(mark)
		key, v, has := strings.Cut(part, "=")
		name, err := url.QueryUnescape(key)
		if err != nil {
			name = key
		}
		if has && v != "" && secretParamRe.MatchString(name) {
			b.WriteString(key + "=" + hidden)
			withheld = true
			continue
		}
		b.WriteString(part)
	}
	return b.String(), withheld
}

func headerList(headers map[string][]string) []Header {
	names := make([]string, 0, len(headers))
	for name := range headers {
		names = append(names, name)
	}
	sort.Strings(names)
	var out []Header
	for _, name := range names {
		for _, value := range headers[name] {
			shown, withheld := redactValue(name, value)
			out = append(out, Header{Name: name, Value: shown, Hidden: withheld})
		}
	}
	return out
}

// redactedJSON is the entry itself, indented, with both header maps as
// headerList shows them. Numbers keep the spelling they were written in.
func redactedJSON(line string) string {
	var doc map[string]any
	decoder := json.NewDecoder(strings.NewReader(line))
	decoder.UseNumber()
	if decoder.Decode(&doc) != nil {
		return ""
	}
	redact := func(value any) {
		headers, ok := value.(map[string]any)
		if !ok {
			return
		}
		for name, values := range headers {
			list, ok := values.([]any)
			if !ok {
				headers[name] = hidden
				continue
			}
			for i := range list {
				text, ok := list[i].(string)
				if !ok {
					list[i] = hidden
					continue
				}
				list[i], _ = redactValue(name, text)
			}
		}
	}
	if request, ok := doc["request"].(map[string]any); ok {
		redact(request["headers"])
	}
	redact(doc["resp_headers"])
	var out bytes.Buffer
	encoder := json.NewEncoder(&out)
	encoder.SetEscapeHTML(false)
	encoder.SetIndent("", "  ")
	if encoder.Encode(doc) != nil {
		return ""
	}
	return strings.TrimRight(out.String(), "\n")
}

// combinedDetail reads what nginx's line holds past what parseCombined keeps:
// the signed-in name, and the timed format's upstream time and cache verdict.
func combinedDetail(line string) (Detail, bool) {
	if _, ok := parseCombined(line); !ok {
		return Detail{}, false
	}
	out := Detail{Raw: line}
	if fields := strings.Fields(line); len(fields) > 2 && fields[2] != "-" {
		out.RemoteUser = fields[2]
	}
	// The trailing fields follow the three quoted runs.
	rest := line
	for range 3 {
		if _, ok := quoted(&rest); !ok {
			return out, true
		}
	}
	for rest != "" {
		rest = strings.TrimLeft(rest, " ")
		key, tail, ok := strings.Cut(rest, "=")
		if !ok {
			break
		}
		var value string
		if strings.HasPrefix(tail, `"`) {
			// nginx quotes the upstream time, which lists one figure per try.
			var read bool
			if value, read = quoted(&tail); !read {
				break
			}
		} else if i := strings.IndexByte(tail, ' '); i >= 0 {
			value, tail = tail[:i], tail[i:]
		} else {
			value, tail = tail, ""
		}
		rest = tail
		if value == "-" {
			continue
		}
		switch key {
		case "urt":
			if seconds, err := strconv.ParseFloat(value, 64); err == nil {
				value = strconv.FormatFloat(seconds, 'f', -1, 64)
			}
			out.UpstreamTime = value
		case "cs":
			out.CacheStatus = value
		}
	}
	return out, true
}
