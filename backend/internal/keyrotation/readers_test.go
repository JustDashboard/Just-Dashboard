package keyrotation_test

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"testing"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/auth"
	"github.com/Wayy01/Just-Dashboard/backend/internal/auth/passkeytest"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backuppeers"
	"github.com/Wayy01/Just-Dashboard/backend/internal/backups"
	"github.com/Wayy01/Just-Dashboard/backend/internal/deploy"
	"github.com/Wayy01/Just-Dashboard/backend/internal/githubapp"
	"github.com/Wayy01/Just-Dashboard/backend/internal/keyrotation/rotationtest"
	"github.com/Wayy01/Just-Dashboard/backend/internal/logdrain"
	"github.com/Wayy01/Just-Dashboard/backend/internal/netvantage"
	"github.com/Wayy01/Just-Dashboard/backend/internal/secretstore"
	"github.com/Wayy01/Just-Dashboard/backend/internal/stacks"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/pquerna/otp/totp"
)

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// The authenticator keeps its original user handle across both rotations.
// The second rotation must rewrap the same seed, not the previous AES key.
func TestPasskeyAndTOTPAfterTwoRotations(t *testing.T) {
	ctx := t.Context()
	f := rotationtest.New(t)
	service := func() *auth.Service { return auth.NewService(f.Store, f.Sealer, time.Hour, time.Hour, false) }
	const password = "Example-Fixture-42!"
	u, err := service().CreateUser(ctx, "fixture", password, auth.RoleAdmin, false)
	check(t, err)
	login, err := service().Login(ctx, u.Username, password, "127.0.0.1", "test")
	check(t, err)
	rp := auth.RelyingParty{ID: "dashboard.example.test", Origin: "https://dashboard.example.test"}
	creation, challenge, err := service().BeginPasskeyRegistration(ctx, u.ID, login.SessionID, rp)
	check(t, err)
	key := passkeytest.New()
	response := key.Register(creation.Response.Challenge.String(), []byte(creation.Response.User.ID.(protocol.URLEncodedBase64)), rp.ID, rp.Origin)
	_, err = service().FinishPasskeyRegistration(ctx, u.ID, login.SessionID, challenge, "fixture", rp, response)
	check(t, err)
	enrollment, err := service().BeginTOTPEnrollment(ctx, u.ID)
	check(t, err)
	initial := f.Sealer
	for range 2 {
		f.Rotate(t)
		for _, label := range []string{"deploy.hostname", deploy.BuildValueKeyLabel} {
			if !bytes.Equal(initial.DeriveHMAC(label, nil), f.Sealer.DeriveHMAC(label, nil)) {
				t.Fatal("derivation changed")
			}
		}
	}
	code, err := totp.GenerateCode(enrollment.Secret, time.Now())
	check(t, err)
	_, err = service().ConfirmTOTPEnrollmentForSession(ctx, u.ID, login.SessionID, code)
	check(t, err)
	assertion, challenge, err := service().BeginPasskeyLogin(ctx, rp)
	check(t, err)
	response = key.Assert(assertion.Response.Challenge.String(), rp.ID, rp.Origin)
	result, _, err := service().FinishPasskeyLogin(ctx, challenge, rp, response, "127.0.0.1", "test")
	check(t, err)
	if !result.NeedsTOTP {
		t.Fatal("passkey login skipped the required second factor")
	}
}

