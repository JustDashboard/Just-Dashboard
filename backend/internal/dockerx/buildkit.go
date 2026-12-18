package dockerx

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/hostexec"
	"github.com/docker/docker/api/types/image"
	"github.com/docker/docker/client"
)

type BuildxSecret struct {
	ID    string
	Value string
}

type ImmutableBuildOptions struct {
	Dir        string
	Dockerfile string
	Tag        string
	Platform   string
	NoCache    bool
	Pull       bool
	Secrets    []BuildxSecret
	// Target selects a Dockerfile stage. BuildArgs are passed as
	// `--build-arg NAME`, which buildx reads from its own environment, so a
	// value never appears in argv.
	Target    string
	BuildArgs []BuildxArg
	// Frontend builds Dockerfile — then not a Dockerfile but the build
	// definition the frontend reads, such as a Railpack plan — through a
	// BuildKit frontend image instead of BuildKit's own Dockerfile frontend.
	Frontend *BuildxFrontend
	// Builder runs the build on a networked builder (buildkit_network.go)
	// instead of Docker's own; empty is Docker's own.
	Builder string
	// CacheOnly runs the build for its side effects and keeps nothing but
	// the cache: no image is loaded, so Tag is not needed.
	CacheOnly bool
	// containerdStore is the daemon's own answer, never the caller's:
	// BuildImmutable reads it, and it decides how the image is exported
	// (build_export.go).
	containerdStore bool
}

// BuildxFrontend is a BuildKit frontend image and the options the deployment
// builder hands it. Image is passed as BUILDKIT_SYNTAX, which the Dockerfile
// frontend forwards to; it must be pinned by digest, because whatever that
// image is runs the build. CacheKey is prefixed to the frontend's mount
// cache ids, so one project's build never reads another's package caches.
// SecretsHash changes when a build secret's value does, so a step that read
// the old value is not reused; it travels in buildx's environment, never in
// argv, because it is derived from the values.
type BuildxFrontend struct {
	Image       string
	CacheKey    string
	SecretsHash string
}

type BuildxArg struct {
	Name  string
	Value string
}

type ImmutableImage struct {
	Reference    string
	Digest       string
	ConfigDigest string
	OS           string
	Architecture string
	RepoDigests  []string
	SizeBytes    int64
}

// BuildxAvailable verifies the exact CLI plugin used by BuildImmutable. A
// healthy Docker API alone does not prove that the reviewed builder exists.
func (c *Client) BuildxAvailable(ctx context.Context) bool {
	if c == nil {
		return false
	}
	cmd := hostexec.Command(ctx, "docker", "buildx", "version")
	return cmd.Run() == nil
}

