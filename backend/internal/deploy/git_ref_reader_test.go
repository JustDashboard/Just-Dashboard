package deploy

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// gitRefHost is an HTTPS Git host that answers ls-refs with answer.
func gitRefHost(t *testing.T, answer http.HandlerFunc) (*gitRefReader, string, *atomic.Int32) {
	t.Helper()
	asked := &atomic.Int32{}
	host := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		answer(w, r)
	}))
	t.Cleanup(host.Close)
	r := newGitRefReader()
	r.client.Transport = host.Client().Transport
	return r, host.URL + "/acme/app.git", asked
}

func gitRefLines(lines ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", gitUploadPackResult)
		for _, line := range lines {
			_, _ = io.WriteString(w, gitPacket(line))
		}
		_, _ = io.WriteString(w, gitPacketFlush)
	}
}

var (
	gitRefOne = strings.Repeat("a", 40)
	gitRefTwo = strings.Repeat("b", 40)
)

func TestABranchIsReadOverGitsProtocol(t *testing.T) {
	r, remote, _ := gitRefHost(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		want := "0014command=ls-refs\n0001" + gitPacket("ref-prefix refs/heads/main\n") + "0000"
		if r.Method != http.MethodPost || r.URL.Path != "/acme/app.git/git-upload-pack" || string(body) != want ||
			r.Header.Get("Git-Protocol") != "version=2" || r.Header.Get("Authorization") != "Basic abc" {
			t.Errorf("asked %s %s with %q and %v", r.Method, r.URL.Path, body, r.Header)
		}
		// The prefix matches a longer name too.
		gitRefLines(gitRefTwo+" refs/heads/main-next\n", gitRefOne+" refs/heads/main\n")(w, r)
	})
	id, err := r.head(t.Context(), remote, "refs/heads/main", "Basic abc")
	if err != nil || id != gitRefOne {
		t.Fatalf("head %q, %v", id, err)
	}
}

func TestABranchTheRemoteDoesNotHaveIsNotFound(t *testing.T) {
	r, remote, _ := gitRefHost(t, gitRefLines(gitRefTwo+" refs/heads/main-next\n"))
	if _, err := r.head(t.Context(), remote, "refs/heads/main", ""); !errors.Is(err, ErrRefNotFound) {
		t.Fatalf("%v, want ErrRefNotFound", err)
	}
}

// Anything it does not recognise is git's to read, and stays so for a while.
func TestAnAnswerItDoesNotKnowIsLeftToGit(t *testing.T) {
	elsewhere := httptest.NewTLSServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		t.Errorf("a redirect was followed, with %q", r.Header.Get("Authorization"))
	}))
	t.Cleanup(elsewhere.Close)
	result := func(body string) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", gitUploadPackResult)
			_, _ = io.WriteString(w, body)
		}
	}
	for name, answer := range map[string]http.HandlerFunc{
		"refused":      func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnauthorized) },
		"gone":         func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) },
		"redirect":     func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, elsewhere.URL, http.StatusFound) },
		"a web page":   func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "<html>") },
		"an old host":  result(gitPacket("ERR unknown command\n") + gitPacketFlush),
		"cut short":    result(gitPacket(gitRefOne + " refs/heads/main\n")),
		"no length":    result("zzzz"),
		"a delimiter":  result(gitPacketDelimiter + gitPacketFlush),
		"empty answer": result(""),
	} {
		t.Run(name, func(t *testing.T) {
			r, remote, asked := gitRefHost(t, answer)
			now := time.Now()
			r.now = func() time.Time { return now }
			for range 3 {
				if id, err := r.head(t.Context(), remote, "refs/heads/main", "Basic abc"); !errors.Is(err, errAskGit) || id != "" {
					t.Fatalf("head %q, %v", id, err)
				}
			}
			if asked.Load() != 1 {
				t.Fatalf("the remote was asked %d times in a row", asked.Load())
			}
			now = now.Add(gitRefReaderLeft)
			_, _ = r.head(t.Context(), remote, "refs/heads/main", "Basic abc")
			if asked.Load() != 2 {
				t.Fatal("the remote was never tried again")
			}
		})
	}
	r := newGitRefReader()
	if _, err := r.head(t.Context(), "ssh://git@example.test/acme/app.git", "refs/heads/main", ""); !errors.Is(err, errAskGit) {
		t.Fatalf("an SSH remote: %v", err)
	}
}

