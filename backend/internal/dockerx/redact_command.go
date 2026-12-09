package dockerx

import (
	"regexp"
	"strings"
)

// Below system.admin a credential is withheld wherever a container, an image
// or a process carries one in the open: on a command line, in a health
// check, in a label. These are the rules that find it, and the frontend's
// on-screen masking (frontend/src/components/docker/container-env.ts) reads
// a container the same way; testdata/credentials.json holds both to the same
// answers.
//
// What is read, in one pass over a command line or a label's value:
//
//   - a URL's password, anywhere: scheme://user:password@host;
//   - the value of a flag that takes a credential, as `--flag=value` or
//     `--flag value` (IsSecretFlag), quoted or bare;
//   - `KEY=value` where KEY names a credential (isSecretArgKey): how a
//     variable is set on a command line (`env`, `sh -c "PGPASSWORD=… psql"`,
//     `-e TOKEN=…`), how a setting is passed (`-c password=…`), and how a
//     URL's query carries a token (`?access_token=…`);
//   - the password flag of a database or HTTP client named in the same line
//     (clientPasswordFlags): `mysqladmin -psecret`, `redis-cli -a secret`;
//   - `name: value` where name is a credential's: a header passed to a
//     client (`-H "Authorization: Bearer …"`, `X-Api-Key: …`, `Cookie: …`)
//     and a JSON or YAML field (`{"password":"…"}`, `password: …`).
//
// A `sh -c` string is not parsed as a shell would: it is one more line read
// the same way, word by word at whitespace and quotes, so what a shell would
// run is found wherever it sits in it, and nothing is expanded or unescaped.
// A value that only names a variable (`$DB_PASSWORD`, `${DB_PASSWORD}`) is
// left: the shell fills it in, and it says where a password is kept, not
// what it is. A value already withheld is left as it is and not counted.

// secretFlagHints are the words in a flag's name that make its value a
// credential. Narrower than the environment's list (secretEnvHints):
// `--access-log`, `--auth-mode` and `--key-file` name a file or a mode, and
// hiding them would hide how the program runs.
var secretFlagHints = []string{
	"PASSWORD", "PASSWD", "SECRET", "TOKEN", "APIKEY", "API_KEY",
	"ACCESS_KEY", "PRIVATE_KEY", "CREDENTIAL", "MASTERAUTH", "BEARER",
}

// IsSecretFlag reports whether a command-line flag takes a credential:
// `--password`, `--requirepass`, `--api-key`, `-Dspring.datasource.password`.
// A flag that names where one is kept (`--password-file`) takes a path.
func IsSecretFlag(flag string) bool {
	name := strings.ToUpper(strings.ReplaceAll(strings.TrimLeft(flag, "-"), "-", "_"))
	if name == "" || name[0] < 'A' || name[0] > 'Z' {
		return false
	}
	for _, place := range []string{"_FILE", "_PATH", "_DIR"} {
		if strings.HasSuffix(name, place) {
			return false
		}
	}
	if strings.HasSuffix(name, "PASS") {
		return true
	}
	for _, hint := range secretFlagHints {
		if strings.Contains(name, hint) {
			return true
		}
	}
	return false
}

// IsSecretLabel reports whether a label holds a credential: one of its
// dotted parts is a flag's credential word, or Traefik's basic or digest
// auth users. Labels are named by namespace, so the environment's broad list
// would hide `org.opencontainers.image.authors` for its AUTH.
func IsSecretLabel(name string) bool {
	for _, part := range strings.Split(name, ".") {
		lower := strings.ToLower(part)
		if lower == "basicauth" || lower == "digestauth" || (part != "" && IsSecretFlag(part)) {
			return true
		}
	}
	return false
}

// upperName is an environment variable's name as the environment writes one.
var upperName = regexp.MustCompile(`^[A-Z_][A-Z0-9_]*$`)

// isSecretArgKey reads the KEY of a `KEY=value` word. An upper-case name is
// an environment variable's, read by the environment's own list, so a
// command line never shows what the Environment tab withholds; any other is
// a setting's (`max_connections`, `ssl_key_file`, `spring.datasource.password`),
// read part by part as a label is.
func isSecretArgKey(key string) bool {
	if upperName.MatchString(key) {
		return IsSecretEnvKey(key)
	}
	return IsSecretLabel(key)
}

