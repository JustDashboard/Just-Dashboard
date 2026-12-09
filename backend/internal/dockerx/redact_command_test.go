package dockerx

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// credentialVectors is testdata/credentials.json, which the frontend's
// container-env.test.js reads too: what the server withholds below
// system.admin and what the page masks on screen are the same answers.
type credentialVectors struct {
	Mask      string   `json:"mask"`
	EnvHints  []string `json:"envHints"`
	FlagHints []string `json:"flagHints"`
	Clients   []struct {
		Programs     []string `json:"programs"`
		Flag         string   `json:"flag"`
		AttachedOnly bool     `json:"attachedOnly"`
		Userinfo     bool     `json:"userinfo"`
	} `json:"clients"`
	Env []struct {
		Name   string `json:"name"`
		Value  string `json:"value"`
		Secret bool   `json:"secret"`
	} `json:"env"`
	Flags struct {
		Secret []string `json:"secret"`
		Plain  []string `json:"plain"`
	} `json:"flags"`
	Words []struct {
		Name   string   `json:"name"`
		Words  []string `json:"words"`
		Out    []string `json:"out"`
		Masked int      `json:"masked"`
	} `json:"words"`
	Texts []struct {
		Name   string `json:"name"`
		Text   string `json:"text"`
		Out    string `json:"out"`
		Masked int    `json:"masked"`
	} `json:"texts"`
	Labels []struct {
		Name   string `json:"name"`
		Label  string `json:"label"`
		Value  string `json:"value"`
		Out    string `json:"out"`
		Masked int    `json:"masked"`
	} `json:"labels"`
	// URLs are read as texts are, and each says whether HasURLPassword
	// finds a password in it: masked is 1 or 0.
	URLs []struct {
		Name   string `json:"name"`
		Text   string `json:"text"`
		Out    string `json:"out"`
		Masked int    `json:"masked"`
	} `json:"urls"`
}

func readCredentialVectors(t *testing.T) credentialVectors {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("testdata", "credentials.json"))
	if err != nil {
		t.Fatal(err)
	}
	var v credentialVectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestTheCredentialListsAreTheSharedOnes(t *testing.T) {
	v := readCredentialVectors(t)
	if v.Mask != RedactedEnvValue {
		t.Errorf("mask = %q, want %q", v.Mask, RedactedEnvValue)
	}
	if !slices.Equal(v.EnvHints, secretEnvHints) {
		t.Errorf("envHints = %q, want secretEnvHints %q", v.EnvHints, secretEnvHints)
	}
	if !slices.Equal(v.FlagHints, secretFlagHints) {
		t.Errorf("flagHints = %q, want secretFlagHints %q", v.FlagHints, secretFlagHints)
	}
	if len(v.Clients) != len(clientPasswordFlags) {
		t.Fatalf("clients: %d in the file, %d here", len(v.Clients), len(clientPasswordFlags))
	}
	for i, want := range clientPasswordFlags {
		got := v.Clients[i]
		if !slices.Equal(got.Programs, want.programs) || got.Flag != want.flag ||
			got.AttachedOnly != want.attachedOnly || got.Userinfo != want.userinfo {
			t.Errorf("client %d = %+v, want %+v", i, got, want)
		}
	}
}

