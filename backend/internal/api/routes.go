package api

import (
	"net/http"
	"reflect"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/dockerx"
	"github.com/Wayy01/Just-Dashboard/backend/internal/httpx"
	"github.com/go-chi/chi/v5"
)

// Routes builds the whole API surface.
//
// The layering is deliberate and is the security contract of this service:
//
//	network allowlist  →  authentication  →  rate limit  →  capability  →  handler
//
// The rate limit is the credential's (apiLim.ByPrincipal), so it follows
// authentication. A route with no credential — sign-in, the webhooks, the
// hub's discovery — has a per-address limiter in front instead, and a
// credential that fails is counted per address (httpx.FailureBudget).
//
// Nothing below /api is reachable without passing every layer above it. There
// is no "UI-only" protection anywhere: the frontend hides controls a role
// cannot use, but the server re-decides every request on its own.
func (s *Server) Routes() http.Handler {
	r := chi.NewRouter()
	// The deploy key gate asks this router which route a request will reach,
	// so it is the whole tree, read at request time once it is built.
	root := r
	// The router's own refusals, an unknown path and a method a path does not
	// take, are answered in the API's envelope (route_methods.go). Set before
	// anything is mounted, so every subrouter inherits them.
	methods := &routeMethodTable{root: root}
	r.NotFound(routeNotFound)
	r.MethodNotAllowed(methods.methodNotAllowed)
	// First, so the id is on every answer and every log line below it.
	r.Use(httpx.RequestID)
	// The server has a header timeout and, for the sake of its streams, no
	// other: this is what keeps a body from being trickled in for ever.
	r.Use(httpx.BodyDeadline(httpx.BodyGrace, httpx.BodyMinRate))
	r.Use(httpx.RealIP(s.Cfg.TrustedProxies))
	r.Use(httpx.Recoverer(s.Log))
	r.Use(httpx.RequestLogger(s.Log))
	r.Use(httpx.SecurityHeaders)

	// Liveness is the only route outside the allowlist, and it reveals
	// nothing: a fixed body, no version, no hostname. Under /api/v1, the
	// routes that answer a caller who brings no credential at all are listed
	// in routes_test.go (publicAPIRoutes, agentPreEnrolmentRoutes). One of
	// them, an agent's /agent/info, does give the hostname and the version,
	// to the hub about to enrol it (handlers_agent.go).
	r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"status":"ok"}`))
	})

	r.Route("/api/v1", func(r chi.Router) {
		r.Use(httpx.AllowlistCIDRs(s.Cfg.AllowedCIDRs, s.Log))

		// Deploy webhooks authenticate with their own per-project HMAC
		// signature rather than a dashboard session, since they are called
		// by CI. They still sit behind the network allowlist.
		r.Route("/hooks", func(r chi.Router) {
			r.Use(s.apiLim.Middleware)
			// Audited like every other mutating group. Without this the only
			// trail was whatever the handler chose to write, and it wrote
			// nothing for an unknown hook id — so enumerating ids was silent,
			// on the one route reachable without a dashboard session.
			r.Use(httpx.AuditMutations(s.Audit))
			r.Method(http.MethodPost, "/deploy/{hookID}", s.handle(s.handleDeployWebhook))
			r.Method(http.MethodPost, "/providers/{provider}/{hookID}", s.handle(s.handleDeploymentProviderWebhook))
			// The GitHub App's one webhook: signed with the App's own secret
			// and routed by repository to whichever triggers asked for it.
			r.Method(http.MethodPost, "/github-app", s.handle(s.handleGitHubAppWebhook))
			r.Method(http.MethodPost, "/scoped/{hookID}", s.handle(s.handleDeploymentGenericWebhook))
		})
		r.Group(func(r chi.Router) {
			r.Use(s.apiLim.Middleware)
			r.Use(httpx.AuditMutations(s.Audit))
			r.Method(http.MethodPost, "/deploy/{id}/hooks/{triggerID}", s.handle(s.handleDeploymentGenericWebhook))
		})
		// A tailnet-only deployment's gate asks here about every request it
		// is sent (handlers_tailnet_whois.go). No session, as a webhook has
		// none: the handler answers only the proxy — a loopback caller no
		// other proxy forwarded — and refuses anybody else before it looks
		// anything up. Outside the API rate limit, because every request to
		// the deployment is one call here, and its few-second cache, not a
		// budget per address, is what bounds what reaches tailscaled.
		s.mountTailnetGate(r)

		if s.Cfg.AgentMode {
			// An agent has no human login surface at all: no password route,
			// no session, no second factor. The only way in is the hub's
			// certificate, and the only way to become that hub is /agent/enrol.
			s.mountAgentRoutes(r)
		} else {
			s.mountNetworkVantageMachineRoutes(r)
			// certbot's hook for the just-dashboard.com address's
			// wildcard: loopback only, its own credential
			// (handlers_appdomain.go).
			s.mountAppDomainHook(r)
			// The hub's discovery probe: no sign-in, behind the allowlist
			// and the per-address limit (handlers_hublink.go).
			s.mountHubHello(r)
			r.Group(func(r chi.Router) {
				r.Use(s.loginLim.Middleware)
				r.Use(httpx.AuditMutations(s.Audit))
				r.Use(httpx.RequireCSRF)
				r.Method(http.MethodPost, "/auth/login", s.handle(s.handleLogin))
				// A passkey's sign-in is a sign-in: the same budget per
				// address, the same audit, the same session at the end.
				s.mountPasskeySignInFinish(r)
				// So is a ticket from the linked Just Hub, for an account
				// that opted in (handlers_hubsignin.go).
				s.mountHubSignIn(r)
			})
			s.mountPasskeySignIn(r)

			// Half-authenticated: password proved, second factor outstanding.
			r.Group(func(r chi.Router) {
				r.Use(s.Authn.AuthenticatePartial)
				r.Use(s.apiLim.ByPrincipal)
				r.Use(httpx.AuditMutations(s.Audit))
				r.Use(httpx.RequireCSRF)
				r.Method(http.MethodGet, "/auth/session", s.handle(s.handleSession))
				r.Method(http.MethodPost, "/auth/logout", s.handle(s.handleLogout))
				// The second factor's own routes. A session that has given its
				// factors and owes a password change reaches none of them: from
				// there it has status, sign-out and the change, nothing else.
				r.Group(func(r chi.Router) {
					r.Use(httpx.RefuseOwedPasswordChange)
					r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/2fa/setup", s.handle(s.handleTOTPSetup))
					r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/2fa/enable", s.handle(s.handleTOTPEnable))
					// A hub session never owes a code (it is made complete), and a code
					// given from one would turn it into an ordinary session; refused
					// here, before the handler spends a guess from the account's
					// budget or audits a right code as a wrong one.
					r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/auth/2fa/verify", s.handle(s.handleTOTPVerify))
				})
			})
			r.Group(func(r chi.Router) {
				r.Use(s.Authn.AuthenticatePasswordChange)
				r.Use(s.apiLim.ByPrincipal)
				r.Use(httpx.AuditMutations(s.Audit))
				r.Use(httpx.RequireCSRF)
				r.Use(httpx.RequireSession)
				r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/account/password", s.handle(s.handleChangePassword))
			})
		}

		// The feature surface is the same program either way. What differs is
		// who is allowed to reach it: a person with a session or token, or the
		// one hub this agent was enrolled against.
		r.Group(func(r chi.Router) {
			if s.Cfg.AgentMode {
				r.Use(httpx.HubOnly(s.Agent))
			} else {
				// The one group a deploy key can enter, and only for the
				// routes deployKeyRoutes lists (deploy_keys.go).
				r.Use(s.Authn.AuthenticateFeatures(s.deployKeyGate(root), s.Audit))
			}
			r.Use(s.apiLim.ByPrincipal)
			r.Use(httpx.AuditMutations(s.Audit))
			r.Use(httpx.RequireCSRF)
			// A page's reads may share one container listing (dockerx's
			// listing_cache.go). A change's checks never do.
			r.Use(dockerx.MarkGETs)
			// A method a static path lacks is 405 there, never its {param}
			// sibling's handler with the action's name as the parameter. Last
			// in the chain, where the router's own 405 is answered from: after
			// authentication, and on the audit trail like any refused write.
			r.Use(methods.refuseShadowedMethods)
			// A page that asks again for what it already holds is told so
			// instead of being sent it (httpx.Revalidate).
			r.Use(httpx.Revalidate)
			r.Use(shareHostReads)

			s.mountAccountRoutes(r)
			s.mountSystemRoutes(r)
			s.mountDockerRoutes(r)
			s.mountVMRoutes(r)
			s.mountProcessRoutes(r)
			s.mountLogRoutes(r)
			s.mountTerminalRoutes(r)
			s.mountFileRoutes(r)
			s.mountGitRoutes(r)
			s.mountPackageRoutes(r)
			s.mountSelfUpdateRoutes(r)
			s.mountProxyRoutes(r)
			s.mountDatabaseRoutes(r)
			s.mountAssistantRoutes(r)
			s.mountBoardRoutes(r)
			s.mountLinuxUserRoutes(r)
			s.mountNetSecRoutes(r)
			s.mountNetworkRoutes(r)
			s.mountBackupRoutes(r)
			s.mountDeployRoutes(r)
			s.mountJobRoutes(r)
			s.mountGitHubPageRoutes(r)
			s.mountRemoteDesktopRoutes(r)
			s.mountMapRoutes(r)
			s.mountCLIRoutes(r)
		})

		if !s.Cfg.AgentMode {
			s.mountDatabaseMetricsExport(r)

			// The MCP endpoint (handlers_mcp.go) takes an MCP key and nothing
			// else, so no browser cookie reaches it and it needs no CSRF
			// header. An agent has no databases of its own to offer an AI
			// client.
			r.Group(func(r chi.Router) {
				r.Use(s.Authn.AuthenticateMCP)
				r.Use(s.apiLim.ByPrincipal)
				r.Use(httpx.AuditMutations(s.Audit))
				s.mountMCPRoutes(r)
			})
		}

		// Remote Desktop's stream bridge serves its own page, which posts
		// without the CSRF header; the bridge group asks for a same-site
		// Origin instead. An agent has no screen to stream to.
		if !s.Cfg.AgentMode {
			r.Group(func(r chi.Router) {
				r.Use(s.Authn.Authenticate)
				r.Use(s.streamLim.ByPrincipal)
				r.Use(httpx.AuditMutations(s.Audit))
				s.mountRemoteDesktopBridge(r)
			})
		}
	})
	// The OpenAPI description of the deployment routes is read off this
	// finished router (deploy_openapi.go), so it describes what was mounted.
	// It is built when first asked for rather than here: it costs ten times
	// what the rest of Routes does, and the tests build routes by the
	// thousand.
	s.deployOpenAPI.Store(&deployOpenAPISource{root: root})
	return r
}

func (s *Server) mountAccountRoutes(r chi.Router) {
	r.Route("/account", func(r chi.Router) {
		r.Use(httpx.RequireSession)
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/recovery-codes", s.handle(s.handleRecoveryCodesRegen))
		// Enrolling is on the half-authenticated group above, because that is
		// where an install requiring 2FA sends you. Turning it off is only
		// ever done by somebody already signed in, so it lives here.
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/2fa/disable", s.handle(s.handleDisableTOTP))
		r.Method(http.MethodGet, "/sessions", s.handle(s.handleListOwnSessions))
		r.Method(http.MethodDelete, "/sessions/{id}", s.handle(s.handleRevokeOwnSession))
		r.Method(http.MethodPost, "/sessions/revoke-others", s.handle(s.handleRevokeOtherSessions))
		// Passkeys are the account holder's own, from a complete session;
		// registering one asks for the password (and code) again.
		s.mountAccountPasskeys(r)
		r.Method(http.MethodPatch, "/profile", s.handle(s.handleUpdateProfile))
		r.Method(http.MethodPut, "/workspace", s.handle(s.handleSetWorkspace))
		// "Let Just Hub sign me in" (handlers_hubsignin.go).
		s.mountHubSignInGrant(r)
		r.Method(http.MethodGet, "/avatar", s.handle(s.handleOwnAvatar))
		r.Method(http.MethodPost, "/avatar", s.handle(s.handleUploadOwnAvatar))
		r.Method(http.MethodDelete, "/avatar", s.handle(s.handleDeleteOwnAvatar))
	})

	r.Route("/tokens", func(r chi.Router) {
		r.Method(http.MethodGet, "/", s.handle(s.handleListTokens))
		r.Group(func(r chi.Router) {
			r.Use(httpx.RequireSession)
			r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/", s.handle(s.handleCreateToken))
			// A key for an AI client, and the databases it reaches
			// (handlers_mcp_keys.go).
			r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/mcp", s.handle(s.handleCreateMCPToken))
			// A key for the jd command line and CI (deploy_keys.go): it holds
			// the administrator role, so only an administrator makes one.
			r.With(httpx.RequireCapability(auth.CapSystemAdmin), httpx.RefuseHubSession).
				Method(http.MethodPost, "/deploy", s.handle(s.handleCreateDeployToken))
			r.With(httpx.RefuseHubSession).Method(http.MethodPut, "/{id}/connections", s.handle(s.handleSetMCPTokenConnections))
			r.Method(http.MethodDelete, "/{id}", s.handle(s.handleRevokeToken))
			r.Group(func(r chi.Router) {
				r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
				s.destructive(r, func(r chi.Router) {
					r.Method(http.MethodDelete, "/{id}/record", s.handle(s.handleDeleteTokenRecord))
				})
			})
		})
	})

	r.Route("/dashboard-users", func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Use(httpx.RequireSession)
		r.Method(http.MethodGet, "/", s.handle(s.handleListUsers))
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/", s.handle(s.handleCreateUser))
		r.With(httpx.RefuseHubSession).Method(http.MethodPatch, "/{id}", s.handle(s.handleUpdateUser))
		r.Method(http.MethodGet, "/{id}/avatar", s.handle(s.handleUserAvatar))
		r.With(httpx.RefuseHubSession).Method(http.MethodPost, "/{id}/reset-totp", s.handle(s.handleResetUserTOTP))
		s.destructive(r, func(r chi.Router) {
			r.With(httpx.RefuseHubSession).Method(http.MethodDelete, "/{id}", s.handle(s.handleDeleteUser))
		})
	})

	r.Route("/audit", func(r chi.Router) {
		r.Use(httpx.RequireCapability(auth.CapSystemAdmin))
		r.Method(http.MethodGet, "/", s.handle(s.handleAuditList))
	})
}

// destructive marks routes whose effects cannot be undone.
//
// It is the one marker for that, and it is applied to every such route even
// where the surrounding group already demands a stricter capability — nesting
// it inside a system.admin group costs nothing (admin holds every capability)
// and buys the tighter rate budget plus one honest answer to "which routes are
// irreversible?". Only the deletion routes listed in security invariant 3
// additionally enforce a typed phrase inside their handlers.
//
// A route whose request is destructive only for some bodies cannot sit inside
// it, and applies the same capability check and budget by hand once it knows
// (POST /databases/{id}/query, where it depends on the SQL, and the deployment
// run route's stop and restart, for example). A grep for destrLim finds them,
// with the few callers that are not routes of that kind: the hub account
// link's actor, the MCP rollback tool and pprof. Not every delete, restore or
// revoke route is under it yet; which of them belong here is tracked
// separately (SEC-09 in the 26 Nov 2026 audit).
func (s *Server) destructive(r chi.Router, fn func(chi.Router)) {
	r.Group(func(r chi.Router) {
		r.Use(markDestructive)
		r.Use(httpx.RequireCapability(auth.CapDestructive))
		r.Use(s.destrLim.ByPrincipal)
		fn(r)
	})
}

// markDestructive is s.destructive's mark on every route it wraps. It does
// nothing to a request; its presence in a route's middleware chain, found by
// function identity as requiresSession finds httpx.RequireSession, is how the
// deployment API's description (x-destructive) and the MCP tools generated
// from it read a route as destructive. RequireCapability is a closure and
// cannot be told apart from the other capabilities' by identity.
func markDestructive(next http.Handler) http.Handler { return next }

// isDestructive reports whether s.destructive wraps a route, read off the
// middleware chain chi.Walk gives for it.
func isDestructive(middlewares []func(http.Handler) http.Handler) bool {
	want := reflect.ValueOf(markDestructive).Pointer()
	for _, mw := range middlewares {
		if reflect.ValueOf(mw).Pointer() == want {
			return true
		}
	}
	return false
}