func TestPackageReadersAfterRotation(t *testing.T) {
	f := rotationtest.New(t)
	ctx := t.Context()
	roots := []string{t.TempDir()}
	projects := func() *deploy.Store { return deploy.NewStore(f.Store, f.Sealer, roots) }
	plans := func() *deploy.PlanningStore { return deploy.NewPlanningStore(f.Store, f.Sealer, roots) }
	stack := func() *stacks.Store { return stacks.NewStore(f.Store.DB, f.Sealer) }
	peers := func() *backuppeers.SenderKeys { return &backuppeers.SenderKeys{Settings: f.Store, Sealer: f.Sealer} }
	archives := func() *backups.Store { return backups.NewStore(f.Store, f.Sealer) }
	drains := func() *logdrain.Store { return logdrain.NewStore(f.Store, f.Sealer) }
	vault := func() *secretstore.Repository { return secretstore.NewRepository(f.Store, f.Sealer) }
	app := func() *githubapp.Store { return githubapp.NewStore(f.Store.DB, f.Sealer) }
	project, hook, err := projects().Create(ctx, &deploy.Project{Name: "fixture", RepoPath: roots[0]})
	check(t, err)
	env, revision, err := deploy.NewOrchestrationStore(f.Store).ProductionEnvironment(ctx, project.ID)
	check(t, err)
	check(t, projects().SetEnv(ctx, project.ID, "FIXTURE", "test legacy"))
	value := "test variable"
	_, err = plans().PutVariable(ctx, project.ID, env, "TOKEN", "test", deploy.VariableWriteRequest{Revision: revision, Value: &value, Sensitivity: "secret", Scopes: []string{"runtime"}})
	check(t, err)
	check(t, stack().Register(ctx, project.ID, env, "fixture", "", "test"))
	check(t, stack().Credentials(project.ID).Put(ctx, "test", "test credential"))
	public, err := peers().Offer(ctx)
	check(t, err)
	recipient, err := archives().EnsureArchiveKey(ctx)
	check(t, err)
	drain, err := drains().Create(ctx, logdrain.Write{Name: "fixture", Kind: logdrain.KindOTLP, Endpoint: "https://logs.example.test", Streams: []string{"output"}, Headers: &[]logdrain.Header{{Name: "Authorization", Value: "test header"}}})
	check(t, err)
	saved, err := vault().Create(ctx, secretstore.Write{Name: "fixture", Kind: secretstore.KindVault, Address: "https://vault.example.test", Credentials: &map[string]string{"token": "test-token"}}, "test")
	check(t, err)
	check(t, app().Save(ctx, githubapp.Credentials{ID: 1, ClientSecret: "test app"}))
	check(t, netvantage.New(f.Store, f.Sealer).Ready())
	f.Rotate(t)

	mac := hmac.New(sha256.New, []byte(hook))
	mac.Write([]byte("test"))
	check(t, projects().VerifySignature(ctx, project.ID, []byte("test"), "sha256="+hex.EncodeToString(mac.Sum(nil))))
	if got, err := projects().EnvMap(ctx, project.ID); err != nil || got["FIXTURE"] != "test legacy" {
		t.Fatal("legacy variable lost")
	}
	if got, err := plans().RevealVariable(ctx, project.ID, env, "TOKEN"); err != nil || got.Value != value {
		t.Fatal("variable revision lost")
	}
	if _, err := f.Store.DB.Exec("UPDATE deploy_variable_revisions SET value_enc=''"); err == nil {
		t.Fatal("variable immutability trigger missing")
	}
	if got, ok, err := stack().Credentials(project.ID).Get(ctx, "test"); err != nil || !ok || got != "test credential" {
		t.Fatal("stack credential lost")
	}
	if got, err := peers().Offer(ctx); err != nil || got != public {
		t.Fatal("sender key changed")
	}
	if got, err := archives().EnsureArchiveKey(ctx); err != nil || got != recipient {
		t.Fatal("archive identity changed")
	}
	if got, err := drains().Get(ctx, drain.ID); err != nil || len(got.HeaderNames) != 1 {
		t.Fatal("drain credentials lost")
	}
	if got, err := vault().Get(ctx, saved.ID); err != nil || len(got.CredentialNames) != 1 {
		t.Fatal("vault credential lost")
	}
	if got, err := app().Load(ctx); err != nil || got.ClientSecret != "test app" {
		t.Fatal("app credential lost")
	}
	check(t, netvantage.New(f.Store, f.Sealer).Ready())
}
