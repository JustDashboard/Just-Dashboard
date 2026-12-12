package netsec

import (
	"bufio"
	"context"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Where a Suricata keeps what the page reads differs by distribution and by
// release, and the constants this package started with were Debian's: the
// rules under /var/lib/suricata/rules, the defaults in /etc/default/suricata,
// eve.json in /var/log/suricata. On Ubuntu 22.04 suricata.yaml loads its
// rules from /etc/suricata/rules; on the RHEL family, Fedora and openSUSE the
// unit reads /etc/sysconfig/suricata and names its interface there
// (OPTIONS="-i eth0 --user suricata", SURICATA_OPTIONS="-c … -i eth0"). So the
// layout is read from Suricata itself (`suricata --dump-config`, which
// resolves includes and defaults) and the service from systemd with its
// environment files expanded, and the old constants are only the fallback
// for a Suricata that cannot answer.

// hostRoots are where a host path is looked for. The dashboard's container
// mounts /etc and /var/log at their own paths and the host's root at /host,
// so /var/lib/suricata is only reachable under /host. Which of them is
// looked in is hostRootsHostFirst's: /host where it is mounted, this
// process's own root only where it is not.
var hostRoots = []string{"", "/host"}

// hostPath is where this process reaches a host path: under the host's root
// where it is there (hostRootsHostFirst), its links resolved as on the host
// (resolveInRoot), never the container's file of the same name, which is not
// the host's wherever the container has its own (its /usr, its /var/lib).
// Stated or listed at /host with its links left in, an absolute link (a
// suricata.yaml kept in /usr/share) led into the container: Set-up called a
// file the interface write reads "could not be read". A path that is nowhere
// is given under the first root where it would be made (resolveForNew: a
// link to nothing on the host is where it points there, not a file of this
// process's that a stat of the link would find), so what is then made or
// reported there is still the host's.
func hostPath(path string) string {
	roots := hostRootsHostFirst()
	for _, root := range roots {
		if real, err := resolveInRoot(root, path); err == nil {
			return root + real
		}
	}
	if len(roots) > 0 {
		if real, err := resolveForNew(roots[0], path); err == nil {
			return roots[0] + real
		}
		return roots[0] + path
	}
	return path
}

// suricataLayout is where Suricata reads its rules and writes its log, as
// Suricata resolves them.
type suricataLayout struct {
	LogDir string
	// Eve is the first enabled eve-log written to a regular file; EveNote
	// says why there is none (disabled, sent to syslog or redis, or named per
	// period so no one file is current).
	Eve     string
	EveNote string
	RuleDir string
	// RuleFiles are absolute, in suricata.yaml's order.
	RuleFiles []string
	// AfPacket are the af-packet interfaces, without the "default" template.
	AfPacket []string
	// AfPacketIPS is an af-packet entry in copy-mode ips: inline without a queue.
	AfPacketIPS bool
	// Source says where this was read from.
	Source string
}

// suricataDefaultLayout is Debian's layout, used where Suricata could not be asked.
func suricataDefaultLayout() suricataLayout {
	return suricataLayout{
		LogDir: filepath.Dir(suricataEvePath), Eve: suricataEvePath,
		RuleDir: filepath.Dir(suricataRulesFile), RuleFiles: []string{suricataRulesFile},
		Source: "defaults",
	}
}

var dumpKeyRe = regexp.MustCompile(`^(outputs|af-packet|rule-files)\.(\d+)(?:\.(.+))?$`)

// parseDumpConfig reads `suricata --dump-config`: one `key = value` a line,
// lists as `name.N.key`.
func parseDumpConfig(out string) suricataLayout {
	l := suricataLayout{Source: "suricata --dump-config"}
	eves := map[int]*eveOutput{}
	afIface := map[int]string{}
	afIPS := map[int]bool{}
	rules := map[int]string{}
	var eveOrder, afOrder, ruleOrder []int
	sc := bufio.NewScanner(strings.NewReader(out))
	sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
	for sc.Scan() {
		key, value, ok := strings.Cut(sc.Text(), " = ")
		if !ok {
			continue
		}
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if value == "(null)" {
			value = ""
		}
		switch key {
		case "default-log-dir":
			l.LogDir = value
			continue
		case "default-rule-path":
			l.RuleDir = value
			continue
		}
		m := dumpKeyRe.FindStringSubmatch(key)
		if m == nil {
			continue
		}
		n, _ := strconv.Atoi(m[2])
		switch m[1] {
		case "rule-files":
			if m[3] == "" && value != "" {
				if _, seen := rules[n]; !seen {
					ruleOrder = append(ruleOrder, n)
				}
				rules[n] = value
			}
		case "outputs":
			rest, found := strings.CutPrefix(m[3], "eve-log.")
			if !found {
				continue
			}
			e := eves[n]
			if e == nil {
				e = &eveOutput{}
				eves[n] = e
				eveOrder = append(eveOrder, n)
			}
			switch rest {
			case "enabled":
				e.enabled = value
			case "filetype":
				e.filetype = value
			case "filename":
				e.filename = value
			}
		case "af-packet":
			switch m[3] {
			case "interface":
				if _, seen := afIface[n]; !seen {
					afOrder = append(afOrder, n)
				}
				afIface[n] = value
			case "copy-mode":
				afIPS[n] = value == "ips"
			}
		}
	}
	sort.Ints(eveOrder)
	sort.Ints(afOrder)
	sort.Ints(ruleOrder)
	for _, n := range afOrder {
		if name := strings.Trim(afIface[n], `"'`); name != "" && name != "default" {
			l.AfPacket = append(l.AfPacket, name)
			l.AfPacketIPS = l.AfPacketIPS || afIPS[n]
		}
	}
	for _, n := range ruleOrder {
		l.RuleFiles = append(l.RuleFiles, ruleFilePath(l.RuleDir, rules[n]))
	}
	l.Eve, l.EveNote = eveFrom(l.LogDir, eves, eveOrder)
	return l
}

func ruleFilePath(dir, name string) string {
	if filepath.IsAbs(name) || dir == "" {
		return filepath.Clean(name)
	}
	return filepath.Join(dir, name)
}

// eveOutput is one eve-log entry of suricata.yaml's outputs.
type eveOutput struct{ enabled, filetype, filename string }

// eveFrom picks the eve-log the page can read: the first enabled one that is
// a regular file with a fixed name.
func eveFrom(logDir string, eves map[int]*eveOutput, order []int) (string, string) {
	note := "suricata.yaml enables no eve-log output, so Suricata writes no alerts the page can read"
	for _, n := range order {
		e := eves[n]
		if e.enabled != "" && e.enabled != "yes" && e.enabled != "true" {
			continue
		}
		switch e.filetype {
		case "", "regular", "file":
		default:
			note = "eve-log is sent to " + e.filetype + ", not to a file the page can read"
			continue
		}
		name := e.filename
		if name == "" {
			name = "eve.json"
		}
		if strings.Contains(name, "%") {
			note = "eve-log is named per period (" + name + "), so no one file is the current log"
			continue
		}
		return ruleFilePath(logDir, name), ""
	}
	return "", note
}

// suricataLayoutCache keeps the last layout for as long as suricata.yaml is
// unchanged, up to suricataLayoutTTL: `suricata --dump-config` starts the
// engine's configuration loader, and the page asks every twenty seconds.
var suricataLayoutCache struct {
	sync.Mutex
	key  string
	at   time.Time
	data suricataLayout
}

const suricataLayoutTTL = 5 * time.Minute

// readSuricataLayout asks Suricata where things are, falling back to
// Debian's layout where it cannot answer.
func readSuricataLayout(ctx context.Context, config string) suricataLayout {
	if config == "" {
		config = suricataYAML
	}
	key := config
	if st, err := os.Stat(hostPath(config)); err == nil {
		key += "|" + st.ModTime().String() + "|" + strconv.FormatInt(st.Size(), 10)
	}
	suricataLayoutCache.Lock()
	if suricataLayoutCache.key == key && time.Since(suricataLayoutCache.at) < suricataLayoutTTL {
		l := suricataLayoutCache.data
		suricataLayoutCache.Unlock()
		return l
	}
	suricataLayoutCache.Unlock()

	out, err := run(ctx, "suricata", "--dump-config", "-c", config)
	l := parseDumpConfig(out)
	if (err != nil && l.LogDir == "") || (l.LogDir == "" && l.RuleDir == "") {
		l = suricataDefaultLayout()
		if yaml, err := readHostFile(config, suricataConfigMax); err == nil {
			l.AfPacket = afPacketInterfaces(string(yaml))
		}
		// A fallback is not remembered: the next read asks again.
		return l
	}
	suricataLayoutCache.Lock()
	suricataLayoutCache.key, suricataLayoutCache.at, suricataLayoutCache.data = key, time.Now(), l
	suricataLayoutCache.Unlock()
	return l
}

// forgetSuricataLayout drops the cached layout after the page changed it.
func forgetSuricataLayout() {
	suricataLayoutCache.Lock()
	suricataLayoutCache.key = ""
	suricataLayoutCache.Unlock()
}

// suricataService is the unit's command line with its environment expanded:
// what runs, rather than what a file says might.
type suricataService struct {
	// Read is systemd having answered with a command line whose variables
	// all expanded.
	Read bool
	Argv []string
	// Config is -c's file, empty where the command line names none.
	Config string
	// Capture is the capture method the command line asks for: af-packet,
	// pcap, nfqueue, netmap or pfring.
	Capture string
	// Iface is the interface the command line names, and IfaceVar and
	// IfaceFile the environment variable and file that carried it (empty
	// where the unit names it itself).
	Iface     string
	IfaceVar  string
	IfaceFile string
	// Queue is -q or --nfq: inline through a netfilter queue. QueueFrom says
	// where that was written.
	Queue     bool
	QueueFrom string
	// Refused is an environment file systemd refuses whole, its lines not
	// valid UTF-8, and RefusedStops that the unit names it without "-", so
	// systemd does not start it at all.
	Refused      string
	RefusedStops bool
}

type expandedArg struct {
	text string
	// from is the variable the argument came out of, and file where that
	// variable was set; both empty for a word of the unit itself.
	from, file string
}

// readSuricataService asks systemd for the unit's command line and the
// environment files it reads.
func readSuricataService(ctx context.Context) suricataService {
	out, err := run(ctx, "systemctl", "show", "-p", "ExecStart", "-p", "EnvironmentFiles", "-p", "Environment", "suricata")
	if err != nil {
		return suricataService{}
	}
	return parseSuricataService(out, readEnvFile)
}

// parseSuricataService reads `systemctl show -p ExecStart -p EnvironmentFiles
// -p Environment` and expands the command line as systemd does: a bare $VAR
// splits into words, ${VAR} stays one.
func parseSuricataService(show string, readFile func(string) (string, error)) suricataService {
	var argv string
	vars := map[string]string{}
	fileOf := map[string]string{}
	// systemd reads EnvironmentFile= over Environment=, whatever order
	// `systemctl show` prints them in, so the unit's own values are kept
	// apart and only fill what no file set.
	own := map[string]string{}
	svc := suricataService{}
	for _, line := range strings.Split(show, "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if !ok {
			continue
		}
		switch key {
		case "ExecStart":
			if a := execArgv(value); a != "" {
				argv = a
			} else if strings.TrimSpace(value) != "" && !strings.HasPrefix(strings.TrimSpace(value), "{") {
				argv = value
			}
		case "EnvironmentFiles":
			// "/etc/default/suricata (ignore_errors=yes)" for a file the unit
			// names with "-".
			path, flags, _ := strings.Cut(strings.TrimSpace(value), " ")
			path = strings.TrimPrefix(path, "-")
			if path == "" {
				continue
			}
			if body, err := readFile(path); err == nil {
				parsed, ok := parseEnvFileChecked(body)
				if !ok {
					if svc.Refused == "" {
						svc.Refused = path
						svc.RefusedStops = !strings.Contains(flags, "ignore_errors=yes")
					}
					continue
				}
				for name, v := range parsed {
					vars[name], fileOf[name] = v, path
				}
			}
		case "Environment":
			for _, pair := range environmentPairs(value) {
				if name, v, ok := strings.Cut(pair, "="); ok {
					own[name] = v
				}
			}
		}
	}
	for name, v := range own {
		if _, set := vars[name]; !set {
			vars[name], fileOf[name] = v, ""
		}
	}
	if argv == "" {
		return svc
	}
	args, complete := expandArgv(argv, vars, fileOf)
	svc.Read = complete
	for _, a := range args {
		svc.Argv = append(svc.Argv, a.text)
	}
	for i := 0; i < len(args); i++ {
		a := args[i]
		next := func() (expandedArg, bool) {
			if i+1 < len(args) {
				i++
				return args[i], true
			}
			return expandedArg{}, false
		}
		flag, value, inline := strings.Cut(a.text, "=")
		switch {
		case a.text == "-c":
			if v, ok := next(); ok && !strings.HasPrefix(v.text, "-") {
				svc.Config = v.text
			}
		case a.text == "-i":
			svc.Capture = "af-packet"
			if v, ok := next(); ok {
				svc.Iface, svc.IfaceVar, svc.IfaceFile = v.text, v.from, v.file
			}
		case flag == "--af-packet" || flag == "--pcap" || flag == "--netmap" || flag == "--pfring":
			svc.Capture = strings.TrimPrefix(flag, "--")
			if inline && value != "" {
				svc.Iface, svc.IfaceVar, svc.IfaceFile = value, a.from, a.file
			}
		case a.text == "-q" || flag == "--nfq" || (strings.HasPrefix(a.text, "-q") && len(a.text) > 2 && a.text[2] >= '0' && a.text[2] <= '9'):
			svc.Capture, svc.Queue = "nfqueue", true
			svc.QueueFrom = "the service's command line"
			if a.from != "" {
				svc.QueueFrom = a.from + " in " + a.file
			}
			if a.text == "-q" {
				next()
			}
		}
	}
	return svc
}