// clientPasswordFlag is a client's short flag that takes a password, read
// only where the same line names the client: `-p` is a password to mysql and
// a port to most else.
type clientPasswordFlag struct {
	programs []string
	flag     string
	// attachedOnly: `mysql -p secret` prompts, and `secret` is a database.
	attachedOnly bool
	// userinfo: the value is user:password, and only the password is hidden.
	userinfo bool
}

var clientPasswordFlags = []clientPasswordFlag{
	{programs: []string{
		"mysql", "mysqladmin", "mysqldump", "mysqlcheck", "mysqlimport", "mysqlshow", "mysqlslap", "mysqlpump",
		"mariadb", "mariadb-admin", "mariadb-dump", "mariadb-check", "mariadb-import", "mariadb-show", "mariadb-slap",
	}, flag: "-p", attachedOnly: true},
	{programs: []string{"redis-cli", "valkey-cli", "keydb-cli"}, flag: "-a"},
	{programs: []string{"mongo", "mongosh"}, flag: "-p"},
	{programs: []string{"sqlcmd"}, flag: "-P"},
	{programs: []string{"sshpass"}, flag: "-p"},
	{programs: []string{"curl"}, flag: "-u", userinfo: true},
}

// commandSpace is a command line's whitespace, spelled out so this and the
// frontend's copy split at the same characters.
const commandSpace = "\t\n\v\f\r "

func isCommandSpace(c byte) bool { return strings.IndexByte(commandSpace, c) >= 0 }

// isFlagLead: a flag starts a line, or follows a space, a quote, "[" or ",",
// or the "=" of a setting that takes no credential, whose value is read in
// turn (`JAVA_OPTS=-Dspring.datasource.password=…`).
func isFlagLead(c byte) bool {
	return isCommandSpace(c) || c == '"' || c == '\'' || c == '[' || c == ',' || c == '='
}

// isKeyLead adds where a URL's query, a shell's next command or a JSON
// object starts (`--log-opt=splunk-token=…` follows the "=" of a flag that
// takes none).
func isKeyLead(c byte) bool {
	return isFlagLead(c) || c == '?' || c == '&' || c == ';' || c == '{'
}

func isNameStart(c byte) bool {
	return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c == '_'
}

func isNameChar(c byte) bool {
	return isNameStart(c) || (c >= '0' && c <= '9') || c == '.' || c == '-'
}

// clientsIn names the clients in a line, by each word's last path part.
func clientsIn(text string) []clientPasswordFlag {
	words := strings.FieldsFunc(text, func(r rune) bool {
		return r < 128 && (isCommandSpace(byte(r)) || strings.ContainsRune("\"'`;&|()", r))
	})
	var out []clientPasswordFlag
	for _, entry := range clientPasswordFlags {
	programs:
		for _, word := range words {
			base := word[strings.LastIndexByte(word, '/')+1:]
			for _, program := range entry.programs {
				if base == program {
					out = append(out, entry)
					break programs
				}
			}
		}
	}
	return out
}

// valueEnd is where a value starting at v ends: a withheld value whole, a
// quoted one at its closing quote (past a backslashed one inside double
// quotes, `"a\"b"`), one quoted inside a shell's string (`\"…\"`) at the
// next such quote, a bare one at whitespace, a quote, a comma, "]" or one of
// stops. ok is false where there is no value.
func valueEnd(text string, v int, mask, stops string) (int, bool) {
	switch {
	case v >= len(text):
		return v, false
	case strings.HasPrefix(text[v:], mask):
		return v + len(mask), true
	case strings.HasPrefix(text[v:], `\"`) || strings.HasPrefix(text[v:], `\'`):
		closing := strings.Index(text[v+2:], text[v:v+2])
		if closing < 0 {
			return v, false
		}
		return v + closing + 4, true
	case text[v] == '"' || text[v] == '\'':
		for e := v + 1; e < len(text); e++ {
			switch {
			case text[e] == '\\' && text[v] == '"':
				e++
			case text[e] == text[v]:
				return e + 1, true
			}
		}
		return v, false
	}
	end := v
	for end < len(text) && !isCommandSpace(text[end]) && !strings.ContainsRune("\"',]"+stops, rune(text[end])) {
		end++
	}
	return end, end > v
}