// BuildImmutable is the deployment builder's Docker authority. It uses
// Buildx/BuildKit explicitly, keeps secret values in its process environment,
// streams plain progress, loads one host-platform image into the daemon's
// store (zstd layers on containerd's, build_export.go), and returns both OCI
// and config identities instead of treating a mutable tag as an artifact.
func (c *Client) BuildImmutable(
	ctx context.Context,
	opts ImmutableBuildOptions,
	out chan<- LogLine,
) (ImmutableImage, error) {
	opts.CacheOnly = false
	if err := validateBuildContext(&opts); err != nil {
		return ImmutableImage{}, err
	}
	if strings.TrimSpace(opts.Tag) == "" || strings.ContainsAny(opts.Tag, "\x00\r\n") {
		return ImmutableImage{}, fmt.Errorf("a safe image tag is required")
	}
	// buildx writes what it built into the metadata file. It lives in a
	// private folder of its own, never in the build context: a file there
	// changed every build's context, so a user Dockerfile's `COPY . .` never
	// reused its cache, and an empty copy of it shipped in the image.
	metadataDir, err := os.MkdirTemp("", "just-dashboard-build-metadata-")
	if err != nil {
		return ImmutableImage{}, fmt.Errorf("create the build's metadata folder: %w", err)
	}
	defer os.RemoveAll(metadataDir)
	metadataPath := filepath.Join(metadataDir, "metadata.json")
	opts.containerdStore = c.containerdImageStore(ctx)
	args, environment, err := BuildxCommand(opts, metadataPath)
	if err != nil {
		return ImmutableImage{}, err
	}
	buildCtx, cancel := context.WithTimeout(ctx, buildTimeout)
	defer cancel()
	cmd := hostexec.CommandInDir(buildCtx, opts.Dir, "docker", args...)
	cmd.Env = environment
	reader := newBuildFailureReader()
	if err := runGroupStream(buildCtx, cmd, out, reader); err != nil {
		return ImmutableImage{}, buildRunError(ctx, buildCtx, err)
	}
	var buildMetadata map[string]any
	if raw, err := os.ReadFile(metadataPath); err == nil {
		_ = json.Unmarshal(raw, &buildMetadata)
	}
	detail, err := c.InspectImage(ctx, opts.Tag)
	if err != nil {
		return ImmutableImage{}, fmt.Errorf("inspect built image: %w", err)
	}
	digest := metadataDigest(buildMetadata)
	if digest == "" {
		digest = firstRepoDigest(detail.RepoDigests)
	}
	if digest == "" {
		digest = detail.ID
	}
	return ImmutableImage{
		Reference: opts.Tag, Digest: digest, ConfigDigest: detail.ID,
		OS: detail.OS, Architecture: detail.Architecture,
		RepoDigests: append([]string(nil), detail.RepoDigests...), SizeBytes: detail.Size,
	}, nil
}

// RunCacheOnly runs a build for what its steps do — a schema step applying a
// database's migrations before the build reads it — and keeps nothing but the
// cache. It streams like BuildImmutable and fails the same way.
func (c *Client) RunCacheOnly(ctx context.Context, opts ImmutableBuildOptions, out chan<- LogLine) error {
	opts.CacheOnly = true
	if err := validateBuildContext(&opts); err != nil {
		return err
	}
	args, environment, err := BuildxCommand(opts, "")
	if err != nil {
		return err
	}
	buildCtx, cancel := context.WithTimeout(ctx, buildTimeout)
	defer cancel()
	cmd := hostexec.CommandInDir(buildCtx, opts.Dir, "docker", args...)
	cmd.Env = environment
	if err := runGroupStream(buildCtx, cmd, out, newBuildFailureReader()); err != nil {
		return buildRunError(ctx, buildCtx, err)
	}
	return nil
}

func validateBuildContext(opts *ImmutableBuildOptions) error {
	if !dirExists(opts.Dir) {
		return os.ErrNotExist
	}
	if opts.Dockerfile == "" {
		opts.Dockerfile = "Dockerfile"
	}
	cleanDockerfile := filepath.Clean(opts.Dockerfile)
	if filepath.IsAbs(cleanDockerfile) || cleanDockerfile == ".." ||
		strings.HasPrefix(cleanDockerfile, ".."+string(filepath.Separator)) ||
		strings.ContainsAny(cleanDockerfile, "\x00\r\n") {
		return fmt.Errorf("Dockerfile must remain in the build context")
	}
	if info, err := os.Lstat(filepath.Join(opts.Dir, cleanDockerfile)); err != nil ||
		!info.Mode().IsRegular() || info.Mode()&os.ModeSymlink != 0 {
		return ErrNoDockerfile
	}
	return nil
}