// environmentPairs splits `systemctl show`'s Environment= line, which quotes
// an assignment whose value has a space ("OPTIONS=-i eth0 --user suricata").
func environmentPairs(value string) []string {
	var pairs []string
	var b strings.Builder
	quoted, any := false, false
	for _, r := range value {
		switch {
		case r == '"':
			quoted, any = !quoted, true
		case (r == ' ' || r == '\t') && !quoted:
			if any {
				pairs = append(pairs, b.String())
			}
			b.Reset()
			any = false
		default:
			b.WriteRune(r)
			any = true
		}
	}
	if any {
		pairs = append(pairs, b.String())
	}
	return pairs
}

// envNameRe is a name systemd takes from an environment file
// (env_name_is_valid).
var envNameRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

var envVarRe = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)`)

// expandArgv splits a command line and expands its variables. complete is
// false where a variable had no value: what runs then is not known here.
func expandArgv(argv string, vars, fileOf map[string]string) ([]expandedArg, bool) {
	var out []expandedArg
	complete := true
	for _, word := range strings.Fields(argv) {
		if m := envVarRe.FindStringSubmatch(word); m != nil && m[0] == word && m[2] != "" {
			// A bare $VAR is split into words. One with no value expands
			// to nothing under systemd, but here it more likely names a
			// file that could not be read, so what runs is not known.
			v, ok := vars[m[2]]
			if !ok {
				complete = false
				continue
			}
			for _, w := range strings.Fields(v) {
				out = append(out, expandedArg{text: w, from: m[2], file: fileOf[m[2]]})
			}
			continue
		}
		from := ""
		text := envVarRe.ReplaceAllStringFunc(word, func(ref string) string {
			m := envVarRe.FindStringSubmatch(ref)
			name := m[1] + m[2]
			v, ok := vars[name]
			if !ok {
				complete = false
				return ref
			}
			from = name
			return v
		})
		out = append(out, expandedArg{text: text, from: from, file: fileOf[from]})
	}
	return out, complete
}

// suricataConfigMax bounds a read of suricata.yaml for the page; the stock
// file is under 100 KiB.
const suricataConfigMax = 4 << 20

// envFileMax bounds an environment file read: the unit names the file, and a
// page read is no reason to load whatever it points at.
const envFileMax = 1 << 20

// readEnvFile reads an environment file from the host, at most envFileMax.
// Its links resolve as on the host (`openHostRegular`): one into /usr/share,
// as packages leave, lands on the host's file and not the dashboard's own,
// and one that leads nowhere on the host is not there. Only a regular file
// is read, and nothing else at the path is opened, so a pipe or a device
// there cannot hold the page or be set off by it.
func readEnvFile(path string) (string, error) {
	b, err := readHostFile(path, envFileMax)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

// parseEnvFile reads an environment file as systemd does (env-file.c's
// parse_env_file_internal), in one pass: a line starting with # or ; is a
// comment; a value is unquoted, '…' or "…", and the forms may follow one
// another; a quoted value may span lines; unquoted, a backslash keeps the
// character after it and a backslash before a newline joins the next line;
// inside "…" it does so only before " \ ` $ or a newline; leading and
// trailing whitespace is dropped; a line without = is passed over; \r ends
// a line as \n does. A comment ending in a backslash ends at its newline, as
// it has since systemd 254 (before, the next line was comment too). A name
// that is not one (letters, digits and _, not starting with a digit) is
// passed over as systemd passes it over: `export NAME=…` is the name
// "export NAME" there, and sets nothing. Checked against systemd 252 and 259
// running a unit with EnvironmentFile=.
func parseEnvFile(body string) map[string]string {
	vars, _ := parseEnvFileChecked(body)
	return vars
}

