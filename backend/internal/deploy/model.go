// Package deploy owns deployments: the desired configuration of a project
// and its environments, immutable releases, persistent runs with their
// steps, queue leases and sequenced events, the triggers that start a run
// without a person (webhooks, Git pushes, schedules, pull request previews),
// and the relationships a deployment has with the other features.
//
// It decides order, persistence, cancellation and recovery (engine.go,
// orchestration_*.go) and reads a checkout to propose how it builds
// (detect_*.go, frameworks_*.go, build_*.go, preflight*.go). The work of a
// step belongs to the feature package that owns it (Docker, Git, the proxy,
// backups), reached through StepExecutor; that package stays the one
// authority for what it renders, runs and validates. The local-checkout and
// Compose path that shipped first is kept beside the normalized one
// (legacy_engine.go, deployer.go).
//
// Webhooks are the one part of the API that is not authenticated by a
// dashboard session, since CI has none. They are authenticated by the hook's
// own secret instead (an HMAC signature over the request body, or GitLab's
// token compared in constant time), and they still sit behind the network
// allowlist like everything else.
//
// docs/internal/deployments/implementation.md describes the model, and
// docs/internal/deployments/README.md indexes the guides beside it.
package deploy

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/Wayy01/Just-Dashboard/backend/internal/files"
)

type Project struct {
	ID          int64           `json:"id"`
	Name        string          `json:"name"`
	Group       string          `json:"group,omitempty"`
	Profile     WorkloadProfile `json:"profile"`
	RepoPath    string          `json:"repoPath"`
	Branch      string          `json:"branch"`
	ComposeFile string          `json:"composeFile"`
	PreCommand  string          `json:"preCommand,omitempty"`
	PostCommand string          `json:"postCommand,omitempty"`
	HookID      string          `json:"hookId"`
	Enabled     bool            `json:"enabled"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
	ArchivedAt  *time.Time      `json:"archivedAt,omitempty"`

	// HookURL is assembled for display; the secret itself is only ever shown
	// once, at creation time.
	HookURL     string `json:"hookUrl,omitempty"`
	CurrentSHA  string `json:"currentSha,omitempty"`
	CurrentRef  string `json:"currentRef,omitempty"`
	Dirty       bool   `json:"dirty,omitempty"`
	LastRun     *Run   `json:"lastRun,omitempty"`
	EnvVarCount int    `json:"envVarCount"`
}

type RunStatus string

const (
	StatusRunning RunStatus = "running"
	StatusSuccess RunStatus = "success"
	StatusFailed  RunStatus = "failed"
)

type Run struct {
	ID         int64      `json:"id"`
	RunNumber  int64      `json:"runNumber"`
	ProjectID  int64      `json:"projectId"`
	StartedAt  time.Time  `json:"startedAt"`
	EndedAt    *time.Time `json:"endedAt,omitempty"`
	Status     RunStatus  `json:"status"`
	Trigger    string     `json:"trigger"`
	Actor      string     `json:"actor"`
	FromCommit string     `json:"fromCommit"`
	ToCommit   string     `json:"toCommit"`
	Log        string     `json:"log"`
	Duration   string     `json:"duration,omitempty"`
	// Rollbackable is true when this run recorded a commit that the project
	// can be returned to.
	Rollbackable bool `json:"rollbackable"`
}

type EnvVar struct {
	Key       string    `json:"key"`
	Value     string    `json:"value,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
	// Masked carries a redacted preview so the UI can show that a value
	// exists without revealing it in a list view.
	Masked string `json:"masked"`
}

var (
	projectNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	branchRe      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$`)
	envKeyRe      = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,127}$`)
	shaRe         = regexp.MustCompile(`^[0-9a-f]{7,40}$`)
)

// maxGroupName is in characters, and the length a deployment's name may have.
const maxGroupName = 64

// NormalizeGroup is a group's name as it is stored: without the space around
// it, and empty for no group. A group is a label on the deployments listed
// together and no part of their plans. Nothing that is built or run reads it,
// so unlike a deployment's own name it may hold spaces and any script; it has
// to fit one line of a page. Case is kept and, as in deployment names, tells
// two groups apart.
func NormalizeGroup(name string) (string, error) {
	name = strings.TrimSpace(name)
	if !utf8.ValidString(name) || strings.ContainsFunc(name, func(r rune) bool {
		return unicode.In(r, unicode.Cc, unicode.Zl, unicode.Zp)
	}) {
		return "", fmt.Errorf("group must be one line without control characters")
	}
	if utf8.RuneCountInString(name) > maxGroupName {
		return "", fmt.Errorf("group must be at most %d characters", maxGroupName)
	}
	return name, nil
}

// Validate checks a project against the configured deploy roots.
//
// "Absolute" was the only rule the repository path had to satisfy, so a deploy
// project could name any directory on the filesystem and the JD_DEPLOY_ROOTS
// setting that was supposed to bound it went unread. Every other place the
// dashboard takes a host path from a client — files, git, compose, logs — is
// bounded by a configured root, and this is now one of them.
func (p *Project) Validate(paths *files.Service) error {
	if !projectNameRe.MatchString(p.Name) {
		return fmt.Errorf("name must start with a letter or digit and contain only letters, digits, dots, dashes and underscores")
	}
	group, err := NormalizeGroup(p.Group)
	if err != nil {
		return err
	}
	p.Group = group
	if !strings.HasPrefix(p.RepoPath, "/") {
		return fmt.Errorf("repoPath must be an absolute path")
	}
	resolved, err := paths.Resolve(p.RepoPath)
	if err != nil {
		return fmt.Errorf("repoPath must be inside one of the deploy roots (%s): %w",
			strings.Join(paths.Roots(), ", "), err)
	}
	p.RepoPath = resolved
	if p.Branch == "" {
		p.Branch = "main"
	}
	if !branchRe.MatchString(p.Branch) {
		return fmt.Errorf("branch name %q is not valid", p.Branch)
	}
	if p.ComposeFile == "" {
		p.ComposeFile = "docker-compose.yml"
	}
	p.ComposeFile = filepath.Clean(p.ComposeFile)
	if filepath.IsAbs(p.ComposeFile) || p.ComposeFile == ".." || strings.HasPrefix(p.ComposeFile, ".."+string(filepath.Separator)) {
		return fmt.Errorf("composeFile must be a path relative to the repository")
	}
	if _, err := paths.Resolve(filepath.Join(p.RepoPath, p.ComposeFile)); err != nil {
		return fmt.Errorf("composeFile resolves outside the deploy roots: %w", err)
	}
	return nil
}

func ValidateEnvKey(key string) error {
	if !envKeyRe.MatchString(key) {
		return fmt.Errorf("%q is not a valid environment variable name", key)
	}
	return nil
}

func ValidateSHA(sha string) error {
	if !shaRe.MatchString(sha) {
		return fmt.Errorf("%q is not a valid commit hash", sha)
	}
	return nil
}

// mask says a value is set and nothing else about it. It used to keep the
// first characters and the exact length, which this list hands to every role
// that can read the project while only /env/reveal is held to the stronger
// capability; a short secret's length and first character is a good part of
// it. It is the same placeholder the configuration and shared-variable lists
// use for a secret.
func mask(value string) string {
	if value == "" {
		return ""
	}
	return "••••••••"
}
