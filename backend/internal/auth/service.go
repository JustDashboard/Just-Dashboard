// Package auth owns who a request comes from and what that identity may do:
// accounts and password hashing (service.go, crypto.go), sessions (session.go,
// hub_signin.go), TOTP and recovery codes (totp.go), passkeys (passkeys.go),
// API, deploy and MCP keys (tokens*.go), roles and capabilities (roles.go),
// and the Sealer that encrypts stored secrets under the master key. It serves
// no HTTP: reading a credential off a request and refusing it is httpx's, and
// the host's Linux accounts are linuxusers. See "Auth, secrets, state" in
// docs/internal/architecture/runtime-boundaries.md.
package auth

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"time"

	"github.com/Wayy01/Just-Dashboard/backend/internal/store"
	"github.com/pquerna/otp/totp"
)

var (
	ErrInvalidCredentials = errors.New("invalid username or password")
	ErrAccountLocked      = errors.New("account temporarily locked after repeated failed logins")
	ErrAccountDisabled    = errors.New("account disabled")
	ErrTOTPAlreadyEnabled = errors.New("two-factor authentication is already enabled")
	ErrInvalidTOTP        = errors.New("invalid verification code")
	ErrSecondFactorLocked = errors.New("two-factor temporarily locked after repeated wrong codes; wait 15 minutes, or ask an administrator to reset it")
	ErrTOTPRequired       = errors.New("this dashboard requires two-factor authentication, so it cannot be turned off")
	ErrNotFound           = errors.New("not found")
	ErrLastAdmin          = errors.New("cannot remove the last enabled admin")
)

const (
	maxFailedLogins = 5
	maxFailedCodes  = 5
	lockoutWindow   = 15 * time.Minute
	totpIssuer      = "Just Dashboard"
)

type Service struct {
	st         *store.Store
	sealer     *Sealer
	sessionTTL time.Duration
	idleTTL    time.Duration
	require2FA bool
	// hubCheck and hubEnded are hub sign-in's (hub_signin.go). They are
	// atomic because hub link wiring may install them while sessions are
	// already being resolved, as a restart inside one process does in tests.
	hubCheck atomic.Pointer[HubSessionCheck]
	hubEnded atomic.Pointer[func(context.Context, HubGrantEnd)]
}

func NewService(st *store.Store, sealer *Sealer, sessionTTL, idleTTL time.Duration, require2FA bool) *Service {
	return &Service{st: st, sealer: sealer, sessionTTL: sessionTTL, idleTTL: idleTTL, require2FA: require2FA}
}

// Require2FA reports whether an account with no authenticator is allowed in.
//
// The policy is a setting rather than a constant, and the two states differ
// only in what happens to an account that has not enrolled: with it on, a
// password buys a session that reaches the enrolment routes and nothing else;
// with it off, that account is signed in and invited to enrol later. What it
// never does is weaken an account that *has* enrolled — a user with an
// authenticator is always asked for a code, whatever this says.
func (s *Service) Require2FA() bool { return s.require2FA }

type User struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	// DisplayName is the name the account shows as. It is the username as it
	// was typed when the account was made — case kept — until somebody sets
	// it; the sign-in key underneath stays lower case so a login is never
	// refused over a capital letter.
	DisplayName  string    `json:"displayName"`
	Role         Role      `json:"role"`
	TOTPEnabled  bool      `json:"totpEnabled"`
	Disabled     bool      `json:"disabled"`
	MustChangePW bool      `json:"mustChangePassword"`
	LastLoginAt  time.Time `json:"lastLoginAt,omitzero"`
	CreatedAt    time.Time `json:"createdAt,omitzero"`
	// AvatarVersion is when the picture was last set, or zero for none. It is
	// the cache key a client appends to the avatar URL, so a new upload shows
	// at once and an unchanged one is not fetched again.
	AvatarVersion int64 `json:"avatarVersion"`
	// NeedsOnboarding holds from the moment an account is made until its
	// holder has said what they use the dashboard for, or skipped the
	// question. The shell asks it once, after sign-in.
	NeedsOnboarding bool `json:"needsOnboarding"`
	// HiddenSections are the sections this account keeps out of its sidebar.
	// They narrow what the shell draws and nothing the account may do: every
	// route still answers by role, and a link into a hidden section opens it.
	HiddenSections []string `json:"hiddenSections"`
}

