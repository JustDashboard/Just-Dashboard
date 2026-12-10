package dockerx

import (
	"strconv"
	"strings"
)

// defaultHistoryShell is the shell a Linux image's RUN steps run under until
// a SHELL step sets another.
const defaultHistoryShell = "/bin/sh -c"

// historyShell is the shell a SHELL step sets, as its history line records
// it: `SHELL [/bin/bash -o pipefail -c]`, the argv's words joined by spaces.
func historyShell(line string) (string, bool) {
	body, ok := strings.CutPrefix(line, "SHELL [")
	if !ok {
		return "", false
	}
	body, ok = strings.CutSuffix(strings.TrimSuffix(body, " # buildkit"), "]")
	body = strings.TrimSpace(body)
	return body, ok && body != ""
}

// withholdHistory withholds the credentials an image's history carries, each
// line read as the instruction it records. Docker lists the newest step
// first, and a RUN is read under the shell the SHELL steps before it set, so
// the lines are read oldest first. The layers given are not written to.
func withholdHistory(layers []ImageLayer) []ImageLayer {
	out := make([]ImageLayer, len(layers))
	shell := defaultHistoryShell
	for i := len(layers) - 1; i >= 0; i-- {
		layer := layers[i]
		if set, ok := historyShell(layer.CreatedBy); ok {
			shell = set
		}
		layer.CreatedBy = maskHistoryLine(layer.CreatedBy, shell)
		out[i] = layer
	}
	return out
}

// maskHistoryLine withholds the credentials on one history line, under the
// shell its RUN ran in. A builder records ENV, ARG and LABEL with their
// values unquoted, and a RUN's build arguments the same way (`ENV
// SECRET_PHRASE=correct horse battery`, `RUN |1 NOTE=two words /bin/sh -c
// …`). Read as a command line, which ends a value at its first space, a
// credential's name hid only the value's first word; each assignment is read
// whole instead.
func maskHistoryLine(line, shell string) string {
	verb, body, found := strings.Cut(line, " ")
	if found {
		switch verb {
		case "ENV", "ARG":
			return verb + " " + maskAssignments(body, false)
		case "LABEL":
			return verb + " " + maskAssignments(body, true)
		case "RUN":
			if masked, ok := maskBuildArguments(body, shell); ok {
				return verb + " " + masked
			}
		}
	}
	return MaskCommandText(line)
}

// maskBuildArguments withholds a RUN made with build arguments in scope:
// `|2 A=1 B=two words /bin/sh -c cmd`, the count, that many assignments,
// then the command. The arguments run up to the shell that runs the command
// (the one in force, or the default a base image's steps ran under). A RUN
// in exec form has no shell in front of its command, and Docker leaves no
// way to tell a space in its last argument from the command's first, so
// that argument is one word, as the page reads it (`layerInstruction`).
// False when the line is not that shape.
func maskBuildArguments(body, shell string) (string, bool) {
	head, rest, found := strings.Cut(body, " ")
	count, err := strconv.Atoi(strings.TrimPrefix(head, "|"))
	if !found || !strings.HasPrefix(head, "|") || err != nil || count <= 0 {
		return "", false
	}
	end := -1
	for _, sh := range []string{shell, defaultHistoryShell} {
		if at := strings.Index(rest, " "+sh+" "); at >= 0 && (end < 0 || at < end) {
			end = at
		}
	}
	if end < 0 {
		starts := assignmentStarts(rest, false, count)
		if len(starts) < count {
			return "", false
		}
		last := starts[count-1]
		eq := strings.IndexByte(rest[last:], '=')
		if eq < 0 {
			return "", false
		}
		end = len(rest)
		if space := strings.IndexByte(rest[last+eq:], ' '); space >= 0 {
			end = last + eq + space
		}
	}
	return head + " " + maskAssignments(rest[:end], false) + MaskCommandText(rest[end:]), true
}

// maskAssignments withholds each `NAME=value` in a run of them, its value
// whole: a variable's by IsSecretEnv, a label's as MaskLabels reads one.
// An assignment runs to where the next one starts (assignmentStarts).
func maskAssignments(text string, label bool) string {
	starts := assignmentStarts(text, label, -1)
	var b strings.Builder
	for i, start := range starts {
		end := len(text)
		if i+1 < len(starts) {
			end = starts[i+1] - 1
		}
		if i > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(maskAssignment(text[start:end], label))
	}
	return b.String()
}

