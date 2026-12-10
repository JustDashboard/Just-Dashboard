package dockerx

import (
	"regexp"
	"strings"
)

// A URL's password, as the rules below read one: in scheme://user:password@host,
// and in user:password@host written without a scheme, as a Go MySQL DSN
// (app:pw@tcp(db:3306)/app), a proxy setting (--proxy=user:pass@proxy:3128)
// or a UNC path (//user:pass@server/share) has it. The frontend's copy (container-env.ts, urlPasswords) reads the same,
// and testdata/credentials.json holds the two to the same answers.
//
// A value is read a word at a time, a word running to whitespace
// (commandSpace). In a word, the password runs from the ":" after the user to
// the word's last "@", since a password is often not encoded: an "@" (p@ss),
// a "/" (base64 has one), a quote, a "#" or a "?" stays inside it, and so does
// an "@" in the user (Azure's user@server). Of the places a password could
// start, the earliest is taken, so what is hidden is never less than any one
// reading would hide:
//
//   - after a scheme's "://", the user runs to the first ":" and has no "/".
//     So a path's "a:b@c" is not a user and a password, but
//     https://host:8080/@scope is read as one: that hides a port and a path
//     from a reader below system.admin, the cheap side to err on;
//   - without a scheme, the user starts the word or follows one of =,;"'(,
//     or a "//" that does (a UNC path's //user:password@server/share, a URL
//     written without its scheme), and holds none of :/@"'=,;() or a
//     space. A "//" after its ":" is a URL's
//     authority (read above), and mailto:, sip: and the other schemes written
//     without "//" (notCredentials) name an address, not a user. Nor is one
//     letter before ":\" or ":/" a user: it is a Windows drive
//     (C:\app\node_modules\@types, C:/art/logo@2x.png), and a path follows.
//
// What follows a word's last "@" as an image's digest (nginx:1.25@sha256:…)
// is no host, and such a word holds no password. Nor does a password that is
// empty, already withheld, or only a reference to the variable holding one
// ($DB_PASSWORD, ${DB_PASSWORD}).
//
// Linear in the value's length: each word is read for its last "@" once, the
// places a password could start are each read once, and the user before each
// is disjoint from the others'.

// notCredentials are the schemes written without "//" whose scheme:x@y is an
// address, not a user and a password.
var notCredentials = []string{"mailto", "sip", "sips", "xmpp", "im", "pres", "tel"}

// digestAlgorithms start what follows the "@" of an image's digest.
var digestAlgorithms = []string{"sha256:", "sha384:", "sha512:"}

// envReference is a value that only names another variable ($VAR, ${VAR}):
// it says where a password is kept, not what it is.
var envReference = regexp.MustCompile(`^\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$`)

// urlPasswords are the passwords in text as [start, end) byte offsets, in
// order: one at most for each word. mask is the placeholder already standing
// for one, which is not a password to withhold again.
func urlPasswords(text, mask string) [][2]int {
	if strings.IndexByte(text, '@') < 0 {
		return nil
	}
	var spans [][2]int
	for i := 0; i < len(text); {
		for i < len(text) && isCommandSpace(text[i]) {
			i++
		}
		start := i
		for i < len(text) && !isCommandSpace(text[i]) {
			i++
		}
		if from, to, ok := wordPassword(text[start:i], mask); ok {
			spans = append(spans, [2]int{start + from, start + to})
		}
	}
	return spans
}

// wordPassword is where the password in one word starts and ends.
func wordPassword(word, mask string) (int, int, bool) {
	at := strings.LastIndexByte(word, '@')
	if at < 0 || hasAnyPrefix(word[at+1:], digestAlgorithms) {
		return 0, 0, false
	}
	from := schemePassword(word, at, mask)
	for u := 0; u < at; u++ {
		if from >= 0 && u >= from {
			break
		}
		if u > 0 && strings.IndexByte(`=,;"'(`, word[u-1]) < 0 {
			continue
		}
		// A UNC path (//user:password@server/share, as a CIFS volume's device
		// may be written) or a URL without its scheme opens with "//": the
		// user follows it, as it follows a scheme's "://".
		user := u
		if strings.HasPrefix(word[u:at], "//") {
			user = u + 2
		}
		colon := user
		for colon < at && !isNotUserChar(word[colon]) {
			colon++
		}
		if colon == user || word[colon] != ':' || strings.HasPrefix(word[colon+1:], "//") ||
			isDrive(word, user, colon) || isAnyFold(word[user:colon], notCredentials) ||
			!isPassword(word[colon+1:at], mask) {
			continue
		}
		// The first that reads is the earliest of its kind.
		if from < 0 || colon+1 < from {
			from = colon + 1
		}
		break
	}
	if from < 0 {
		return 0, 0, false
	}
	return from, at, true
}

