package api

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/ghx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/gitx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/go-chi/chi/v5"
)

// The GitHub half of the git page.
//
// Mounted from mountGitRoutes rather than from Routes(), for the reason
// handlers_docker_manage.go is: these are the git page's routes, and the route
// map for git stays in one place.
//
// The routes about a repository take ?path=, and it is not decoration. The
// credential belongs to the host account that owns the checkout — that is
// where gh stores it and where git looks for it — so "who is signed in" has a
// different answer per repository, and a sign-in has to say which account it
// is for.
//
// The sign-in routes take it too, but do not require it. A page that is not
// inside a checkout — the repository list, the files browser, a shell that has
// not cd'd anywhere yet — still wants to show who this dashboard is, and there
// is no repository to name. With no path the answer is the account the
// dashboard itself runs as, which is the one every root-owned checkout will
// use.
//
//	read            who is signed in, which repository this is, what is open,
//	                what the workflow runs said
//	service.control opening, merging and checking out a pull request
//	system.admin    signing in and out — this stores a credential that can push
//	                to every repository the account can reach, which is a
//	                larger thing than any one git operation
func (s *Server) mountGitHubRoutes(r chi.Router) {
	r.Route("/github", func(r chi.Router) {
		r.Method(http.MethodGet, "/", s.handle(s.handleGitHubStatus))
		r.Method(http.MethodGet, "/repo", s.handle(s.handleGitHubRepo))
		r.Method(http.MethodGet, "/repos", s.handle(s.handleGitHubRepos))
		r.Method(http.MethodGet, "/branches", s.handle(s.handleGitHubBranches))
		r.Method(http.MethodGet, "/pulls", s.handle(s.handleGitHubPulls))
		r.Method(http.MethodGet, "/pulls/{number}", s.handle(s.handleGitHubPull))
		r.Method(http.MethodGet, "/pulls/{number}/files", s.handle(s.handleGitHubPullFiles))
		r.Method(http.MethodGet, "/pulls/{number}/conversation", s.handle(s.handleGitHubConversation))
		r.Method(http.MethodGet, "/pulls/{number}/checks", s.handle(s.handleGitHubPullChecks))
		r.Method(http.MethodGet, "/issues", s.handle(s.handleGitHubIssues))
		r.Method(http.MethodGet, "/runs", s.handle(s.handleGitHubRuns))
		r.Method(http.MethodGet, "/runs/{id}", s.handle(s.handleGitHubRun))
		r.Method(http.MethodGet, "/runs/{id}/log", s.handle(s.handleGitHubRunLog))
		// A picture rather than a reading, and read straight from GitHub
		// rather than through gh: every surface that names an identity draws
		// it, including the ones that have no checkout and no sign-in.
		r.Method(http.MethodGet, "/avatar", s.handle(s.handleGitHubAvatar))
		// The same answer for what a pull request embeds: the page may only
		// draw from its own origin.
		r.Method(http.MethodGet, "/media", s.handle(s.handleGitHubMedia))
		r.Method(http.MethodGet, "/authors", s.handle(s.handleGitHubAuthors))

		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapServiceControl))
			r.Method(http.MethodPost, "/pulls", s.handle(s.handleGitHubPullCreate))
			r.Method(http.MethodPost, "/pulls/{number}/review", s.handle(s.handleGitHubReview))
			// Merging changes the base branch on GitHub and checking out
			// fetches somebody else's branch into this working tree: both
			// are recoverable — a merge is reverted, a checkout switched
			// away from — so they share the tier with every other git write.
			r.Method(http.MethodPost, "/pulls/{number}/merge", s.handle(s.handleGitHubPullMerge))
			r.Method(http.MethodPost, "/pulls/{number}/checkout", s.handle(s.handleGitHubPullCheckout))
			r.Method(http.MethodPost, "/pulls/{number}/comment", s.handle(s.handleGitHubPullComment))
		})

		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
			r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/device", s.handle(s.handleGitHubDeviceStart))
			r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/device/{id}", s.handle(s.handleGitHubDevicePoll))
			r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/token", s.handle(s.handleGitHubToken))
			r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/configure", s.handle(s.handleGitHubConfigure))
			r.Method(http.MethodPost, "/auth/logout", s.handle(s.handleGitHubLogout))
		})
	})
}