// BuildxCommand is exported as a hermetic transcript boundary. Secret values
// occur only in the returned environment; argv contains generated environment
// variable names, so /proc command lines and persisted previews remain clean.
func BuildxCommand(opts ImmutableBuildOptions, metadataPath string) ([]string, []string, error) {
	args := []string{"buildx", "build"}
	if opts.Builder != "" {
		if !networkedBuilderNameRE.MatchString(opts.Builder) {
			return nil, nil, fmt.Errorf("invalid Buildx builder")
		}
		args = append(args, "--builder", opts.Builder)
	}
	args = append(args, "--progress=plain", "--file", filepath.ToSlash(filepath.Clean(opts.Dockerfile)))
	switch {
	case opts.CacheOnly:
		args = append(args, "--output", "type=cacheonly")
	case opts.containerdStore && opts.Builder == "":
		args = append(args, "--tag", ImageRef(opts.Tag), "--output", containerdImageExport, "--metadata-file", metadataPath)
	default:
		// A networked builder is a container of its own: an image export
		// there would land in that container's store, not the daemon's, so
		// its image comes back through `--load` on either store.
		args = append(args, "--tag", ImageRef(opts.Tag), "--load", "--metadata-file", metadataPath)
	}
	if opts.Pull {
		args = append(args, "--pull")
	}
	if opts.Platform != "" {
		if strings.ContainsAny(opts.Platform, "\x00\r\n, ") || !strings.Contains(opts.Platform, "/") {
			return nil, nil, fmt.Errorf("invalid Buildx platform")
		}
		args = append(args, "--platform", strings.ToLower(opts.Platform))
	}
	if opts.NoCache {
		args = append(args, "--no-cache")
	}
	if opts.Target != "" {
		if !buildxTargetRE.MatchString(opts.Target) {
			return nil, nil, fmt.Errorf("invalid Buildx target stage")
		}
		args = append(args, "--target", opts.Target)
	}
	secrets := append([]BuildxSecret(nil), opts.Secrets...)
	sort.Slice(secrets, func(i, j int) bool { return secrets[i].ID < secrets[j].ID })
	environment := scrubBuildEnvironment(os.Environ())
	seen := map[string]bool{}
	for index, secret := range secrets {
		if secret.ID == "" || strings.ContainsAny(secret.ID, "\x00\r\n,=") || seen[secret.ID] {
			return nil, nil, fmt.Errorf("invalid or duplicate BuildKit secret id")
		}
		seen[secret.ID] = true
		envName := fmt.Sprintf("JD_DEPLOY_BUILDKIT_SECRET_%d", index)
		environment = append(environment, envName+"="+secret.Value)
		args = append(args, "--secret", "id="+secret.ID+",env="+envName)
	}
	buildArgs := append([]BuildxArg(nil), opts.BuildArgs...)
	sort.Slice(buildArgs, func(i, j int) bool { return buildArgs[i].Name < buildArgs[j].Name })
	seenArgs := map[string]bool{}
	for _, arg := range buildArgs {
		if !buildxArgNameRE.MatchString(arg.Name) || seenArgs[arg.Name] || strings.ContainsRune(arg.Value, 0) {
			return nil, nil, fmt.Errorf("invalid or duplicate build argument")
		}
		seenArgs[arg.Name] = true
		prefix := arg.Name + "="
		kept := environment[:0]
		for _, entry := range environment {
			if !strings.HasPrefix(entry, prefix) {
				kept = append(kept, entry)
			}
		}
		environment = append(kept, prefix+arg.Value)
		args = append(args, "--build-arg", arg.Name)
	}
	if frontend := opts.Frontend; frontend != nil {
		if !buildxFrontendImageRE.MatchString(frontend.Image) {
			return nil, nil, fmt.Errorf("a BuildKit frontend image must be pinned by digest")
		}
		args = append(args, "--build-arg", "BUILDKIT_SYNTAX="+frontend.Image)
		if frontend.CacheKey != "" {
			if !buildxCacheKeyRE.MatchString(frontend.CacheKey) {
				return nil, nil, fmt.Errorf("invalid BuildKit frontend cache key")
			}
			args = append(args, "--build-arg", "cache-key="+frontend.CacheKey)
		}
		if frontend.SecretsHash != "" {
			if !buildxSecretsHashRE.MatchString(frontend.SecretsHash) {
				return nil, nil, fmt.Errorf("invalid BuildKit frontend secrets hash")
			}
			environment = append(environment, "secrets-hash="+frontend.SecretsHash)
			args = append(args, "--build-arg", "secrets-hash")
		}
	}
	args = append(args, ".")
	environment = append(environment, "BUILDKIT_PROGRESS=plain", "DOCKER_CLI_HINTS=false")
	return args, environment, nil
}