func maskAssignment(part string, label bool) string {
	name, value, found := strings.Cut(part, "=")
	if !found || name == "" || value == "" {
		return MaskCommandText(part)
	}
	if label {
		masked, _ := maskLabelValue(name, value, RedactedEnvValue)
		return name + "=" + masked
	}
	if IsSecretEnv(name, value) {
		return name + "=" + RedactedEnvValue
	}
	return part
}

// assignmentStarts is where each assignment in a run of them starts: the
// first at 0, and each other where a space meets a name and its `=` (a
// variable's name, or a label's, which may hold dots and dashes). It stops
// once it has found limit of them, when limit is above zero. Linear: the name
// after a space is read once, up to its `=` or the first byte no name holds.
func assignmentStarts(text string, label bool, limit int) []int {
	starts := []int{0}
	for i := 0; i < len(text) && (limit <= 0 || len(starts) < limit); i++ {
		if text[i] != ' ' {
			continue
		}
		j := i + 1
		if j < len(text) && isNameStart(text[j]) {
			for j < len(text) && isAssignmentNameChar(text[j], label) {
				j++
			}
			if j < len(text) && text[j] == '=' {
				starts = append(starts, i+1)
			}
		}
		i = j - 1
	}
	return starts
}

func isAssignmentNameChar(c byte, label bool) bool {
	if label {
		return isNameChar(c)
	}
	return isNameStart(c) || (c >= '0' && c <= '9')
}

// MaskBuildTrigger withholds the credentials in one ONBUILD trigger, which an
// image keeps as its Dockerfile wrote it: `ENV SECRET="a b"`, `ENV
// SECRET=a\ b`, or the old form `ENV SECRET a b`. Read as a command line, the
// escaped value was hidden to its first space and the old form not at all.
// ENV, ARG and LABEL are read by the Dockerfile's own rules instead (a value
// runs to the first space outside quotes and not escaped; the old form's
// value is everything after its name), so a credential is withheld whole.
// Any other trigger is a command line (MaskCommandText).
func MaskBuildTrigger(line string) string {
	text := strings.TrimSpace(line)
	verb, body, found := strings.Cut(text, " ")
	kind := strings.ToUpper(verb)
	if !found || (kind != "ENV" && kind != "ARG" && kind != "LABEL") {
		return MaskCommandText(line)
	}
	body = strings.TrimLeft(body, " \t")
	words := dockerfileWords(body)
	if len(words) == 0 {
		return line
	}
	if first := body[words[0][0]:words[0][1]]; kind == "ENV" && !strings.Contains(first, "=") {
		value := strings.TrimSpace(body[words[0][1]:])
		if value != "" && IsSecretEnv(strings.Trim(first, `"'`), value) {
			return verb + " " + first + " " + RedactedEnvValue
		}
		return line
	}
	var b strings.Builder
	copied := 0
	for _, w := range words {
		name, value, ok := strings.Cut(body[w[0]:w[1]], "=")
		bare := strings.Trim(name, `"'`)
		if !ok || bare == "" || value == "" || strings.Trim(value, `"'`) == "" {
			continue
		}
		secret := false
		if kind == "LABEL" {
			_, n := maskLabelValue(bare, value, RedactedEnvValue)
			secret = n > 0
		} else {
			secret = IsSecretEnv(bare, value)
		}
		if secret {
			b.WriteString(body[copied:w[0]])
			b.WriteString(name + "=" + RedactedEnvValue)
			copied = w[1]
		}
	}
	if copied == 0 {
		return line
	}
	b.WriteString(body[copied:])
	return verb + " " + b.String()
}

// dockerfileWords is where each word of an instruction's arguments starts and
// ends, by the Dockerfile's rules: words part at a space or tab outside
// quotes, and a backslash keeps the character after it (outside single
// quotes). One pass.
func dockerfileWords(text string) [][2]int {
	var words [][2]int
	start := -1
	var quote byte
	for i := 0; i < len(text); i++ {
		c := text[i]
		if quote == 0 && (c == ' ' || c == '\t') {
			if start >= 0 {
				words = append(words, [2]int{start, i})
				start = -1
			}
			continue
		}
		if start < 0 {
			start = i
		}
		switch {
		case c == '\\' && quote != '\'':
			i++
		case quote != 0:
			if c == quote {
				quote = 0
			}
		case c == '"' || c == '\'':
			quote = c
		}
	}
	if start >= 0 {
		words = append(words, [2]int{start, len(text)})
	}
	return words
}