func ghError(err error) error {
	if errors.Is(err, ghx.ErrPullChanged) {
		return httpx.Err(http.StatusConflict, "pull_request_changed", err.Error())
	}
	if errors.Is(err, ghx.ErrNotInstalled) {
		return httpx.Err(http.StatusServiceUnavailable, "not_installed", err.Error())
	}
	if ghSignedOut(err) {
		// The code a deployment's pull requests already answer with
		// (pullRequestsError): the request was not wrong, the server has no
		// GitHub account to ask as.
		return httpx.Err(http.StatusConflict, "github_login_required", "GitHub is not signed in on this server.").
			Because("Sign in to GitHub on the Git page, then try again.", err.Error())
	}
	// gh's failures are almost all ordinary answers — no permission, no
	// commits between the branches, a network that is down — and its own words
	// are the diagnosis.
	return httpx.Refused(err)
}

// ghSignedOutHint is how gh ends every command run without an account: "To
// get started with GitHub CLI, please run:  gh auth login". The hint, not the
// bare command name: a sign-in that failed names the command too, and that is
// a refused token, not a server without an account.
var ghSignedOutHint = regexp.MustCompile("please run:?\\s+`?gh auth login|not logged into any GitHub hosts")

func ghSignedOut(err error) bool { return ghSignedOutHint.MatchString(err.Error()) }

// handleGitHubStatus answers in one shape whether or not gh is installed, so
// the page renders "not available on this host" as information rather than as
// an error — the same degradation every optional module gets.
// githubDir is gitRepo with "no repository" as a legal answer. An empty path
// means the dashboard's own account rather than a checkout's owner; a path that
// is given is still resolved against the configured roots.
func (s *Server) githubDir(r *http.Request) (string, error) {
	if r.URL.Query().Get("path") == "" {
		return "", nil
	}
	return s.gitRepo(r)
}

func (s *Server) handleGitHubStatus(w http.ResponseWriter, r *http.Request) error {
	path, err := s.githubDir(r)
	if err != nil {
		return err
	}
	if !s.modules.github.Available() {
		httpx.JSON(w, http.StatusOK, map[string]any{"available": false})
		return nil
	}
	acc, err := s.modules.github.Status(r.Context(), path)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"available": true, "account": acc})
	return nil
}

func (s *Server) handleGitHubRepo(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	info, err := s.modules.github.RepoInfo(r.Context(), path)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, info)
	return nil
}

// handleGitHubRepos lists what the signed-in account can deploy.
//
// Unlike the routes around it this one takes no ?path=: the whole point is to
// choose a repository that has not been cloned onto this server yet, so the
// credential consulted is the dashboard's own — the same one every deployment
// clone will use.
func (s *Server) handleGitHubRepos(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	if !s.modules.github.Available() {
		return httpx.Err(http.StatusServiceUnavailable, "not_installed", ghx.ErrNotInstalled.Error())
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	repos, err := s.modules.github.ListRepos(r.Context(), "", r.URL.Query().Get("query"), limit)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, repos)
	return nil
}

// handleGitHubBranches lists one repository's branches so a deployment can be
// pointed at something other than the default without typing a ref from memory.
func (s *Server) handleGitHubBranches(w http.ResponseWriter, r *http.Request) error {
	httpx.SkipAudit(r)
	if !s.modules.github.Available() {
		return httpx.Err(http.StatusServiceUnavailable, "not_installed", ghx.ErrNotInstalled.Error())
	}
	repo := strings.TrimSpace(r.URL.Query().Get("repo"))
	if repo == "" {
		return httpx.BadRequest("name the repository as owner/name")
	}
	branches, err := s.modules.github.ListBranches(r.Context(), "", repo)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, branches)
	return nil
}

func (s *Server) handleGitHubPulls(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	_, pulls, err := s.modules.github.ListPulls(r.Context(), path, r.URL.Query().Get("state"), limit)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, pulls)
	return nil
}