func scanUser(row interface{ Scan(...any) error }) (*User, string, string, int, int64, error) {
	var (
		u          User
		role       string
		pwHash     string
		totpSecret string
		totpOK     int
		disabled   int
		mustChange int
		failed     int
		locked     int64
		lastLogin  int64
		created    int64
		onboarding int
		hidden     string
	)
	err := row.Scan(&u.ID, &u.Username, &pwHash, &role, &totpSecret, &totpOK, &disabled, &mustChange, &failed, &locked, &lastLogin, &created, &u.DisplayName, &u.AvatarVersion, &onboarding, &hidden)
	if err != nil {
		return nil, "", "", 0, 0, err
	}
	if err := u.finish(lastLogin, hidden); err != nil {
		return nil, "", "", 0, 0, err
	}
	u.NeedsOnboarding = onboarding == 1
	u.Role = Role(role)
	u.TOTPEnabled = totpOK == 1
	u.Disabled = disabled == 1
	u.MustChangePW = mustChange == 1
	u.CreatedAt = time.Unix(created, 0).UTC()
	return &u, pwHash, totpSecret, failed, locked, nil
}

const userCols = `id, username, password_hash, role, totp_secret, totp_enabled, disabled, must_change_pw, failed_count, locked_until, last_login_at, created_at, display_name, avatar_at, needs_onboarding, hidden_sections`

