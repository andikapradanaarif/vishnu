package usecase

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/mail"
	"strings"
	"time"

	"github.com/andikapradanaarif/vishnu/internal/domain"
	"github.com/andikapradanaarif/vishnu/internal/errs"
	"github.com/andikapradanaarif/vishnu/internal/service/email"
)

const (
	otpTTL             = 10 * time.Minute
	otpMaxAttempts     = 5
	otpResendWindow    = time.Minute
	sessionTouchGap    = time.Minute
	otpDeliveryTimeout = 15 * time.Second
)

type Mailer interface {
	SendEmail(ctx context.Context, payload *email.EmailPayload) error
}

type AuthUsecase struct {
	users    domain.UserRepository
	otps     domain.OTPRepository
	sessions domain.SessionRepository
	mailer   Mailer
	ttl      time.Duration

	now  func() time.Time
	code func() (string, error)
}

func NewAuthUsecase(
	users domain.UserRepository,
	otps domain.OTPRepository,
	sessions domain.SessionRepository,
	mailer Mailer,
	ttl time.Duration,
) *AuthUsecase {
	if ttl <= 0 {
		ttl = 720 * time.Hour
	}
	return &AuthUsecase{
		users:    users,
		otps:     otps,
		sessions: sessions,
		mailer:   mailer,
		ttl:      ttl,
		now:      time.Now,
		code:     generateCode,
	}
}

func (u *AuthUsecase) Bootstrap(ctx context.Context, rawEmail, name string) (*domain.User, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return nil, err
	}

	user := &domain.User{Email: email, Role: domain.UserRoleAdmin}
	if strings.TrimSpace(name) != "" {
		user.Name = &name
	}
	if err := u.users.Upsert(ctx, user); err != nil {
		return nil, err
	}
	return u.users.GetByEmail(ctx, email)
}

// CreateUser adds an address to the allowlist. Only an admin may do it, and
// creating an address that already exists is a conflict rather than a silent
// update: the sign-in flow never creates accounts on its own.
func (u *AuthUsecase) CreateUser(ctx context.Context, actor *domain.User, rawEmail, name, rawRole string) (*domain.User, error) {
	if actor == nil || actor.Role != domain.UserRoleAdmin {
		return nil, errs.ErrForbidden
	}

	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return nil, err
	}

	role, err := parseUserRole(rawRole)
	if err != nil {
		return nil, err
	}

	user := &domain.User{Email: email, Role: role}
	if trimmed := strings.TrimSpace(name); trimmed != "" {
		user.Name = &trimmed
	}
	if err := u.users.Create(ctx, user); err != nil {
		return nil, err
	}
	return u.users.GetByEmail(ctx, email)
}

func parseUserRole(raw string) (domain.UserRole, error) {
	switch role := domain.UserRole(strings.TrimSpace(raw)); role {
	case "":
		return domain.UserRoleMember, nil
	case domain.UserRoleAdmin, domain.UserRoleMember:
		return role, nil
	default:
		return "", errs.ErrInvalidRole
	}
}

// RequestOTP reports success whether or not the address is registered, and
// stays quiet inside the resend window: the response must not reveal who is
// eligible, and a second code nobody asked for is noise.
func (u *AuthUsecase) RequestOTP(ctx context.Context, rawEmail string) error {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return err
	}

	if _, err := u.users.GetByEmail(ctx, email); err != nil {
		if errors.Is(err, errs.ErrUserNotFound) {
			return nil
		}
		return err
	}

	recent, err := u.otps.CountSince(ctx, email, u.now().Add(-otpResendWindow))
	if err != nil {
		return err
	}
	if recent > 0 {
		return nil
	}

	code, err := u.code()
	if err != nil {
		return err
	}

	// A fresh code supersedes every earlier one: without this, each reissue
	// hands an attacker a fresh batch of guesses against a code they may
	// still be working on, and the victim cannot tell which of several
	// outstanding emails is the live one. If the create below fails the
	// victim can simply request again — the resend window only counts
	// successfully created rows.
	if err := u.otps.ConsumePending(ctx, email, u.now()); err != nil {
		return err
	}

	if err := u.otps.Create(ctx, &domain.OTPCode{
		Email:     email,
		CodeHash:  hashToken(code),
		ExpiresAt: u.now().Add(otpTTL),
	}); err != nil {
		return err
	}

	// Deliver after responding rather than synchronously. Besides keeping a
	// slow mail provider out of the request path, this closes the otherwise
	// large timing difference between registered and unknown addresses. The
	// OTP row is already durable, so a crash costs at most this one delivery;
	// the resend window then allows a replacement. Never reuse the request
	// context here: fasthttp request contexts are recycled after return.
	payload := otpPayload(email, code)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), otpDeliveryTimeout)
		defer cancel()
		if err := u.mailer.SendEmail(ctx, payload); err != nil {
			slog.Error("Failed to deliver a sign-in code", "email", email, "error", err)
		}
	}()
	return nil
}