func pullNumber(r *http.Request) (int, error) {
	n, err := strconv.Atoi(chi.URLParam(r, "number"))
	if err != nil || n <= 0 {
		return 0, httpx.BadRequest("a pull request number is required")
	}
	return n, nil
}

func (s *Server) handleGitHubPull(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	number, err := pullNumber(r)
	if err != nil {
		return err
	}
	pull, err := s.modules.github.ViewPull(r.Context(), path, number)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, pull)
	return nil
}

type githubMergeRequest struct {
	ghx.PullTarget
	Method       string `json:"method"`
	DeleteBranch bool   `json:"deleteBranch"`
}

func (s *Server) handleGitHubPullMerge(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	number, err := pullNumber(r)
	if err != nil {
		return err
	}
	var req githubMergeRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	repo, err := s.modules.github.MergePull(r.Context(), path, number, req.Method, req.DeleteBranch, req.PullTarget)
	detail := map[string]any{
		"ok": err == nil, "number": number, "method": req.Method, "deleteBranch": req.DeleteBranch,
	}
	if repo != nil {
		detail["repository"], detail["base"], detail["head"] = repo.URL, req.Base, req.HeadSHA
	}
	httpx.SetAudit(r, "github.pull.merge", path, detail)
	if err != nil {
		return ghError(err)
	}
	s.reconcileCheckoutMerge(r.Context(), repo.PublicName())
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	return nil
}

// reconcileCheckoutMerge is what a merge from the Git page owes the deploy
// side: the previews of that repository are read again — through the
// trusted identity, not this checkout's — so the merged one closes now
// rather than on the reconciler's next minute. Use the verified merge
// destination even if the checkout's default has changed in the meantime.
func (s *Server) reconcileCheckoutMerge(ctx context.Context, repository string) {
	if repository == "" {
		return
	}
	s.modules.pullRequests.Invalidate(repository)
	if s.modules.previewReconciler == nil {
		return
	}
	if err := s.modules.previewReconciler.ReconcileRepository(ctx, repository); err != nil {
		s.Log.Warn("previews could not be reconciled after the merge", "repository", repository, "error", err)
	}
}

// handleGitHubPullChecks lists the check runs and statuses on a pull
// request's head. The head is named by the caller so the list is about the
// commit on screen, the way the files route pins its reviewed head.
func (s *Server) handleGitHubPullChecks(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	if _, err := pullNumber(r); err != nil {
		return err
	}
	head := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("head")))
	if !gitRevisionRE.MatchString(head) {
		return httpx.BadRequest("the pull request's full head commit is required")
	}
	checks, err := s.modules.github.CheckoutPullChecks(r.Context(), path, r.URL.Query().Get("repository"), head)
	if err != nil {
		return ghError(err)
	}
	if checks == nil {
		checks = []ghx.CheckRun{}
	}
	httpx.JSON(w, http.StatusOK, checks)
	return nil
}