var (
	buildxTargetRE  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_.-]{0,127}$`)
	buildxArgNameRE = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	// A frontend reference names its digest: registry/path:tag@sha256:<64 hex>.
	buildxFrontendImageRE = regexp.MustCompile(`^[a-z0-9][a-z0-9._/:-]{0,255}@sha256:[0-9a-f]{64}$`)
	buildxCacheKeyRE      = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,127}$`)
	buildxSecretsHashRE   = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

func scrubBuildEnvironment(source []string) []string {
	result := make([]string, 0, len(source))
	for _, value := range source {
		if strings.HasPrefix(value, "JD_") || strings.HasPrefix(value, "VPSD_") ||
			strings.HasPrefix(value, "BUILDKIT_PROGRESS=") || strings.HasPrefix(value, "DOCKER_CLI_HINTS=") ||
			strings.HasPrefix(value, "secrets-hash=") {
			continue
		}
		result = append(result, value)
	}
	return result
}

// buildTimeout is how long one buildx run may take. A release build of a
// large Rust, Gradle or monorepo project on a small server approaches it.
const buildTimeout = 30 * time.Minute

// pipeDrainGrace is how long a read waits for more output once buildx has
// exited: whatever BuildKit printed last is already in the pipe by then.
var pipeDrainGrace = 5 * time.Second

// drainReader stops waiting on a pipe that stays open after the build's
// process exited. A descendant that inherited it can outlive buildx, which
// RunGroup leaves running after a normal exit, and the step must not wait on
// that process. The deadline is set as each read starts, so a slow reader
// downstream never cuts off output that had already arrived.
type drainReader struct {
	file   *os.File
	exited *atomic.Bool
}

func (r drainReader) Read(buffer []byte) (int, error) {
	if r.exited.Load() {
		_ = r.file.SetReadDeadline(time.Now().Add(pipeDrainGrace))
	}
	return r.file.Read(buffer)
}

func runGroupStream(ctx context.Context, cmd *exec.Cmd, out chan<- LogLine, failure *buildFailureReader) error {
	code, err := streamProcessGroup(ctx, cmd, out, failure.observe)
	if err != nil {
		return err
	}
	if code != 0 {
		return failure.failure(code)
	}
	return nil
}

// Both buildx and Compose can start children. Stop the whole group on
// cancellation and keep the caller's own interpretation of a nonzero exit.
func streamProcessGroup(ctx context.Context, cmd *exec.Cmd, out chan<- LogLine, observe func(string)) (int, error) {
	// Plain pipes rather than StdoutPipe: Wait closes a StdoutPipe as soon as
	// the process exits, which can drop the last lines still buffered in it,
	// and BuildKit's last lines are the ones that name the failure.
	stdout, stdoutWriter, err := os.Pipe()
	if err != nil {
		return -1, err
	}
	defer stdout.Close()
	stderr, stderrWriter, err := os.Pipe()
	if err != nil {
		stdoutWriter.Close()
		return -1, err
	}
	defer stderr.Close()
	cmd.Stdout, cmd.Stderr = stdoutWriter, stderrWriter
	var exited atomic.Bool
	var wg sync.WaitGroup
	wg.Add(2)
	scan := func(file *os.File, stream string) {
		defer wg.Done()
		reader := drainReader{file: file, exited: &exited}
		// Drop the excess of an oversized line, never the rest of the
		// stream. Later lines often give the reason the command failed.
		defer io.Copy(io.Discard, reader)
		buffered := bufio.NewReaderSize(reader, maxLogLine)
		for {
			raw, more, err := buffered.ReadLine()
			if err != nil {
				return
			}
			text := strings.TrimRight(string(raw), "\r")
			if more {
				const suffix = " [truncated]"
				if len(text) > maxLogLine-len(suffix) {
					text = text[:maxLogLine-len(suffix)]
				}
				text += suffix
				for more && err == nil {
					_, more, err = buffered.ReadLine()
				}
			}
			line := LogLine{Stream: stream, Text: text}
			if observe != nil {
				observe(line.Text)
			}
			if out == nil {
				continue
			}
			select {
			case <-ctx.Done():
				return
			case out <- line:
			}
		}
	}
	go scan(stdout, "stdout")
	go scan(stderr, "stderr")
	result, runErr := hostexec.RunGroup(ctx, cmd, 5*time.Second)
	// The child's copies closed when it exited; closing these ends the reads.
	stdoutWriter.Close()
	stderrWriter.Close()
	exited.Store(true)
	// A read already waiting started before the exit and carries no deadline.
	_ = stdout.SetReadDeadline(time.Now().Add(pipeDrainGrace))
	_ = stderr.SetReadDeadline(time.Now().Add(pipeDrainGrace))
	wg.Wait()
	var exit *exec.ExitError
	if errors.As(runErr, &exit) {
		return exit.ExitCode(), nil
	}
	return result.ExitCode, runErr
}

