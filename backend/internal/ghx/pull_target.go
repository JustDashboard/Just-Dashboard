package ghx

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// PullTarget is the decision a checkout's caller made. The URL includes the
// host because two GitHub installations can have the same owner/name. It is
// only compared with gh's answer, never used to address a command.
type PullTarget struct {
	Repository string `json:"repository"`
	Base       string `json:"base"`
	HeadSHA    string `json:"headSha"`
}

var ErrPullChanged = errors.New("the pull request or its repository changed, reload it and review the target again")

type checkoutRepo struct {
	*Repo
	host, endpoint string
}

// A checkout's gh default can be the parent of its origin, and can change
// between commands. Resolve it once per operation, then pin every command to
// that host and repository while still running as the checkout owner.
func (s *Service) checkoutRepository(ctx context.Context, dir, expected string) (*checkoutRepo, error) {
	repo, err := s.RepoInfo(ctx, dir)
	if err != nil {
		return nil, err
	}
	host, endpoint, err := repoAddress(repo)
	if err != nil {
		return nil, err
	}
	if expected != "" && !strings.EqualFold(repo.URL, expected) {
		return nil, ErrPullChanged
	}
	return &checkoutRepo{Repo: repo, host: host, endpoint: endpoint}, nil
}

func (r *checkoutRepo) selector() string {
	return r.host + "/" + r.NameWithOwner
}

// PublicName is the only name eligible for joining a checkout to deployments,
// which use github.com credentials and have no Enterprise host in their keys.
func (r *Repo) PublicName() string {
	if strings.EqualFold(r.URL, "https://"+DefaultHost+"/"+r.NameWithOwner) {
		return r.NameWithOwner
	}
	return ""
}

func (r *Repo) contains(p PullRequest) bool {
	return p.Number > 0 && strings.EqualFold(p.URL, fmt.Sprintf("%s/pull/%d", r.URL, p.Number))
}

func (s *Service) checkoutPull(ctx context.Context, dir string, repo *checkoutRepo, number int) (*PullRequest, error) {
	p, err := s.viewPull(ctx, dir, []string{"--repo", repo.selector()}, number)
	if err != nil {
		return nil, err
	}
	if p.Number != number || !repo.contains(*p) {
		return nil, ErrPullChanged
	}
	return p, nil
}

func (s *Service) reviewedPull(ctx context.Context, dir string, number int, target PullTarget) (*checkoutRepo, *PullRequest, error) {
	if number <= 0 || target.Repository == "" || target.Base == "" || !fullSHA.MatchString(target.HeadSHA) {
		return nil, nil, fmt.Errorf("a pull request, repository, base branch and full head SHA are required")
	}
	repo, err := s.checkoutRepository(ctx, dir, target.Repository)
	if err != nil {
		return nil, nil, err
	}
	p, err := s.checkoutPull(ctx, dir, repo, number)
	if err != nil {
		return nil, nil, err
	}
	if p.Base != target.Base || p.HeadSHA != target.HeadSHA {
		return nil, nil, ErrPullChanged
	}
	return repo, p, nil
}