// handleGitHubPullComment posts a plain comment as the checkout's owner. The
// body reaches gh on stdin and is not audited: prose is neither an argument
// nor a security event.
func (s *Server) handleGitHubPullComment(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	number, err := pullNumber(r)
	if err != nil {
		return err
	}
	var req struct {
		Repository string `json:"repository"`
		Body       string `json:"body"`
	}
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	if strings.TrimSpace(req.Body) == "" {
		return httpx.BadRequest("a comment body is required")
	}
	info, err := s.modules.github.CommentCheckoutIssue(r.Context(), path, req.Repository, number, req.Body)
	httpx.SetAudit(r, "github.pull.comment", path, map[string]any{"ok": err == nil, "number": number})
	if err != nil {
		return ghError(err)
	}
	if repository := info.PublicName(); repository != "" {
		s.modules.pullRequests.Invalidate(repository)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	return nil
}

// handleGitHubIssues lists the repository's issues beside its pull requests.
func (s *Server) handleGitHubIssues(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	info, err := s.modules.github.RepoInfo(r.Context(), path)
	if err != nil {
		return ghError(err)
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	issues, err := s.modules.github.ListIssues(r.Context(), path, info.NameWithOwner, defaultStr(r.URL.Query().Get("state"), "open"), limit)
	if err != nil {
		return ghError(err)
	}
	if issues == nil {
		issues = []ghx.Issue{}
	}
	httpx.JSON(w, http.StatusOK, issues)
	return nil
}

func (s *Server) handleGitHubPullCheckout(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	number, err := pullNumber(r)
	if err != nil {
		return err
	}
	var target ghx.PullTarget
	if err := httpx.DecodeJSON(r, &target); err != nil {
		return err
	}
	err = s.modules.github.CheckoutPull(r.Context(), path, number, target)
	httpx.SetAudit(r, "github.pull.checkout", path, map[string]any{"ok": err == nil, "number": number})
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	return nil
}

// handleGitHubRuns lists recent Actions runs — for one branch when asked —
// so "did CI pass on what I just pushed" is answered beside the push button.
func (s *Server) handleGitHubRuns(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	runs, err := s.modules.github.ListRuns(r.Context(), path, r.URL.Query().Get("branch"), limit)
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, runs)
	return nil
}

// The audit middleware appends the error message to the recorded outcome.
// Keep Git's and gh's diagnostics in the response's explanation only.
func pullPublicationError(message string, err error) error {
	reply := *httpx.Refused(err)
	if reply.Reason == "" {
		reply.Reason = reply.Message
	}
	reply.Reason = gitx.ScrubRemoteURLs(reply.Reason)
	reply.Raw = gitx.ScrubRemoteURLs(reply.Raw)
	reply.Message = message
	return &reply
}

// handleGitHubPullCreate publishes the branch before opening the request.
//
// gh refuses to open a pull request for a branch the remote has never heard
// of, and its own remedy is an interactive prompt this request cannot answer.
// Pushing first is what the operator would have done, and Push sets the
// upstream when there is none — so the ordinary case, a branch made in this
// page five minutes ago, works without a detour through a terminal.
func (s *Server) handleGitHubPullCreate(w http.ResponseWriter, r *http.Request) error {
	path, err := s.gitRepo(r)
	if err != nil {
		return err
	}
	var req ghx.NewPull
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	detail := map[string]any{"ok": false, "pushed": false}
	defer func() { httpx.SetAudit(r, "github.pull.create", path, detail) }()
	unlock := s.modules.git.Lock(path)
	defer unlock()
	branch, err := s.modules.git.CurrentBranch(r.Context(), path)
	if err != nil || (req.Head != "" && req.Head != branch) {
		return httpx.BadRequest("check out the source branch and check the request again")
	}
	req.Head = branch
	destination, err := s.modules.github.CheckPullSource(r.Context(), path, req)
	if err != nil {
		return pullPublicationError("Could not verify the pull request source.", ghError(err))
	}
	detail["head"], detail["base"] = req.Head, req.Base
	detail["host"], detail["source"], detail["target"] = destination.Repositories()
	var trackingWarning string
	if req.Review != nil || req.HeadOwner != "" {
		target := s.modules.git.PullPushTarget(r.Context(), path, branch, destination.Matches)
		if target == nil {
			return httpx.BadRequest("the push destination changed or is unclear. Use separate remotes for different repositories and check the request again")
		}
		var reviewed string
		if review := req.Review; review != nil {
			if !s.modules.git.PullTipsMatch(r.Context(), path, req.Base, review.BaseRef, review.BaseSHA, review.HeadSHA, destination.MatchesBase) {
				return httpx.BadRequest("the comparison changed or has no new commits, check the request again")
			}
			reviewed = review.HeadSHA
			detail["baseSha"], detail["headSha"] = review.BaseSHA, reviewed
		}
		published, err := s.modules.git.PushPullBranch(r.Context(), path, target, reviewed)
		if err != nil {
			return pullPublicationError("Could not push the reviewed branch.", err)
		}
		trackingWarning = published.TrackingWarning
		detail["headSha"], detail["trackingFailed"] = published.HeadSHA, trackingWarning != ""
	} else if _, err := s.modules.git.Push(r.Context(), path); err != nil {
		return pullPublicationError("Could not push the branch.", err)
	}
	detail["pushed"] = true
	pull, err := s.modules.github.CreatePull(r.Context(), path, req, destination)
	if err != nil {
		message := "The branch was pushed, but the pull request could not be opened."
		if trackingWarning != "" {
			message = trackingWarning + " The pull request could not be opened."
		}
		return pullPublicationError(message, ghError(err))
	}
	detail["ok"] = true
	httpx.JSON(w, http.StatusOK, struct {
		*ghx.PullRequest
		TrackingWarning string `json:"trackingWarning,omitempty"`
	}{pull, trackingWarning})
	return nil
}

func (s *Server) handleGitHubDeviceStart(w http.ResponseWriter, r *http.Request) error {
	path, err := s.githubDir(r)
	if err != nil {
		return err
	}
	start, err := s.modules.github.StartDevice(r.Context(), path)
	httpx.SetAudit(r, "github.signin.start", path, map[string]any{"ok": err == nil})
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, start)
	return nil
}