// hidden is a value with its credential masked, and whether there was one:
// a withheld value, an empty one and a reference are left as they are.
func hidden(value, mask string, userinfo bool) (string, bool) {
	quote := ""
	inner := value
	switch {
	case len(value) >= 4 && value[0] == '\\' && (value[1] == '"' || value[1] == '\'') &&
		strings.HasSuffix(value, value[:2]):
		quote, inner = value[:2], value[2:len(value)-2]
	case len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0]:
		quote, inner = value[:1], value[1:len(value)-1]
	}
	head := ""
	if userinfo {
		user, password, ok := strings.Cut(inner, ":")
		if !ok {
			return value, false
		}
		head, inner = user+":", password
	}
	if inner == "" || inner == mask || inner == RedactedEnvValue || envReference.MatchString(inner) {
		return value, false
	}
	return quote + head + mask + quote, true
}

// closesLead reports whether the value at v would start with the quote that
// opened the word at i: `"-a", "x"` and `"TOKEN=", "x"` are quoted items of
// a list, and what follows the closing quote is not their value.
func closesLead(text string, i, v int) bool {
	return i > 0 && v < len(text) && (text[i-1] == '"' || text[i-1] == '\'') && text[v] == text[i-1]
}

type commandScan struct {
	text    string
	mask    string
	clients []clientPasswordFlag
	out     strings.Builder
	copied  int
	masked  int
}

// replace writes value's masked form in place of text[from:to] when it holds
// a credential.
func (s *commandScan) replace(from, to int, userinfo bool) {
	if value, ok := hidden(s.text[from:to], s.mask, userinfo); ok {
		s.out.WriteString(s.text[s.copied:from])
		s.out.WriteString(value)
		s.copied = to
		s.masked++
	}
}

// client reads a client's password flag at i; the end of what it read, or -1.
func (s *commandScan) client(i int) int {
	for _, entry := range s.clients {
		if !strings.HasPrefix(s.text[i:], entry.flag) {
			continue
		}
		rest := i + len(entry.flag)
		v := rest
		if closesLead(s.text, i, rest) {
			continue
		}
		if rest >= len(s.text) || isCommandSpace(s.text[rest]) {
			if entry.attachedOnly {
				continue
			}
			for v < len(s.text) && isCommandSpace(s.text[v]) {
				v++
			}
			if v >= len(s.text) || s.text[v] == '-' {
				continue
			}
		}
		end, ok := valueEnd(s.text, v, s.mask, "")
		if !ok {
			continue
		}
		if _, holds := hidden(s.text[v:end], s.mask, entry.userinfo); !holds && entry.userinfo &&
			!strings.Contains(s.text[v:end], ":") {
			continue
		}
		s.replace(v, end, entry.userinfo)
		return end
	}
	return -1
}

// flag reads `--flag=value` or `--flag value` at i: the end of what it
// consumed, or -1. A flag that takes no credential consumes only its name,
// so its value is read in turn (`--env TOKEN=…`, `--label …basicauth…=…`),
// and its value is not scanned for an end first: a line of such flags is
// read once, not once for each of them.
func (s *commandScan) flag(i int) int {
	j := i + 1
	if j < len(s.text) && s.text[j] == '-' {
		j++
	}
	if j >= len(s.text) || !isNameStart(s.text[j]) || s.text[j] == '_' {
		return -1
	}
	for j < len(s.text) && (isNameChar(s.text[j])) {
		j++
	}
	if j >= len(s.text) {
		return -1
	}
	v := j + 1
	switch {
	case s.text[j] == '=':
	case isCommandSpace(s.text[j]):
		for v < len(s.text) && isCommandSpace(s.text[v]) {
			v++
		}
	default:
		return -1
	}
	// After a space a "-" is the next flag (`--password --verbose`); after
	// "=" it is the value's (`--password=-x`).
	if v >= len(s.text) || (s.text[v] == '-' && s.text[j] != '=') || closesLead(s.text, i, v) {
		return -1
	}
	if !IsSecretFlag(s.text[i:j]) {
		return j
	}
	end, ok := valueEnd(s.text, v, s.mask, "")
	if !ok {
		return -1
	}
	s.replace(v, end, false)
	return end
}