func TestTheSharedCredentialVectors(t *testing.T) {
	v := readCredentialVectors(t)
	if len(v.Words)+len(v.Texts)+len(v.Labels) < 60 || len(v.URLs) < 30 {
		t.Fatalf("too few vectors to mean anything: %d, %d URLs", len(v.Words)+len(v.Texts)+len(v.Labels), len(v.URLs))
	}
	for _, e := range v.Env {
		if got := IsSecretEnv(e.Name, e.Value); got != e.Secret {
			t.Errorf("IsSecretEnv(%q, %q) = %v, want %v", e.Name, e.Value, got, e.Secret)
		}
	}
	for _, flag := range v.Flags.Secret {
		if !IsSecretFlag(flag) {
			t.Errorf("IsSecretFlag(%q) = false, want true", flag)
		}
	}
	for _, flag := range v.Flags.Plain {
		if IsSecretFlag(flag) {
			t.Errorf("IsSecretFlag(%q) = true, want false", flag)
		}
	}
	for _, c := range v.Words {
		t.Run("words/"+c.Name, func(t *testing.T) {
			before := slices.Clone(c.Words)
			got, masked := maskCommandWords(c.Words, v.Mask)
			if !slices.Equal(got, c.Out) || masked != c.Masked {
				t.Errorf("maskCommandWords(%q)\n got %q (%d)\nwant %q (%d)", c.Words, got, masked, c.Out, c.Masked)
			}
			if !slices.Equal(c.Words, before) {
				t.Errorf("the argv given was written to: %q", c.Words)
			}
		})
	}
	for _, c := range v.Texts {
		t.Run("text/"+c.Name, func(t *testing.T) {
			got, masked := maskCommandText(c.Text, v.Mask, nil)
			if got != c.Out || masked != c.Masked {
				t.Errorf("maskCommandText(%q)\n got %q (%d)\nwant %q (%d)", c.Text, got, masked, c.Out, c.Masked)
			}
		})
	}
	for _, c := range v.URLs {
		t.Run("url/"+c.Name, func(t *testing.T) {
			got, masked := maskCommandText(c.Text, v.Mask, nil)
			if got != c.Out || masked != c.Masked {
				t.Errorf("maskCommandText(%q)\n got %q (%d)\nwant %q (%d)", c.Text, got, masked, c.Out, c.Masked)
			}
			if found := HasURLPassword(c.Text); found != (c.Masked > 0) {
				t.Errorf("HasURLPassword(%q) = %v, want %v", c.Text, found, c.Masked > 0)
			}
			// What was hidden is hidden for good: read again, nothing is.
			if again, n := maskCommandText(got, v.Mask, nil); again != got || n != 0 {
				t.Errorf("maskCommandText(%q) again = %q (%d)", got, again, n)
			}
		})
	}
	for _, c := range v.Labels {
		t.Run("label/"+c.Name, func(t *testing.T) {
			got, masked := maskLabelValue(c.Label, c.Value, v.Mask)
			if got != c.Out || masked != c.Masked {
				t.Errorf("maskLabelValue(%q, %q) = %q (%d), want %q (%d)", c.Label, c.Value, got, masked, c.Out, c.Masked)
			}
		})
	}
}

// Every vector that masks something proves the secret it held is gone, not
// only that the text came out as written down.
func TestNoVectorKeepsItsSecret(t *testing.T) {
	v := readCredentialVectors(t)
	for _, c := range v.Words {
		if c.Masked == 0 {
			continue
		}
		joined := strings.Join(c.Out, " ")
		for _, word := range []string{"s3cret", "abc123", "ghp_example", "queue-pass", "Str0ng", "apr1"} {
			if strings.Contains(strings.Join(c.Words, " "), word) && strings.Contains(joined, word) {
				t.Errorf("%s: %q still holds %q", c.Name, joined, word)
			}
		}
	}
}

func TestMaskLabelsCopiesOnlyWhenItHides(t *testing.T) {
	plain := map[string]string{"com.docker.compose.project": "shop"}
	if got := MaskLabels(plain); got["com.docker.compose.project"] != "shop" || len(got) != 1 {
		t.Fatalf("MaskLabels(plain) = %v", got)
	}
	labels := map[string]string{
		"traefik.http.middlewares.auth.basicauth.users": "admin:hash",
		"com.docker.compose.project":                    "shop",
	}
	got := MaskLabels(labels)
	if got["traefik.http.middlewares.auth.basicauth.users"] != RedactedEnvValue || got["com.docker.compose.project"] != "shop" {
		t.Fatalf("MaskLabels = %v", got)
	}
	// The listing and the inspect cache share their maps with every reader.
	if labels["traefik.http.middlewares.auth.basicauth.users"] != "admin:hash" {
		t.Fatal("MaskLabels wrote to the map it was given")
	}
	if MaskLabels(nil) != nil {
		t.Fatal("MaskLabels(nil) is not nil")
	}
}

func TestMaskCommandWordsKeepsNil(t *testing.T) {
	if MaskCommandWords(nil) != nil {
		t.Fatal("a nil argv came back as something")
	}
	if got := MaskCommandWords([]string{}); got == nil || len(got) != 0 {
		t.Fatalf("an empty argv = %#v", got)
	}
}

func TestHoldsMask(t *testing.T) {
	if !HoldsMask("--password="+RedactedEnvValue) || HoldsMask("--password=x") {
		t.Fatal("HoldsMask")
	}
}