// handleGitHubDevicePoll is a POST because it is not a read: the call that
// finds the code has been entered is the call that stores the credential.
func (s *Server) handleGitHubDevicePoll(w http.ResponseWriter, r *http.Request) error {
	state, err := s.modules.github.PollDevice(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		return ghError(err)
	}
	// Only the outcome is worth an audit entry; the pending answers are the
	// same request repeating every five seconds.
	if state.Status != "pending" {
		httpx.SetAudit(r, "github.signin", state.Status, map[string]any{"ok": state.Status == "complete"})
	}
	if state.Status == "complete" {
		s.modules.pullRequests.ForgetLogin()
	}
	httpx.JSON(w, http.StatusOK, state)
	return nil
}

type githubTokenRequest struct {
	Token string `json:"token"`
	Host  string `json:"host"`
}

// handleGitHubToken is the way in for anything the device flow cannot do: a
// GitHub Enterprise host, a fine-grained token, or a machine account whose
// credential was minted elsewhere. The token arrives in the body and is handed
// to gh on its stdin, so it is never an argument in anybody's process table.
func (s *Server) handleGitHubToken(w http.ResponseWriter, r *http.Request) error {
	path, err := s.githubDir(r)
	if err != nil {
		return err
	}
	var req githubTokenRequest
	if err := httpx.DecodeJSON(r, &req); err != nil {
		return err
	}
	acc, err := s.modules.github.LoginWithToken(r.Context(), path, req.Host, req.Token)
	httpx.SetAudit(r, "github.signin.token", path, map[string]any{"ok": err == nil})
	if err != nil {
		return ghError(err)
	}
	if path == "" {
		s.modules.pullRequests.ForgetLogin()
	}
	httpx.JSON(w, http.StatusOK, acc)
	return nil
}

// handleGitHubConfigure is the button behind "git is not using this account":
// it writes the credential helper and the committer identity, which is the
// whole of the fix and is not something the operator can do from this page any
// other way.
func (s *Server) handleGitHubConfigure(w http.ResponseWriter, r *http.Request) error {
	path, err := s.githubDir(r)
	if err != nil {
		return err
	}
	acc, err := s.modules.github.Configure(r.Context(), path)
	httpx.SetAudit(r, "github.configure", path, map[string]any{"ok": err == nil})
	if err != nil {
		return ghError(err)
	}
	httpx.JSON(w, http.StatusOK, acc)
	return nil
}

func (s *Server) handleGitHubLogout(w http.ResponseWriter, r *http.Request) error {
	path, err := s.githubDir(r)
	if err != nil {
		return err
	}
	host := r.URL.Query().Get("host")
	err = s.modules.github.Logout(r.Context(), path, host)
	httpx.SetAudit(r, "github.signout", path, map[string]any{"ok": err == nil})
	if err != nil {
		return ghError(err)
	}
	if path == "" {
		s.modules.pullRequests.ForgetLogin()
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
	return nil
}
