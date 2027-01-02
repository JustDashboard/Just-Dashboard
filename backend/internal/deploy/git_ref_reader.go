package deploy

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// gitRefReader asks an HTTPS Git remote where one branch points, in this
// process and over a connection it keeps.
//
// The branch watch asks that of every watched repository every five seconds,
// and asking with `git ls-remote` was three processes and a new TLS session
// each time: a third of the processor time of a dashboard nobody had open.
// The question is one small request of Git's protocol version 2 (ls-refs),
// and the answer one line.
//
// It is only ever a quicker way to the same answer. Whatever it does not
// recognise — a proxy in between, an older server, a redirect, a certificate
// only the host trusts, a refusal — is asked again with git, whose reading of
// it stands, and the remote is left to git for a while. So is every remote
// where git would go through a proxy this process does not know of.
type gitRefReader struct {
	client *http.Client
	now    func() time.Time
	// gitsProxy is that proxy: git takes ALL_PROXY where HTTPS_PROXY is not
	// set, and net/http reads only the second.
	gitsProxy bool
	mu        sync.Mutex
	// left is until when a remote is asked with git.
	left map[string]time.Time
}

// errAskGit is every answer that settles nothing.
var errAskGit = errors.New("the remote did not answer as Git's protocol version 2 does")

const (
	gitRefReaderWaits = 10 * time.Second
	gitRefReaderLeft  = 10 * time.Minute
	gitRefReaderBytes = 1 << 20
)

func newGitRefReader() *gitRefReader {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 4
	return &gitRefReader{
		client: &http.Client{
			Transport: transport,
			// The authorization is for the remote it was made for, and a
			// server that sends it elsewhere is git's to follow.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
		now: time.Now, left: map[string]time.Time{},
		gitsProxy: cmp.Or(os.Getenv("https_proxy"), os.Getenv("HTTPS_PROXY")) == "" &&
			cmp.Or(os.Getenv("all_proxy"), os.Getenv("ALL_PROXY")) != "",
	}
}

// head is the object id ref points at on the remote, ErrRefNotFound when the
// remote answered that it has no such ref, or errAskGit.
func (r *gitRefReader) head(ctx context.Context, remote, ref, authorization string) (string, error) {
	r.mu.Lock()
	left := r.now().Before(r.left[remote])
	r.mu.Unlock()
	if left {
		return "", errAskGit
	}
	id, err := r.ask(ctx, remote, ref, authorization)
	if errors.Is(err, errAskGit) && ctx.Err() == nil {
		r.mu.Lock()
		r.left[remote] = r.now().Add(gitRefReaderLeft)
		r.mu.Unlock()
	}
	return id, err
}

func (r *gitRefReader) ask(ctx context.Context, remote, ref, authorization string) (string, error) {
	if r.gitsProxy || !strings.HasPrefix(remote, "https://") || strings.ContainsAny(ref, "\n\x00") {
		return "", errAskGit
	}
	ctx, cancel := context.WithTimeout(ctx, gitRefReaderWaits)
	defer cancel()
	var body bytes.Buffer
	body.WriteString(gitPacket("command=ls-refs\n") + gitPacketDelimiter + gitPacket("ref-prefix "+ref+"\n") + gitPacketFlush)
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSuffix(remote, "/")+"/git-upload-pack", &body)
	if err != nil {
		return "", errAskGit
	}
	request.Header.Set("Content-Type", "application/x-git-upload-pack-request")
	request.Header.Set("Accept", gitUploadPackResult)
	request.Header.Set("Git-Protocol", "version=2")
	request.Header.Set("User-Agent", "git/2.0")
	if authorization != "" {
		request.Header.Set("Authorization", authorization)
	}
	response, err := r.client.Do(request)
	if err != nil {
		return "", errAskGit
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK || response.Header.Get("Content-Type") != gitUploadPackResult {
		return "", errAskGit
	}
	id, err := gitRefAnswer(io.LimitReader(response.Body, gitRefReaderBytes), ref)
	// Read to its end, or the connection is not kept.
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, gitRefReaderBytes))
	return id, err
}