// setting reads `KEY=value` at i: the end of what it consumed, or -1. In a
// URL's query ("?" or "&" before it) the value ends where the next one
// starts. A KEY that names no credential consumes only its name, as a flag
// does, so its value is read in turn (`JAVA_OPTS=-D…password=…`) and
// `a=a=a=…` is read once.
func (s *commandScan) setting(i int) int {
	j := i
	for j < len(s.text) && isNameChar(s.text[j]) {
		j++
	}
	if j >= len(s.text) {
		return -1
	}
	if s.text[j] != '=' {
		return s.field(i, j)
	}
	if closesLead(s.text, i, j+1) {
		return -1
	}
	if isCredentialHeader(s.text[i:j]) { // `authorization=Bearer …`
		from, end, ok := headerValue(s.text, j+1, 0, s.mask)
		if !ok {
			return -1
		}
		s.replace(from, end, false)
		return end
	}
	if !isSecretArgKey(s.text[i:j]) {
		return j
	}
	stops := ""
	if i > 0 && (s.text[i-1] == '?' || s.text[i-1] == '&') {
		stops = "&#"
	}
	end, ok := valueEnd(s.text, j+1, s.mask, stops)
	if !ok {
		return -1
	}
	s.replace(j+1, end, false)
	return end
}

// credentialHeaders are the headers whose whole value is a credential: a
// scheme and its token, or a session's cookies.
var credentialHeaders = []string{"authorization", "proxy-authorization", "cookie"}

// authSchemes start an Authorization value and stay shown: the credential is
// what follows them.
var authSchemes = []string{"basic", "bearer", "digest", "token", "negotiate", "ntlm", "bot", "apikey"}

func isCredentialHeader(name string) bool { return isAnyFold(name, credentialHeaders) }

// isSecretFieldKey reads a field's name as a setting's, and `auth`, which a
// registry's config.json keys its user:password by.
func isSecretFieldKey(name string) bool {
	return isSecretArgKey(name) || isAnyFold(name, []string{"auth"})
}

// isSchemeWord: a word that may be an Authorization scheme, followed by its
// credential.
func isSchemeWord(word string) bool {
	if word == "" || len(word) > 20 {
		return false
	}
	for k := 0; k < len(word); k++ {
		if !isNameStart(word[k]) || word[k] == '_' {
			return false
		}
	}
	return true
}

// schemeEnd is where the credential starts in an Authorization value that
// names its scheme (`Bearer …`), or 0.
func schemeEnd(value string) int {
	w := 0
	for w < len(value) && isNameStart(value[w]) {
		w++
	}
	if w == 0 || w >= len(value) || !isAnyFold(value[:w], authSchemes) {
		return 0
	}
	v := w
	for v < len(value) && (value[v] == ' ' || value[v] == '\t') {
		v++
	}
	if v == w || v >= len(value) {
		return 0
	}
	return v
}

// headerValue is the credential of a header whose value starts at v: up to
// the quote that opened the header (`-H "Cookie: a=1; b=2"`), or else a
// word, with the credential after a scheme (`Authorization: Bearer …`) and a
// cookie's next pairs (`a=1; b=2`) read on. A named scheme stays shown.
func headerValue(text string, v int, quote byte, mask string) (int, int, bool) {
	end := -1
	if quote != 0 {
		if c := strings.IndexByte(text[v:], quote); c > 0 {
			end = v + c
		}
	}
	if end < 0 {
		var ok bool
		if end, ok = valueEnd(text, v, mask, ""); !ok {
			return 0, 0, false
		}
		for first := true; end < len(text) && isCommandSpace(text[end]); first = false {
			pair := text[end-1] == ';'
			if !pair && !(first && isSchemeWord(text[v:end])) {
				break
			}
			w := end
			for w < len(text) && (text[w] == ' ' || text[w] == '\t') {
				w++
			}
			next, ok := valueEnd(text, w, mask, "")
			if !ok {
				break
			}
			end = next
		}
	}
	from := v + schemeEnd(text[v:end])
	return from, end, from < end
}

