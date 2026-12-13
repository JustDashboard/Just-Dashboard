package netsec

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// A signature's detail is its rule: the text Suricata matched, where it is
// written, whether it is still enabled, and what it cites. An alert carries
// only the message and the id; the rule is in the files suricata.yaml loads,
// which the page's read does not open (they are tens of megabytes), so the
// rule is looked up on demand, one id at a time.

// ErrRuleNotFound is a signature id no loaded rule file holds: a rule since
// removed by an update, or one an alert carried from a file no longer loaded.
var ErrRuleNotFound = errors.New("no loaded rule file holds this signature")

// SuricataRule is one rule as its file has it.
type SuricataRule struct {
	SignatureID int    `json:"signatureId"`
	Rev         int    `json:"rev,omitempty"`
	Message     string `json:"message,omitempty"`
	Classtype   string `json:"classtype,omitempty"`
	// Action is the rule's first word: alert, drop, reject, pass.
	Action string `json:"action"`
	// Enabled is false for a rule that is in the file commented out.
	Enabled    bool                `json:"enabled"`
	Text       string              `json:"text"`
	File       string              `json:"file"`
	Line       int                 `json:"line"`
	References []SuricataReference `json:"references"`
}

// SuricataReference is one reference: option of a rule, with a link where the
// kind names a place to read it.
type SuricataReference struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
	URL   string `json:"url,omitempty"`
}

// maxRuleLine bounds one rule's line; the longest in the ET set is a few
// kilobytes.
const maxRuleLine = 64 << 10

var (
	ruleOptionRe = regexp.MustCompile(`(?:^|;)\s*([a-z_.]+)\s*(?::\s*((?:\\.|[^;\\])*))?`)
	ruleSidRe    = regexp.MustCompile(`(?:^|[;(\s])sid\s*:\s*(\d+)\s*;`)
)

// SuricataRule finds the rule with this signature id in the files
// suricata.yaml loads. Each file is read once, line by line, and a line is
// parsed only when it names the id, so the scan is linear in the files' size.
func (s *Service) SuricataRule(ctx context.Context, sid int) (*SuricataRule, error) {
	if sid < 1 {
		return nil, errors.New("a signature id is a positive number")
	}
	if !hasTool("suricata") {
		return nil, errors.New("suricata is not installed on this host")
	}
	svc := readSuricataService(ctx)
	layout := readSuricataLayout(ctx, svc.Config)
	needle := []byte(strconv.Itoa(sid))
	within := ruleRoots(layout.RuleDir, suricataConfigOf(svc))
	for _, path := range layout.RuleFiles {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		file, ok := ruleFileWithin(path, within)
		if !ok {
			continue
		}
		rule, err := findRule(file, sid, needle)
		if rule != nil {
			rule.File = path
		}
		if err != nil || rule == nil {
			continue
		}
		return rule, nil
	}
	return nil, ErrRuleNotFound
}

// ruleRoots are the directories a rule file is read from: the rule path
// Suricata reports and the directory of its configuration (where an
// absolute rule-files entry such as /etc/suricata/rules/local.rules lives),
// with their links resolved as on the host (`hostResolved`). A directory that
// resolves to the host's root is none: everything is inside it.
func ruleRoots(ruleDir, config string) []string {
	var roots []string
	for _, dir := range []string{ruleDir, filepath.Dir(config)} {
		if dir == "" || dir == "." || dir == "/" {
			continue
		}
		if real, _, ok := hostResolved(dir); ok && real != "/" {
			roots = append(roots, real)
		}
	}
	return roots
}

// ruleFileWithin is the file to open for a rule-files entry, its links
// resolved as on the host, where it is a regular file inside one of roots.
// The route hands back a line of whatever it opens, so an entry, or a link in
// the rule directory, that points elsewhere on the host is not opened.
func ruleFileWithin(path string, roots []string) (resolvedFile, bool) {
	real, open, ok := hostResolved(path)
	if !ok {
		return resolvedFile{}, false
	}
	if st, err := os.Stat(open); err != nil || !st.Mode().IsRegular() {
		return resolvedFile{}, false
	}
	for _, root := range roots {
		if strings.HasPrefix(real, strings.TrimSuffix(root, "/")+"/") {
			return resolvedFile{onHost: real, open: open}, true
		}
	}
	return resolvedFile{}, false
}

// resolvedFile is a host file with its links resolved: where it is on the
// host, and the path this process reaches it at.
type resolvedFile struct{ onHost, open string }

