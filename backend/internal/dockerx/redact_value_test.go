package dockerx

import (
	"slices"
	"testing"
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