// schemePassword is where the password after a scheme's "://" starts, for
// the first scheme in word[:at] that has one, or -1.
func schemePassword(word string, at int, mask string) int {
	for i := 0; i < at; {
		k := strings.Index(word[i:at], "://")
		if k < 0 {
			return -1
		}
		authority := i + k + 3
		i = authority
		if !hasScheme(word[:authority-3]) {
			continue
		}
		colon := strings.IndexByte(word[authority:at], ':')
		if colon < 0 {
			// Every later "://" has a ":" of its own.
			return -1
		}
		if strings.IndexByte(word[authority:authority+colon], '/') >= 0 {
			continue
		}
		if password := authority + colon + 1; isPassword(word[password:at], mask) {
			return password
		}
	}
	return -1
}

// hasScheme reports whether before ends in a URL's scheme: letters, digits,
// "+", "." and "-", one of them a letter.
func hasScheme(before string) bool {
	for i := len(before) - 1; i >= 0; i-- {
		c := before[i]
		switch {
		case (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z'):
			return true
		case (c >= '0' && c <= '9') || c == '+' || c == '.' || c == '-':
		default:
			return false
		}
	}
	return false
}

// isDrive reports whether word[u:colon] is a Windows drive's letter: one
// ASCII letter, and a path's "\" or "/" after the colon.
func isDrive(word string, u, colon int) bool {
	c := word[u]
	return colon-u == 1 && ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) &&
		colon+1 < len(word) && (word[colon+1] == '\\' || word[colon+1] == '/')
}

// isNotUserChar ends the user of a password written without a scheme.
func isNotUserChar(c byte) bool {
	return isCommandSpace(c) || strings.IndexByte(`:/@"'=,;()`, c) >= 0
}

// isPassword is a password that is there, is not already withheld, and is
// not only a reference to the variable that holds it.
func isPassword(password, mask string) bool {
	return password != "" && password != mask && password != RedactedEnvValue &&
		!envReference.MatchString(password)
}

func hasAnyPrefix(s string, prefixes []string) bool {
	for _, prefix := range prefixes {
		if strings.HasPrefix(s, prefix) {
			return true
		}
	}
	return false
}

// isAnyFold reports whether s is one of words, lower-case ASCII, read
// without regard to ASCII case. Only ASCII is folded, as the frontend's copy
// folds it: Unicode folding reads "ſip" as "sip".
func isAnyFold(s string, words []string) bool {
	for _, word := range words {
		if len(s) != len(word) {
			continue
		}
		same := true
		for k := 0; k < len(s) && same; k++ {
			c := s[k]
			if c >= 'A' && c <= 'Z' {
				c += 'a' - 'A'
			}
			same = c == word[k]
		}
		if same {
			return true
		}
	}
	return false
}

// HasURLPassword reports whether a value carries a URL with a password in it,
// or user:password@host without a scheme (urlPasswords).
func HasURLPassword(value string) bool {
	return len(urlPasswords(value, RedactedEnvValue)) > 0
}

// IsSecretEnv reports whether an environment variable holds a credential: by
// its name, or by what its value carries whatever the variable is called,
// read as a command line is (maskCommandText). DATABASE_URL is in the name
// list because a connection string is the commonest way a password reaches a
// screen, but REDIS_URL, a broker's address or a webhook under any other name
// carries one just the same, and so do REDIS_ARGS=--requirepass x and
// JAVA_OPTS=-Djavax.net.ssl.keyStorePassword=x, which reach the process's
// command line, withheld there, as they are.
func IsSecretEnv(name, value string) bool {
	if IsSecretEnvKey(name) {
		return true
	}
	_, masked := maskCommandText(value, RedactedEnvValue, nil)
	return masked > 0
}

// KeysNotRedacted keeps the keys whose variable in env, already redacted, was
// left as it was. Below system.admin a hidden value is hidden on the
// container and its image alike, and saying the two are equal would still say
// something about it (that a password is the image's published default), so
// such a variable is left among the container's own.
func KeysNotRedacted(keys, env []string) []string {
	hidden := map[string]bool{}
	for _, entry := range env {
		if name, value, ok := strings.Cut(entry, "="); ok && value == RedactedEnvValue {
			hidden[name] = true
		}
	}
	out := make([]string, 0, len(keys))
	for _, key := range keys {
		if !hidden[key] {
			out = append(out, key)
		}
	}
	return out
}