// field reads `name: value` at i, the name ending at j: a header given to a
// client, a JSON or YAML field. The end of what it consumed, or -1. A name
// neither quoted nor followed by a space is not a field's
// (`secret:latest`, `cookie:1.0`), unless it is a credential header's that
// starts its word or a flag's value (`--header=Authorization:Bearer …`).
func (s *commandScan) field(i, j int) int {
	text := s.text
	var quote byte
	if i > 0 && (text[i-1] == '"' || text[i-1] == '\'') {
		quote = text[i-1]
	}
	k := j
	switch {
	case quote == 0:
	case text[k] == quote: // "password":
		k++
	case i > 1 && text[i-2] == '\\' && strings.HasPrefix(text[k:], string([]byte{'\\', quote})):
		k += 2 // \"password\": inside a shell's string
	}
	opened := quote != 0 && k == j // -H "Authorization: …"
	if k >= len(text) || text[k] != ':' {
		return -1
	}
	name := text[i:j]
	header := isCredentialHeader(name)
	v := k + 1
	for v < len(text) && (text[v] == ' ' || text[v] == '\t') {
		v++
	}
	if v == k+1 && quote == 0 && !(header && (i == 0 || text[i-1] == '=')) {
		return -1
	}
	if v >= len(text) || (!header && !isSecretFieldKey(name)) {
		return k
	}
	var from, end int
	var ok bool
	if header {
		var open byte
		if opened {
			open = quote
		}
		from, end, ok = headerValue(text, v, open, s.mask)
	} else {
		// A bare value ends at the "}" closing its object, not a reference's.
		stops := "}"
		if strings.HasPrefix(text[v:], "${") {
			stops = ""
		}
		from = v
		end, ok = valueEnd(text, v, s.mask, stops)
	}
	if !ok {
		return k
	}
	s.replace(from, end, false)
	return end
}

// maskCommandText is MaskCommandText with the mask and the clients named
// elsewhere (the other words of the same argv) given.
func maskCommandText(text, mask string, clients []clientPasswordFlag) (string, int) {
	masked := 0
	if found := urlPasswords(text, mask); found != nil {
		var b strings.Builder
		copied := 0
		for _, span := range found {
			b.WriteString(text[copied:span[0]])
			b.WriteString(mask)
			copied = span[1]
			masked++
		}
		b.WriteString(text[copied:])
		text = b.String()
	}
	s := &commandScan{text: text, mask: mask, clients: append(clientsIn(text), clients...)}
	consumed := 0
	for i := 0; i < len(text); {
		next := -1
		lead := i == 0 || i-1 >= consumed
		switch {
		case !lead:
		case text[i] == '-' && (i == 0 || isFlagLead(text[i-1])):
			if next = s.client(i); next < 0 {
				next = s.flag(i)
			}
		case isNameStart(text[i]) && (i == 0 || isKeyLead(text[i-1])):
			next = s.setting(i)
		}
		if next < 0 {
			i++
			continue
		}
		i, consumed = next, next
	}
	if s.masked == 0 {
		return text, masked
	}
	s.out.WriteString(text[s.copied:])
	return s.out.String(), masked + s.masked
}

// maskCommandWords masks an argv: each word as a line, and a word standing
// alone after a flag that takes a credential (`--requirepass`, `secret`) or
// after a named client's password flag (`redis-cli`, `-a`, `secret`).
func maskCommandWords(words []string, mask string) ([]string, int) {
	return maskCommandWordsNaming(words, mask, nil)
}

