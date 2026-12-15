package dockerx

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// A URL's password is a credential whatever the variable is called; a URL
// without one, or one that only names another variable, is not.
func TestIsSecretEnvReadsAURLsPasswordWhateverTheName(t *testing.T) {
	secret := map[string]string{
		"CACHE_URL":         "redis://:url-pass@cache:6379/0",
		"CELERY_BROKER_URL": "amqp://jobs:queue-pass@mq:5672//",
		"UPSTREAM":          "postgres://app:p@ss@db:5432/app",
		"JD_MASTER_KEY":     "a33fe23634b81b45",
	}
	for name, value := range secret {
		if !IsSecretEnv(name, value) {
			t.Errorf("IsSecretEnv(%q, %q) = false, want true", name, value)
		}
	}
	plain := map[string]string{
		"UPSTREAM":  "https://upstream.example.test/api",
		"MIRROR":    "https://user@mirror.example.test/",
		"CACHE_URL": "redis://:${CACHE_PASSWORD}@cache:6379",
		"HOME":      "/data",
	}
	for name, value := range plain {
		if IsSecretEnv(name, value) {
			t.Errorf("IsSecretEnv(%q, %q) = true, want false", name, value)
		}
	}
}

func TestRedactEnvHidesAURLsPassword(t *testing.T) {
	out := RedactEnv([]string{"CACHE_URL=redis://:url-pass@cache:6379/0", "HOME=/data"})
	if want := []string{"CACHE_URL=" + RedactedEnvValue, "HOME=/data"}; !slices.Equal(out, want) {
		t.Fatalf("RedactEnv = %v, want %v", out, want)
	}
}

func TestKeysNotRedactedDropsWhatWasHidden(t *testing.T) {
	env := RedactEnv([]string{"PATH=/bin", "CACHE_URL=redis://:pw@cache", "API_TOKEN=t"})
	got := KeysNotRedacted([]string{"PATH", "CACHE_URL", "API_TOKEN"}, env)
	if want := []string{"PATH"}; !slices.Equal(got, want) {
		t.Fatalf("KeysNotRedacted = %v, want %v", got, want)
	}
}

// Reading a value is linear in its length, however it is built: a process's
// command line is read for every process on each refresh of the list, and
// any account on the host chooses its own arguments; a container's labels and
// command are whatever it was given. Each shape here was once, or would be
// with a careless rule, read once for every place a value could start.
func TestReadingAValueIsLinear(t *testing.T) {
	// Half a megabyte: a quadratic reading of it takes many minutes.
	const size = 1 << 19
	for _, value := range []string{
		strings.Repeat("a://", size/4) + "@x",
		strings.Repeat("a:", size/2) + "@",
		strings.Repeat("://", size/3),
		strings.Repeat("a://b/", size/6) + "@",
		strings.Repeat("@", size),
		strings.Repeat("x:$A", size/4) + "@",
		strings.Repeat("=a:", size/3) + "@",
		strings.Repeat("=//a", size/4) + "@",
		strings.Repeat("=//", size/3) + "@",
		strings.Repeat(",//a:", size/5),
		strings.Repeat("a=", size/2),
		strings.Repeat("-a=", size/3),
		strings.Repeat("--x=a=", size/6),
		strings.Repeat("\"-a ", size/4),
		strings.Repeat("--password \"", size/12),
		"redis-cli " + strings.Repeat("-a ", size/3),
		strings.Repeat("Authorization: Bearer ", size/22),
		strings.Repeat("'Cookie: a=1; ", size/14),
		strings.Repeat(`{"password":"\`, size/14),
		strings.Repeat(`\"token\":\"`, size/12),
		strings.Repeat(`"a: `, size/4),
		strings.Repeat("password: ", size/10),
		strings.Repeat(`PASSWORD="\`, size/11),
	} {
		start := time.Now()
		HasURLPassword(value)
		MaskCommandText(value)
		MaskCommandWords([]string{"redis-cli", value})
		MaskLabels(map[string]string{"com.example.value": value})
		if took := time.Since(start); took > 5*time.Second {
			t.Errorf("a %d-byte value (%q…) took %v", len(value), value[:12], took)
		}
	}
}

// HasURLPassword reports whether a value carries a URL with a password in it,
// or user:password@host without a scheme (urlPasswords).
func HasURLPassword(value string) bool {
	return len(urlPasswords(value, RedactedEnvValue)) > 0
}