const (
	gitUploadPackResult = "application/x-git-upload-pack-result"
	gitPacketFlush      = "0000"
	gitPacketDelimiter  = "0001"
)

// gitPacket is a line of the protocol: its length in four hexadecimal
// digits, those included, and the line.
func gitPacket(line string) string { return fmt.Sprintf("%04x%s", len(line)+4, line) }

// gitRefAnswer reads the refs a server listed, each `<id> <name>` with
// attributes after it, up to the flush that ends them. The prefix asked for
// also matches longer names, which are passed over.
func gitRefAnswer(body io.Reader, ref string) (string, error) {
	in := bufio.NewReader(body)
	found := ""
	for {
		var head [4]byte
		if _, err := io.ReadFull(in, head[:]); err != nil {
			return "", errAskGit
		}
		length, err := strconv.ParseUint(string(head[:]), 16, 16)
		if err != nil {
			return "", errAskGit
		}
		if length == 0 {
			break
		}
		if length <= 4 {
			return "", errAskGit
		}
		line := make([]byte, length-4)
		if _, err := io.ReadFull(in, line); err != nil {
			return "", errAskGit
		}
		fields := strings.Fields(string(line))
		if len(fields) < 2 || !validGitObjectID(fields[0]) {
			return "", errAskGit
		}
		if fields[1] == ref {
			found = fields[0]
		}
	}
	if found == "" {
		return "", ErrRefNotFound
	}
	return found, nil
}

// directRevisions resolves a source's branch with a gitRefReader, and with
// the analyzer's own git where that settles nothing.
type directRevisions struct {
	*HostSourceAnalyzer
	refs *gitRefReader
}

func (d directRevisions) ResolveGitRevision(ctx context.Context, source DraftSourceConfig) (string, error) {
	id, err := d.head(ctx, source)
	if errors.Is(err, errAskGit) {
		return d.HostSourceAnalyzer.ResolveGitRevision(ctx, source)
	}
	return id, err
}

func (d directRevisions) head(ctx context.Context, source DraftSourceConfig) (string, error) {
	source = canonicalSourceConfig(source)
	if source.ValidateForDeployment() != nil || !IsRemoteGitSource(source) {
		return "", errAskGit
	}
	remote, _, err := remoteForSource(source)
	if err != nil {
		return "", errAskGit
	}
	authorization, err := d.gitAuthorization(ctx, remote, source.CredentialID)
	if err != nil {
		return "", errAskGit
	}
	ref := source.Ref
	if ref == "" {
		ref = "main"
	}
	remoteRef, _ := planningGitRef(ref)
	id, err := d.refs.head(ctx, remote, remoteRef, authorization)
	if errors.Is(err, ErrRefNotFound) {
		return "", fmt.Errorf("%w: branch %q no longer exists on the remote", ErrRefNotFound, ref)
	}
	return id, err
}

// gitAuthorization is the header gitBearerEnvironment has git send, for a
// remote and a credential it accepts; any other credential is git's.
func (a *HostSourceAnalyzer) gitAuthorization(ctx context.Context, remote string, credentialID int64) (string, error) {
	if credentialID == 0 {
		return "", nil
	}
	if a.credentials == nil {
		return "", errAskGit
	}
	credential, err := a.credentials.OpenCredential(ctx, credentialID)
	if err != nil || (credential.Kind != CredentialProviderToken && credential.Kind != CredentialGitBearer) || !validGitBearerToken(credential.Secret) {
		return "", errAskGit
	}
	host, err := gitRemoteHost(remote)
	if err != nil {
		return "", errAskGit
	}
	a.markCredentialUsed(credentialID)
	return gitBasicAuthorization(host, credential.Secret), nil
}
