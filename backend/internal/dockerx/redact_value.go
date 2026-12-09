package dockerx

import (
	"regexp"
	"strings"
)

// urlPassword finds the password in a URL, scheme://user:password@host, as
// its second group. It runs to the last "@" before the path, since an
// unencoded "@" in a password is common enough. Whitespace is spelled out so
// the frontend's copy (container-env.ts) stops at the same characters.
var urlPassword = regexp.MustCompile("([A-Za-z][A-Za-z0-9+.-]*://[^\t\n\v\f\r :/@\"'`]*:)([^\t\n\v\f\r /\"'`]+)@")

// envReference is a value that only names another variable ($VAR, ${VAR}):
// it says where a password is kept, not what it is.
var envReference = regexp.MustCompile(`^\$(\{[A-Za-z_][A-Za-z0-9_]*\}|[A-Za-z_][A-Za-z0-9_]*)$`)

// HasURLPassword reports whether a value carries a URL with a password in it.
func HasURLPassword(value string) bool {
	for _, match := range urlPassword.FindAllStringSubmatch(value, -1) {
		if !envReference.MatchString(match[2]) {
			return true
		}
	}
	return false
}

// IsSecretEnv reports whether an environment variable holds a credential: by
// its name, or by a URL's password in its value whatever it is called.
// DATABASE_URL is in the name list because a connection string is the
// commonest way a password reaches a screen, but REDIS_URL, a broker's address
// or a webhook under any other name carries one just the same.
func IsSecretEnv(name, value string) bool {
	return IsSecretEnvKey(name) || HasURLPassword(value)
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