func (s *Service) UserByID(ctx context.Context, id int64) (*User, error) {
	var row accountRow
	err := s.st.PreparedRow(ctx, `SELECT `+accountCols+` FROM users u INDEXED BY idx_users_request WHERE u.id = ?`, id).
		Scan(row.into()...)
	if err == sql.ErrNoRows {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return row.user()
}

// accountCols are the columns of users an account is, without its credentials:
// those of idx_users_request, which every read of them names so that none
// walks the account's picture (store.postColumnSchema says why). accountRow
// reads them in this order.
const accountCols = `u.id, u.username, u.role, u.totp_enabled, u.disabled, u.must_change_pw, u.last_login_at, u.created_at, u.display_name, u.avatar_at, u.needs_onboarding, u.hidden_sections`

type accountRow struct {
	id, lastLogin, created, avatarAt       sql.NullInt64
	username, role, displayName, hidden    sql.NullString
	totpOK, disabled, mustChange, onboards sql.NullBool
}

func (r *accountRow) into() []any {
	return []any{&r.id, &r.username, &r.role, &r.totpOK, &r.disabled, &r.mustChange, &r.lastLogin,
		&r.created, &r.displayName, &r.avatarAt, &r.onboards, &r.hidden}
}

// user is the account read, or ErrNotFound where an outer join found none.
func (r *accountRow) user() (*User, error) {
	if !r.id.Valid {
		return nil, ErrNotFound
	}
	u := &User{
		ID: r.id.Int64, Username: r.username.String, Role: Role(r.role.String), DisplayName: r.displayName.String,
		TOTPEnabled: r.totpOK.Bool, Disabled: r.disabled.Bool, MustChangePW: r.mustChange.Bool,
		CreatedAt: time.Unix(r.created.Int64, 0).UTC(), AvatarVersion: r.avatarAt.Int64, NeedsOnboarding: r.onboards.Bool,
	}
	return u, u.finish(r.lastLogin.Int64, r.hidden.String)
}

// finish fills in what an account's row spells its own way.
func (u *User) finish(lastLogin int64, hidden string) error {
	if err := json.Unmarshal([]byte(hidden), &u.HiddenSections); err != nil {
		return fmt.Errorf("hidden sections of user %d: %w", u.ID, err)
	}
	if u.DisplayName == "" {
		u.DisplayName = u.Username
	}
	if lastLogin > 0 {
		u.LastLoginAt = time.Unix(lastLogin, 0).UTC()
	}
	return nil
}

func (s *Service) ListUsers(ctx context.Context) ([]*User, error) {
	rows, err := s.st.DB.QueryContext(ctx, `SELECT `+accountCols+` FROM users u INDEXED BY idx_users_request ORDER BY u.username`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*User{}
	for rows.Next() {
		var row accountRow
		if err := rows.Scan(row.into()...); err != nil {
			return nil, err
		}
		u, err := row.user()
		if err != nil {
			return nil, err
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

func (s *Service) CreateUser(ctx context.Context, username, password string, role Role, mustChange bool) (*User, error) {
	return s.CreateUserWithDisplayName(ctx, username, "", password, role, mustChange)
}

// CreateUserWithDisplayName validates both names before inserting the account.
// An omitted display name keeps the spelling typed for the sign-in name.
func (s *Service) CreateUserWithDisplayName(ctx context.Context, username, displayName, password string, role Role, mustChange bool) (*User, error) {
	typedName, err := normaliseDisplayName(username)
	if err != nil {
		return nil, err
	}
	if displayName == "" {
		displayName = typedName
	}
	displayName, err = normaliseDisplayName(displayName)
	if err != nil {
		return nil, err
	}
	username, err = normaliseUsername(username)
	if err != nil {
		return nil, err
	}
	if !role.Valid() {
		return nil, fmt.Errorf("unknown role %q", role)
	}
	if err := ValidatePasswordStrength(password); err != nil {
		return nil, err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return nil, err
	}
	mc := 0
	if mustChange {
		mc = 1
	}
	// Every account made from here on is asked what it is for on its first
	// sign-in; the column's default is for the accounts that predate asking.
	res, err := s.st.DB.ExecContext(ctx,
		`INSERT INTO users(username, password_hash, role, must_change_pw, created_at, display_name, needs_onboarding) VALUES(?,?,?,?,?,?,1)`,
		username, hash, string(role), mc, time.Now().Unix(), displayName)
	if err != nil {
		if strings.Contains(err.Error(), "UNIQUE") {
			return nil, fmt.Errorf("user %q already exists", username)
		}
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.UserByID(ctx, id)
}

const maxNameLen = 64

// normaliseUsername is the sign-in key: trimmed, lower-cased, one word. The
// rule is deliberately loose about characters — every username that already
// exists must keep working — and strict only about the two things that would
// make a name unusable as a key: whitespace inside it, and nothing at all.
func normaliseUsername(raw string) (string, error) {
	name := strings.TrimSpace(strings.ToLower(raw))
	if name == "" {
		return "", errors.New("username required")
	}
	if len(name) > maxNameLen {
		return "", fmt.Errorf("username must be at most %d characters", maxNameLen)
	}
	for _, r := range name {
		if r < 0x21 || r == 0x7f {
			return "", errors.New("username cannot contain spaces or control characters")
		}
	}
	return name, nil
}

// normaliseDisplayName is the name shown: trimmed, one line, case kept.
func normaliseDisplayName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", errors.New("name required")
	}
	if len(name) > maxNameLen {
		return "", fmt.Errorf("name must be at most %d characters", maxNameLen)
	}
	if strings.ContainsAny(name, "\r\n\t") {
		return "", errors.New("name must be one line")
	}
	return name, nil
}

// Profile is the part of an account its holder can rewrite: the sign-in name
// and the name shown. A nil field is left alone.
type Profile struct {
	Username    *string
	DisplayName *string
}

// SetProfile renames an account. The sign-in name is unique across the
// dashboard and lower-cased like every lookup; a rename that collides with
// another account is refused rather than silently adjusted.
func (s *Service) SetProfile(ctx context.Context, userID int64, p Profile) error {
	p, err := p.normalised()
	if err != nil {
		return err
	}
	if p.Username == nil && p.DisplayName == nil {
		return nil
	}
	_, err = s.st.DB.ExecContext(ctx, `UPDATE users SET
		username = COALESCE(?, username), display_name = COALESCE(?, display_name) WHERE id = ?`,
		p.Username, p.DisplayName, userID)
	if err != nil && p.Username != nil && strings.Contains(err.Error(), "UNIQUE") {
		return fmt.Errorf("user %q already exists", *p.Username)
	}
	return err
}

func (p Profile) normalised() (Profile, error) {
	if p.Username != nil {
		name, err := normaliseUsername(*p.Username)
		if err != nil {
			return Profile{}, err
		}
		p.Username = &name
	}
	if p.DisplayName != nil {
		name, err := normaliseDisplayName(*p.DisplayName)
		if err != nil {
			return Profile{}, err
		}
		p.DisplayName = &name
	}
	return p, nil
}

// MaxAvatarBytes bounds a stored picture. The client resizes to a small
// square before upload, so anything near this is not a photo of a face.
const MaxAvatarBytes = 512 << 10

// SetAvatar stores an account's picture. The bytes are stored as sent — the
// caller has already decoded them to prove they are an image of the declared
// type — and the version stamp changes so every cached copy is replaced.
func (s *Service) SetAvatar(ctx context.Context, userID int64, data []byte, mimeType string) error {
	if len(data) == 0 {
		return errors.New("empty image")
	}
	if len(data) > MaxAvatarBytes {
		return fmt.Errorf("image must be at most %d KB", MaxAvatarBytes>>10)
	}
	res, err := s.st.DB.ExecContext(ctx,
		`UPDATE users SET avatar = ?, avatar_type = ?, avatar_at = ? WHERE id = ?`,
		data, mimeType, time.Now().Unix(), userID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	return nil
}

// ClearAvatar removes the picture; the account falls back to its initials.
func (s *Service) ClearAvatar(ctx context.Context, userID int64) error {
	_, err := s.st.DB.ExecContext(ctx,
		`UPDATE users SET avatar = x'', avatar_type = '', avatar_at = 0 WHERE id = ?`, userID)
	return err
}

// Avatar is the stored picture and its type, or ErrNotFound when the account
// has none — an absence, not a failure, which is why it is the same error a
// missing account returns.
func (s *Service) Avatar(ctx context.Context, userID int64) ([]byte, string, error) {
	var (
		data     []byte
		mimeType string
	)
	err := s.st.DB.QueryRowContext(ctx, `SELECT avatar, avatar_type FROM users WHERE id = ?`, userID).Scan(&data, &mimeType)
	if err == sql.ErrNoRows || (err == nil && len(data) == 0) {
		return nil, "", ErrNotFound
	}
	if err != nil {
		return nil, "", err
	}
	return data, mimeType, nil
}

func ValidatePasswordStrength(pw string) error {
	if len(pw) < 12 {
		return errors.New("password must be at least 12 characters")
	}
	var hasUpper, hasLower, hasDigit, hasOther bool
	for _, r := range pw {
		switch {
		case r >= 'A' && r <= 'Z':
			hasUpper = true
		case r >= 'a' && r <= 'z':
			hasLower = true
		case r >= '0' && r <= '9':
			hasDigit = true
		default:
			hasOther = true
		}
	}
	classes := 0
	for _, ok := range []bool{hasUpper, hasLower, hasDigit, hasOther} {
		if ok {
			classes++
		}
	}
	if classes < 3 {
		return errors.New("password must mix at least three of: uppercase, lowercase, digits, symbols")
	}
	return nil
}

func (s *Service) SetPassword(ctx context.Context, userID int64, password string) error {
	if err := ValidatePasswordStrength(password); err != nil {
		return err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	// A new password ends a hub sign-in grant with it (hub_signin.go).
	return s.changeEndingHubGrant(ctx, userID, HubEndPasswordChanged, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx,
			`UPDATE users SET password_hash = ?, must_change_pw = 0 WHERE id = ?`, hash, userID)
		return err
	})
}

// changeEndingHubGrant runs change in one transaction together with the end of
// the account's hub sign-in grant and the revocation of its hub sessions, and
// reports the end once it has committed (hub-link-protocol.md section 9.3).
func (s *Service) changeEndingHubGrant(ctx context.Context, userID int64, reason string, change func(*sql.Tx) error) error {
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	end, err := endHubGrantTx(ctx, tx, userID, reason)
	if err != nil {
		return err
	}
	if err := change(tx); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	s.hubEndedAfterCommit(ctx, end)
	return nil
}

func (s *Service) VerifyUserPassword(ctx context.Context, userID int64, password string) bool {
	var hash string
	if err := s.st.DB.QueryRowContext(ctx, `SELECT password_hash FROM users WHERE id = ?`, userID).Scan(&hash); err != nil {
		return false
	}
	return VerifyPassword(password, hash)
}

func (s *Service) SetRole(ctx context.Context, userID int64, role Role) error {
	if !role.Valid() {
		return fmt.Errorf("unknown role %q", role)
	}
	if role != RoleAdmin {
		if err := s.guardLastAdmin(ctx, userID); err != nil {
			return err
		}
	}
	_, err := s.st.DB.ExecContext(ctx, `UPDATE users SET role = ? WHERE id = ?`, string(role), userID)
	return err
}

func (s *Service) SetDisabled(ctx context.Context, userID int64, disabled bool) error {
	if disabled {
		if err := s.guardLastAdmin(ctx, userID); err != nil {
			return err
		}
	}
	if !disabled {
		_, err := s.st.DB.ExecContext(ctx, `UPDATE users SET disabled = 0 WHERE id = ?`, userID)
		return err
	}
	return s.changeEndingHubGrant(ctx, userID, HubEndAccountDisabled, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET disabled = 1 WHERE id = ?`, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
		return err
	})
}

func (s *Service) DeleteUser(ctx context.Context, userID int64) error {
	if err := s.guardLastAdmin(ctx, userID); err != nil {
		return err
	}
	return s.changeEndingHubGrant(ctx, userID, HubEndAccountDeleted, func(tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `DELETE FROM users WHERE id = ?`, userID)
		return err
	})
}

// guardLastAdmin refuses changes that would leave the dashboard with no way in.
func (s *Service) guardLastAdmin(ctx context.Context, userID int64) error {
	return guardLastAdmin(ctx, s.st.DB, userID)
}

func guardLastAdmin(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, userID int64) error {
	var role string
	var disabled int
	err := db.QueryRowContext(ctx, `SELECT role, disabled FROM users WHERE id = ?`, userID).Scan(&role, &disabled)
	if err == sql.ErrNoRows {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if Role(role) != RoleAdmin || disabled == 1 {
		return nil
	}
	var others int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?`, userID).Scan(&others); err != nil {
		return err
	}
	if others == 0 {
		return ErrLastAdmin
	}
	return nil
}

// --- login ---

type LoginResult struct {
	User        *User
	Token       string
	SessionID   string
	NeedsTOTP   bool
	NeedsEnroll bool
	ExpiresAt   time.Time
}

func (s *Service) Login(ctx context.Context, username, password, ip, userAgent string) (*LoginResult, error) {
	username = strings.TrimSpace(strings.ToLower(username))
	row := s.st.DB.QueryRowContext(ctx, `SELECT `+userCols+` FROM users WHERE username = ?`, username)
	u, pwHash, _, _, lockedUntil, err := scanUser(row)
	if err == sql.ErrNoRows {
		// Spend comparable time on unknown users so the response does not
		// disclose which usernames exist.
		HashPassword(password)
		return nil, ErrInvalidCredentials
	}
	if err != nil {
		return nil, err
	}
	now := time.Now()
	if lockedUntil > now.Unix() {
		return nil, ErrAccountLocked
	}
	if u.Disabled {
		return nil, ErrAccountDisabled
	}
	if !VerifyPassword(password, pwHash) {
		// Outlives the request: a client that hangs up after its guess has
		// still spent it.
		writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		locked, err := countFailure(writeCtx, s.st.DB, failedLogins, u.ID)
		if err != nil {
			return nil, err
		}
		if locked {
			return nil, ErrAccountLocked
		}
		return nil, ErrInvalidCredentials
	}
	// A lock set while this password was being checked stands.
	res, err := s.st.DB.ExecContext(ctx,
		`UPDATE users SET failed_count = 0, locked_until = 0 WHERE id = ? AND locked_until <= ?`, u.ID, now.Unix())
	if err != nil {
		return nil, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return nil, err
	} else if n != 1 {
		return nil, ErrAccountLocked
	}
	return s.startSession(ctx, u, ip, userAgent, "password")
}

// failureCounter is one of the counts that locks an account for lockoutWindow.
// The columns are constants, never input.
type failureCounter struct {
	count, lockedUntil string
	limit              int
}

var (
	failedLogins = failureCounter{count: "failed_count", lockedUntil: "locked_until", limit: maxFailedLogins}
	failedCodes  = failureCounter{count: "totp_failed_count", lockedUntil: "totp_locked_until", limit: maxFailedCodes}
)

// countFailure adds one failure in a single statement, so failures arriving
// together each count, and reports whether the account is now locked.
func countFailure(ctx context.Context, db interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, c failureCounter, userID int64) (bool, error) {
	now := time.Now()
	var lockedUntil int64
	err := db.QueryRowContext(ctx, fmt.Sprintf(`UPDATE users SET
		%[1]s = CASE WHEN %[1]s + 1 >= ? THEN 0 ELSE %[1]s + 1 END,
		%[2]s = CASE WHEN %[1]s + 1 >= ? THEN ? ELSE %[2]s END
		WHERE id = ? RETURNING %[2]s`, c.count, c.lockedUntil),
		c.limit, c.limit, now.Add(lockoutWindow).Unix(), userID).Scan(&lockedUntil)
	if err != nil {
		return false, err
	}
	return lockedUntil > now.Unix(), nil
}

// startSession is where every sign-in becomes a session, a password's and a
// passkey's alike, so what a new session owes is decided in one place.
func (s *Service) startSession(ctx context.Context, u *User, ip, userAgent, method string) (*LoginResult, error) {
	// A session starts un-elevated whenever a second factor is still owed —
	// an enrolled authenticator, or an unenrolled account on an install that
	// demands one. Nothing beyond the 2FA endpoints accepts it until that
	// factor is proved. The one case that starts complete is the account with
	// nothing left to prove: no authenticator, and no policy requiring one.
	// A passkey replaces the password here and nothing more: it does not
	// count as the second factor.
	complete := !u.TOTPEnabled && !s.require2FA
	sess, token, err := s.newSession(ctx, u.ID, ip, userAgent, complete, method)
	if err != nil {
		return nil, err
	}
	res := &LoginResult{User: u, Token: token, SessionID: sess.ID, ExpiresAt: sess.ExpiresAt}
	switch {
	case u.TOTPEnabled:
		res.NeedsTOTP = true
	case s.require2FA:
		res.NeedsEnroll = true
	default:
		// elevate() is what stamps last_login_at everywhere else; a session
		// that never passes through it would leave that column reading
		// "never" for the accounts that sign in most often.
		if _, err := s.st.DB.ExecContext(ctx,
			`UPDATE users SET last_login_at = ? WHERE id = ?`, time.Now().Unix(), u.ID); err != nil {
			return nil, err
		}
	}
	return res, nil
}

// --- TOTP ---

type EnrollmentSecret struct {
	Secret string `json:"secret"`
	URL    string `json:"otpauthUrl"`
}

func (s *Service) BeginTOTPEnrollment(ctx context.Context, userID int64) (*EnrollmentSecret, error) {
	u, err := s.UserByID(ctx, userID)
	if err != nil {
		return nil, err
	}
	key, err := totp.Generate(totp.GenerateOpts{Issuer: totpIssuer, AccountName: u.Username})
	if err != nil {
		return nil, err
	}
	sealed, err := s.sealer.Seal(key.Secret())
	if err != nil {
		return nil, err
	}
	// Stored but not yet enabled: enrollment only completes once the user
	// proves they can generate a code from it.
	res, err := s.st.DB.ExecContext(ctx,
		`UPDATE users SET totp_secret = ?, totp_last_step = -1, totp_failed_count = 0, totp_locked_until = 0
		 WHERE id = ? AND totp_enabled = 0`, sealed, userID)
	if err != nil {
		return nil, err
	}
	if n, err := res.RowsAffected(); err != nil {
		return nil, err
	} else if n != 1 {
		return nil, ErrTOTPAlreadyEnabled
	}
	return &EnrollmentSecret{Secret: key.Secret(), URL: key.URL()}, nil
}

func (s *Service) ConfirmTOTPEnrollment(ctx context.Context, userID int64, code string) ([]string, error) {
	return s.ConfirmTOTPEnrollmentForSession(ctx, userID, "", code)
}

// VerifySecondFactor accepts either a live TOTP code or a single-use recovery
// code, and elevates the session on success.
func (s *Service) VerifySecondFactor(ctx context.Context, sessionID string, userID int64, code string) error {
	return s.verifySecondFactor(ctx, sessionID, userID, code)
}

func (s *Service) elevate(ctx context.Context, sessionID string, userID int64) error {
	if _, err := s.st.DB.ExecContext(ctx,
		`UPDATE sessions SET twofa_passed = 1 WHERE id = ?`, sessionID); err != nil {
		return err
	}
	_, err := s.st.DB.ExecContext(ctx, `UPDATE users SET last_login_at = ? WHERE id = ?`, time.Now().Unix(), userID)
	return err
}

// DisableTOTP removes the caller's own authenticator.
//
// Separate from ResetTOTP, which is the administrator's lever for a locked-out
// account and revokes every session with it. This one is the account holder
// turning off something they turned on, so the session they are doing it from
// survives — being signed out for tidying your own settings is a punishment
// for the wrong action. It refuses outright when the install requires 2FA:
// the check belongs here rather than only in the handler, because this is the
// function that would otherwise leave an account unable to sign in at all.
func (s *Service) DisableTOTP(ctx context.Context, userID int64) error {
	if s.require2FA {
		return ErrTOTPRequired
	}
	// A grant made with a code must not outlive the authenticator it was
	// made with (hub_signin.go).
	return s.changeEndingHubGrant(ctx, userID, HubEndAuthenticatorChanged, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx,
			`UPDATE users SET totp_enabled = 0, totp_secret = '', totp_last_step = -1, totp_failed_count = 0, totp_locked_until = 0 WHERE id = ?`, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM recovery_codes WHERE user_id = ?`, userID)
		return err
	})
}

// ResetTOTP clears an enrollment so a locked-out user can re-enroll. Admin only.
func (s *Service) ResetTOTP(ctx context.Context, userID int64) error {
	return s.changeEndingHubGrant(ctx, userID, HubEndAuthenticatorChanged, func(tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx,
			`UPDATE users SET totp_enabled = 0, totp_secret = '', totp_last_step = -1, totp_failed_count = 0, totp_locked_until = 0 WHERE id = ?`, userID); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM recovery_codes WHERE user_id = ?`, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx, `DELETE FROM sessions WHERE user_id = ?`, userID)
		return err
	})
}

func (s *Service) regenerateRecoveryCodes(ctx context.Context, userID int64) ([]string, error) {
	tx, err := s.st.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	codes, err := regenerateRecoveryCodesTx(ctx, tx, userID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return codes, nil
}

func (s *Service) RegenerateRecoveryCodes(ctx context.Context, userID int64) ([]string, error) {
	return s.regenerateRecoveryCodes(ctx, userID)
}