func metadataDigest(metadata map[string]any) string {
	for _, key := range []string{"containerimage.digest", "containerimage.config.digest"} {
		if value, ok := metadata[key].(string); ok && strings.HasPrefix(value, "sha256:") {
			return value
		}
	}
	return ""
}

func firstRepoDigest(values []string) string {
	for _, value := range values {
		if _, digest, ok := strings.Cut(value, "@"); ok {
			return digest
		}
	}
	return ""
}

// PullImmutable pulls the already-resolved name@digest and preserves registry
// authentication out of argv and logs.
func (c *Client) PullImmutable(
	ctx context.Context,
	reference, registryAuth string,
	out chan<- LogLine,
) (ImmutableImage, error) {
	cli, err := c.api(ctx)
	if err != nil {
		return ImmutableImage{}, err
	}
	stream, err := cli.ImagePull(ctx, reference, image.PullOptions{RegistryAuth: registryAuth})
	if err != nil {
		if client.IsErrConnectionFailed(err) {
			return ImmutableImage{}, err
		}
		// A registry that refuses before the stream starts — a credential
		// gone stale, a digest the registry no longer has — is the same pull
		// failure as one it reports inside the stream.
		return ImmutableImage{}, fmt.Errorf("pull image: %w", err)
	}
	defer stream.Close()
	decoder := json.NewDecoder(stream)
	for {
		var message struct {
			ID       string `json:"id"`
			Status   string `json:"status"`
			Progress string `json:"progress"`
			Error    string `json:"error"`
		}
		if err := decoder.Decode(&message); err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			return ImmutableImage{}, err
		}
		text := strings.TrimSpace(strings.Join([]string{message.ID, message.Status, message.Progress, message.Error}, " "))
		if text != "" && out != nil {
			select {
			case <-ctx.Done():
				return ImmutableImage{}, ctx.Err()
			case out <- LogLine{Stream: "stdout", Text: text}:
			}
		}
		if message.Error != "" {
			return ImmutableImage{}, fmt.Errorf("pull image: %s", message.Error)
		}
	}
	return c.InspectImmutableImage(ctx, reference)
}

func (c *Client) InspectImmutableImage(ctx context.Context, reference string) (ImmutableImage, error) {
	detail, err := c.InspectImage(ctx, reference)
	if err != nil {
		return ImmutableImage{}, err
	}
	digest := firstRepoDigest(detail.RepoDigests)
	if digest == "" {
		digest = detail.ID
	}
	return ImmutableImage{
		Reference: referenceWithoutDigest(reference), Digest: digest, ConfigDigest: detail.ID,
		OS: detail.OS, Architecture: detail.Architecture,
		RepoDigests: append([]string(nil), detail.RepoDigests...), SizeBytes: detail.Size,
	}, nil
}

func referenceWithoutDigest(reference string) string {
	name, _, ok := strings.Cut(reference, "@")
	if ok {
		return name
	}
	return reference
}