// Behind a proxy only git goes through, a remote asked directly would be a host
// this server may not reach, or a connection its operator did not want made.
func TestARemoteBehindAProxyOnlyGitKnowsIsLeftToGit(t *testing.T) {
	for name, c := range map[string]struct {
		env   map[string]string
		asked int32
	}{
		"none":             {map[string]string{}, 1},
		"for everything":   {map[string]string{"ALL_PROXY": "socks5h://127.0.0.1:1"}, 0},
		"in small letters": {map[string]string{"all_proxy": "http://127.0.0.1:1"}, 0},
		"one Go knows too": {map[string]string{"ALL_PROXY": "http://127.0.0.1:1", "HTTPS_PROXY": "http://127.0.0.1:2"}, 1},
	} {
		t.Run(name, func(t *testing.T) {
			for _, key := range []string{"ALL_PROXY", "all_proxy", "HTTPS_PROXY", "https_proxy"} {
				t.Setenv(key, c.env[key])
			}
			r, remote, asked := gitRefHost(t, gitRefLines(gitRefOne+" refs/heads/main\n"))
			id, err := r.head(t.Context(), remote, "refs/heads/main", "")
			if asked.Load() != c.asked || c.asked == 0 && !errors.Is(err, errAskGit) || c.asked == 1 && id != gitRefOne {
				t.Fatalf("asked %d times: %q, %v", asked.Load(), id, err)
			}
		})
	}
}

func TestAWatchedSourceFallsBackToGit(t *testing.T) {
	directory := t.TempDir()
	script := "#!/bin/sh\nprintf '%s\\t%s\\n' " + gitRefTwo + " refs/heads/main\n"
	if err := os.WriteFile(directory+"/git", []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", directory+":"+os.Getenv("PATH"))
	refuse := &atomic.Bool{}
	r, remote, _ := gitRefHost(t, func(w http.ResponseWriter, r *http.Request) {
		if refuse.Load() {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		if r.Header.Get("Authorization") != gitBasicAuthorization("127.0.0.1", "token") {
			t.Errorf("authorization %q", r.Header.Get("Authorization"))
		}
		gitRefLines(gitRefOne+" refs/heads/main\n")(w, r)
	})
	analyzer := NewHostSourceAnalyzer(nil, nil, t.TempDir(), nil, credentialReaderFake{material: CredentialMaterial{Kind: CredentialGitBearer, Secret: "token"}})
	source := DraftSourceConfig{Kind: SourceGit, Mode: SourceModeGitURL, URL: remote, Ref: "main", CredentialID: 1}
	if err := canonicalSourceConfig(source).ValidateForDeployment(); err != nil {
		t.Fatal(err)
	}
	direct := directRevisions{HostSourceAnalyzer: analyzer, refs: r}
	if id, err := direct.ResolveGitRevision(t.Context(), source); err != nil || id != gitRefOne {
		t.Fatalf("direct: %q, %v", id, err)
	}
	refuse.Store(true)
	if id, err := direct.ResolveGitRevision(t.Context(), source); err != nil || id != gitRefTwo {
		t.Fatalf("after a bad answer: %q, %v; want git's", id, err)
	}
}

// TestLiveABranchReadsAsGitReadsIt asks a public host both ways.
func TestLiveABranchReadsAsGitReadsIt(t *testing.T) {
	remote := os.Getenv("JD_GIT_REFS_LIVE")
	if remote == "" {
		t.Skip("set JD_GIT_REFS_LIVE to a public HTTPS repository with a main or master branch")
	}
	r := newGitRefReader()
	found := 0
	for _, ref := range []string{"refs/heads/main", "refs/heads/master", "refs/heads/no-such-branch-here"} {
		started := time.Now()
		id, err := r.head(context.Background(), remote, ref, "")
		took := time.Since(started)
		out, _ := exec.Command("git", "ls-remote", "--refs", remote, ref).Output()
		want, _, _ := strings.Cut(string(out), "\t")
		if id != want || (want == "" && !errors.Is(err, ErrRefNotFound)) {
			t.Errorf("%s: %q, %v; git says %q", ref, id, err, want)
		}
		if want != "" {
			found++
		}
		t.Logf("%s in %s", ref, took)
	}
	if found == 0 {
		t.Error("no branch was read")
	}
}