func (u *AuthUsecase) Verify(ctx context.Context, rawEmail, code string) (string, *domain.User, error) {
	email, err := normalizeEmail(rawEmail)
	if err != nil {
		return "", nil, errs.ErrOTPInvalid
	}

	user, err := u.users.GetByEmail(ctx, email)
	if err != nil {
		if errors.Is(err, errs.ErrUserNotFound) {
			return "", nil, errs.ErrOTPInvalid
		}
		return "", nil, err
	}

	pending, err := u.otps.LatestPending(ctx, email)
	if err != nil {
		if errors.Is(err, errs.ErrOTPNotFound) {
			return "", nil, errs.ErrOTPInvalid
		}
		return "", nil, err
	}

	if pending.Attempts >= otpMaxAttempts {
		return "", nil, errs.ErrOTPAttemptsExhausted
	}
	if u.now().After(pending.ExpiresAt) {
		return "", nil, errs.ErrOTPExpired
	}

	if subtle.ConstantTimeCompare([]byte(hashToken(strings.TrimSpace(code))), []byte(pending.CodeHash)) != 1 {
		if err := u.otps.IncrementAttempts(ctx, pending.ID); err != nil {
			return "", nil, err
		}
		return "", nil, errs.ErrOTPInvalid
	}

	// A code is single-use: consuming it before the session exists means a
	// replayed request cannot mint a second one. A lost race for the same
	// code reports the code as invalid rather than minting a second session.
	if err := u.otps.Consume(ctx, pending.ID, u.now()); err != nil {
		if errors.Is(err, errs.ErrOTPConsumed) {
			return "", nil, errs.ErrOTPInvalid
		}
		return "", nil, err
	}

	token, err := newToken()
	if err != nil {
		return "", nil, err
	}
	if err := u.sessions.Create(ctx, &domain.AuthSession{
		UserID:    user.ID,
		TokenHash: hashToken(token),
		ExpiresAt: u.now().Add(u.ttl),
	}); err != nil {
		return "", nil, err
	}

	return token, user, nil
}

// User resolves a session cookie and slides its expiry window forward, so an
// actively used session does not expire mid-use.
func (u *AuthUsecase) User(ctx context.Context, token string) (*domain.User, error) {
	user, _, _, err := u.UserWithRenewal(ctx, token)
	return user, err
}

// UserWithRenewal additionally reports when the server-side session was
// slid, allowing the transport to keep the browser cookie on the same
// window. The returned expiry is only meaningful when renewed is true.
func (u *AuthUsecase) UserWithRenewal(ctx context.Context, token string) (*domain.User, time.Time, bool, error) {
	if token == "" {
		return nil, time.Time{}, false, errs.ErrSessionNotFound
	}

	session, err := u.sessions.GetByTokenHash(ctx, hashToken(token))
	if err != nil {
		return nil, time.Time{}, false, err
	}

	now := u.now()
	if now.After(session.ExpiresAt) {
		return nil, time.Time{}, false, errs.ErrSessionNotFound
	}

	user, err := u.users.GetByID(ctx, session.UserID)
	if err != nil {
		return nil, time.Time{}, false, err
	}

	if session.LastSeenAt == nil || now.Sub(*session.LastSeenAt) >= sessionTouchGap {
		expiresAt := now.Add(u.ttl)
		if err := u.sessions.Touch(ctx, session.ID, now, expiresAt); err != nil {
			slog.Warn("Failed to slide the session window", "session", session.ID, "error", err)
		} else {
			return user, expiresAt, true, nil
		}
	}

	return user, time.Time{}, false, nil
}

func (u *AuthUsecase) Logout(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	if err := u.sessions.DeleteByTokenHash(ctx, hashToken(token)); err != nil && !errors.Is(err, errs.ErrSessionNotFound) {
		return err
	}
	return nil
}

// PurgeExpired removes rows that can no longer authenticate anyone. It is
// safe to run concurrently with sign-in: validity is always checked against
// expires_at at use time, so cleanup is retention, not authorization logic.
func (u *AuthUsecase) PurgeExpired(ctx context.Context) error {
	now := u.now()
	if err := u.otps.DeleteExpired(ctx, now); err != nil {
		return err
	}
	return u.sessions.DeleteExpired(ctx, now)
}

func (u *AuthUsecase) TTL() time.Duration {
	return u.ttl
}

func otpPayload(to, code string) *email.EmailPayload {
	return &email.EmailPayload{
		To:          to,
		Subject:     "Your vishnu code",
		Body:        "Your vishnu sign-in code is " + code + ". It expires in 10 minutes.",
		HTMLContent: "<p>Your vishnu sign-in code is <strong>" + code + "</strong>.</p><p>It expires in 10 minutes.</p>",
		Categories:  []string{"auth"},
	}
}

func normalizeEmail(raw string) (string, error) {
	email := strings.ToLower(strings.TrimSpace(raw))
	if email == "" {
		return "", errs.ErrInvalidEmail
	}
	// ParseAddress alone is too lenient for an allowlist key: it accepts
	// display-name and comment forms ("Name <a@b>", "a@b (x)"). Those are
	// not deliverable bare mailboxes, and their raw spelling would be stored
	// as the user's identity. Requiring a round-trip keeps only bare
	// addresses.
	addr, err := mail.ParseAddress(email)
	if err != nil || addr.Address != email {
		return "", errs.ErrInvalidEmail
	}
	return email, nil
}

func generateCode() (string, error) {
	// Eight digits, not the more common six: the resend window already
	// caps online guessing at a handful of attempts per minute, and the
	// extra two digits push a sustained brute-force run from months into
	// centuries at negligible cost to the person typing the code.
	n, err := rand.Int(rand.Reader, big.NewInt(100000000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%08d", n.Int64()), nil
}

func newToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func hashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