// maskCommandWordsNaming is maskCommandWords with the clients named
// elsewhere given: Docker keeps a container's program apart from its
// arguments (Path and Args), so `-a secret` is read as redis-cli's only with
// the program beside it.
func maskCommandWordsNaming(words []string, mask string, named []clientPasswordFlag) ([]string, int) {
	clients := append(clientsIn(strings.Join(words, " ")), named...)
	out := make([]string, len(words))
	masked := 0
	for k, word := range words {
		if k > 0 && !strings.HasPrefix(word, "-") {
			before := words[k-1]
			if strings.HasPrefix(before, "-") && !strings.Contains(before, "=") && IsSecretFlag(before) {
				if value, ok := hidden(word, mask, false); ok {
					out[k] = value
					masked++
				} else {
					out[k] = word
				}
				continue
			}
			if entry, ok := clientFlag(clients, before); ok {
				if value, ok := hidden(word, mask, entry.userinfo); ok {
					out[k] = value
					masked++
					continue
				}
			}
		}
		text, n := maskCommandText(word, mask, clients)
		out[k] = text
		masked += n
	}
	return out, masked
}

// clientFlag is the named client whose password flag a word is, alone, when
// its value may stand apart from it.
func clientFlag(clients []clientPasswordFlag, word string) (clientPasswordFlag, bool) {
	for _, entry := range clients {
		if word == entry.flag && !entry.attachedOnly {
			return entry, true
		}
	}
	return clientPasswordFlag{}, false
}

// maskLabelValue is a label's value as a reader below system.admin gets it:
// all of it when the label's name says it is a credential, otherwise read
// as a line.
func maskLabelValue(name, value, mask string) (string, int) {
	if value == "" || value == mask || value == RedactedEnvValue {
		return value, 0
	}
	if IsSecretLabel(name) {
		return mask, 1
	}
	return maskCommandText(value, mask, nil)
}

// MaskCommandText withholds the credentials on one command line: a process's
// cmdline, a container's command string, a health check's CMD-SHELL line, a
// unit's ExecStart.
func MaskCommandText(text string) string {
	out, _ := maskCommandText(text, RedactedEnvValue, nil)
	return out
}

// MaskCommandWords withholds the credentials in an argv. The slice given is
// never written to: what the listing and the inspect cache hand out is
// shared with every other reader.
func MaskCommandWords(words []string) []string {
	if words == nil {
		return nil
	}
	out, _ := maskCommandWords(words, RedactedEnvValue)
	return out
}

// MaskCommandParts withholds the credentials in one argv the Engine keeps in
// parts: an entrypoint and the command after it, a program and its
// arguments. They are read as the one argv they run as, so a client one part
// names (`ENTRYPOINT ["redis-cli"]`, `CMD ["-a", "secret"]`) and a flag
// ending one part whose value starts the next are read as they run. Each
// part comes back as its own slice, nil where it was nil; none given is
// written to.
func MaskCommandParts(parts ...[]string) [][]string {
	out, _ := maskCommandParts(RedactedEnvValue, parts...)
	return out
}

func maskCommandParts(mask string, parts ...[]string) ([][]string, int) {
	var all []string
	for _, part := range parts {
		all = append(all, part...)
	}
	masked, n := maskCommandWords(all, mask)
	out := make([][]string, len(parts))
	at := 0
	for i, part := range parts {
		if part != nil {
			out[i] = masked[at : at+len(part) : at+len(part)]
		}
		at += len(part)
	}
	return out, n
}

// MaskLabels withholds the credentials in a label map (or any map read as
// labels: annotations, log options), as a new map when anything is hidden
// and the same map otherwise.
func MaskLabels(labels map[string]string) map[string]string {
	var out map[string]string
	for name, value := range labels {
		masked, n := maskLabelValue(name, value, RedactedEnvValue)
		if n == 0 {
			continue
		}
		if out == nil {
			out = make(map[string]string, len(labels))
			for k, v := range labels {
				out[k] = v
			}
		}
		out[name] = masked
	}
	if out == nil {
		return labels
	}
	return out
}

// HoldsMask reports whether text carries the placeholder a reader below
// system.admin is shown, which is never a value to write back.
func HoldsMask(text string) bool { return strings.Contains(text, RedactedEnvValue) }