// parseEnvFileChecked is parseEnvFile and whether systemd takes the file at
// all: a name or a value that is not valid UTF-8 makes systemd refuse the
// whole file (load_env_file_push), the valid lines with it. With
// EnvironmentFile= the unit then does not start; with EnvironmentFile=- it
// starts with nothing from the file. A comment or a line without = is never
// checked. Seen under systemd 252 and 259.
func parseEnvFileChecked(body string) (map[string]string, bool) {
	const (
		preKey = iota
		inKey
		preValue
		inValue
		valueEscape
		singleQuote
		doubleQuote
		doubleEscape
		inComment
		commentEscape
	)
	isNewline := func(c byte) bool { return c == '\n' || c == '\r' }
	isSpace := func(c byte) bool { return c == ' ' || c == '\t' || isNewline(c) }
	vars := map[string]string{}
	valid := true
	var key, value []byte
	keySpace, valueSpace := -1, -1
	state := preKey
	push := func(chomp bool) {
		k := key
		if keySpace >= 0 {
			k = k[:keySpace]
		}
		v := value
		if chomp && valueSpace >= 0 {
			v = v[:valueSpace]
		}
		if !utf8.Valid(k) || !utf8.Valid(v) {
			valid = false
		} else if envNameRe.Match(k) {
			vars[string(k)] = string(v)
		}
		key, value = key[:0], value[:0]
	}
	for i := 0; i < len(body); i++ {
		c := body[i]
		switch state {
		case preKey:
			switch {
			case c == '#' || c == ';':
				state = inComment
			case !isSpace(c):
				state, keySpace = inKey, -1
				key = append(key, c)
			}
		case inKey:
			switch {
			case isNewline(c):
				state, key = preKey, key[:0]
			case c == '=':
				state, valueSpace = preValue, -1
			default:
				if !isSpace(c) {
					keySpace = -1
				} else if keySpace < 0 {
					keySpace = len(key)
				}
				key = append(key, c)
			}
		case preValue:
			switch {
			case isNewline(c):
				state = preKey
				push(false)
			case c == '\'':
				state = singleQuote
			case c == '"':
				state = doubleQuote
			case c == '\\':
				state = valueEscape
			case !isSpace(c):
				state = inValue
				value = append(value, c)
			}
		case inValue:
			switch {
			case isNewline(c):
				push(true)
				state = preKey
			case c == '\\':
				state, valueSpace = valueEscape, -1
			default:
				if !isSpace(c) {
					valueSpace = -1
				} else if valueSpace < 0 {
					valueSpace = len(value)
				}
				value = append(value, c)
			}
		case valueEscape:
			state = inValue
			if !isNewline(c) {
				value = append(value, c)
			}
		case singleQuote:
			if c == '\'' {
				state = preValue
			} else {
				value = append(value, c)
			}
		case doubleQuote:
			switch c {
			case '"':
				state = preValue
			case '\\':
				state = doubleEscape
			default:
				value = append(value, c)
			}
		case doubleEscape:
			state = doubleQuote
			switch {
			case strings.IndexByte("\"\\`$", c) >= 0:
				value = append(value, c)
			case c != '\n':
				value = append(value, '\\', c)
			}
		case inComment:
			if c == '\\' {
				state = commentEscape
			} else if isNewline(c) {
				state = preKey
			}
		case commentEscape:
			if isNewline(c) {
				state = preKey
			} else {
				state = inComment
			}
		}
	}
	switch state {
	case preValue, inValue, valueEscape, singleQuote, doubleQuote, doubleEscape:
		push(state == inValue)
	}
	return vars, valid
}