func findRule(file resolvedFile, sid int, needle []byte) (*SuricataRule, error) {
	// The path is resolved already (ruleFileWithin): no level of it is a
	// link, and one swapped in since is not followed (openHostResolved), so
	// the line handed back is from the file that was judged inside the
	// roots. Only a regular file is opened, so a pipe or a device swapped in
	// is neither waited on nor opened.
	f, _, err := openHostResolved(file.onHost, file.open)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return scanRules(io.LimitReader(f, maxRuleFileBytes), sid, needle)
}

// scanRules reads rule lines until one is the rule with this id. A line over
// maxRuleLine is skipped rather than ending the read: a bufio.Scanner stops
// the whole file at the first such line, and every rule after it then read as
// not loaded. What is held of a long line stops growing past the bound, so
// the read stays one pass over the file.
func scanRules(r io.Reader, sid int, needle []byte) (*SuricataRule, error) {
	br := bufio.NewReaderSize(r, 64<<10)
	var line []byte
	n, tooLong := 0, false
	for {
		chunk, isPrefix, err := br.ReadLine()
		if err == io.EOF {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if !tooLong {
			line = append(line, chunk...)
			tooLong = len(line) > maxRuleLine
		}
		if isPrefix {
			continue
		}
		n++
		if !tooLong && lineHasSid(line, needle) {
			if rule := parseRuleLine(string(line), sid); rule != nil {
				rule.Line = n
				return rule, nil
			}
		}
		line, tooLong = line[:0], false
	}
}

// lineHasSid is a line naming sid:<needle> as a whole number, found without a
// regular expression: every line of the ET set holds the digits of a small id
// somewhere, and only the one naming it is worth parsing.
func lineHasSid(line, needle []byte) bool {
	for i := 0; ; {
		j := bytes.Index(line[i:], []byte("sid"))
		if j < 0 {
			return false
		}
		k := i + j + 3
		for k < len(line) && (line[k] == ' ' || line[k] == '\t') {
			k++
		}
		if k < len(line) && line[k] == ':' {
			k++
			for k < len(line) && (line[k] == ' ' || line[k] == '\t') {
				k++
			}
			if bytes.HasPrefix(line[k:], needle) && (k+len(needle) == len(line) || line[k+len(needle)] < '0' || line[k+len(needle)] > '9') {
				return true
			}
		}
		i = i + j + 3
	}
}

// parseRuleLine reads one line as a rule with this id, or nil where it is not.
func parseRuleLine(line string, sid int) *SuricataRule {
	text := strings.TrimSpace(line)
	enabled := true
	if strings.HasPrefix(text, "#") {
		enabled = false
		text = strings.TrimSpace(strings.TrimLeft(text, "#"))
	}
	open := strings.IndexByte(text, '(')
	if open < 0 || !strings.HasSuffix(text, ")") {
		return nil
	}
	options := text[open+1 : len(text)-1]
	m := ruleSidRe.FindStringSubmatch(options)
	if m == nil || m[1] != strconv.Itoa(sid) {
		return nil
	}
	action, _, _ := strings.Cut(text, " ")
	rule := &SuricataRule{SignatureID: sid, Action: action, Enabled: enabled, Text: text, References: []SuricataReference{}}
	for _, opt := range ruleOptionRe.FindAllStringSubmatch(options, -1) {
		value := strings.TrimSpace(opt[2])
		switch opt[1] {
		case "msg":
			value = strings.TrimSuffix(strings.TrimPrefix(value, `"`), `"`)
			rule.Message = strings.NewReplacer(`\"`, `"`, `\;`, `;`, `\\`, `\`).Replace(value)
		case "rev":
			rule.Rev, _ = strconv.Atoi(value)
		case "classtype":
			rule.Classtype = value
		case "reference":
			kind, ref, ok := strings.Cut(value, ",")
			if !ok {
				continue
			}
			kind, ref = strings.TrimSpace(kind), strings.TrimSpace(ref)
			rule.References = append(rule.References, SuricataReference{Kind: kind, Value: ref, URL: referenceURL(kind, ref)})
		}
	}
	return rule
}

// referenceURL is where a reference of a known kind is read, as Suricata's
// own reference.config names them. Only https links are made.
func referenceURL(kind, value string) string {
	switch strings.ToLower(kind) {
	case "url":
		v := strings.TrimPrefix(strings.TrimPrefix(value, "http://"), "https://")
		return "https://" + v
	case "cve":
		return "https://nvd.nist.gov/vuln/detail/CVE-" + strings.TrimPrefix(strings.ToUpper(value), "CVE-")
	case "bugtraq":
		return "https://www.securityfocus.com/bid/" + value
	case "md5", "et_id":
		return ""
	}
	return ""
}
