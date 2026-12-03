package usecase

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/andikapradanaarif/vishnu/internal/domain"
	"github.com/andikapradanaarif/vishnu/internal/errs"
	"github.com/andikapradanaarif/vishnu/internal/service/email"
)

type fakeUsers struct {
	byEmail map[string]*domain.User
}

func newFakeUsers() *fakeUsers {
	return &fakeUsers{byEmail: map[string]*domain.User{}}
}

func (f *fakeUsers) add(email string) *domain.User {
	user := &domain.User{ID: uuid.NewString(), Email: email, Role: domain.UserRoleMember}
	f.byEmail[email] = user
	return user
}

func (f *fakeUsers) GetByID(_ context.Context, id string) (*domain.User, error) {
	for _, user := range f.byEmail {
		if user.ID == id {
			return user, nil
		}
	}
	return nil, errs.ErrUserNotFound
}

func (f *fakeUsers) GetByEmail(_ context.Context, email string) (*domain.User, error) {
	user, ok := f.byEmail[strings.ToLower(strings.TrimSpace(email))]
	if !ok {
		return nil, errs.ErrUserNotFound
	}
	return user, nil
}

func (f *fakeUsers) Create(_ context.Context, user *domain.User) error {
	email := strings.ToLower(strings.TrimSpace(user.Email))
	if _, ok := f.byEmail[email]; ok {
		return errs.ErrUserConflict
	}
	if user.ID == "" {
		user.ID = uuid.NewString()
	}
	if user.Role == "" {
		user.Role = domain.UserRoleMember
	}
	user.Email = email
	copy := *user
	f.byEmail[email] = &copy
	return nil
}

func (f *fakeUsers) Upsert(_ context.Context, user *domain.User) error {
	existing, ok := f.byEmail[user.Email]
	if ok {
		user.ID = existing.ID
		existing.Role = user.Role
		return nil
	}
	if user.ID == "" {
		user.ID = uuid.NewString()
	}
	copy := *user
	f.byEmail[user.Email] = &copy
	return nil
}

type fakeOTPs struct {
	codes []*domain.OTPCode
	// consumeErr stands in for the repository reporting that another request
	// already claimed the code.
	consumeErr error
	// now mirrors the database's created_at default, so the fake and the
	// usecase agree on when a code was issued.
	now func() time.Time
}

func (f *fakeOTPs) Create(_ context.Context, code *domain.OTPCode) error {
	if code.ID == "" {
		code.ID = uuid.NewString()
	}
	if code.CreatedAt.IsZero() {
		if f.now != nil {
			code.CreatedAt = f.now()
		} else {
			code.CreatedAt = time.Now()
		}
	}
	copy := *code
	f.codes = append(f.codes, &copy)
	return nil
}

func (f *fakeOTPs) LatestPending(_ context.Context, email string) (*domain.OTPCode, error) {
	var latest *domain.OTPCode
	for _, code := range f.codes {
		if code.Email != email || code.ConsumedAt != nil {
			continue
		}
		if latest == nil || code.CreatedAt.After(latest.CreatedAt) {
			latest = code
		}
	}
	if latest == nil {
		return nil, errs.ErrOTPNotFound
	}
	return latest, nil
}

func (f *fakeOTPs) CountSince(_ context.Context, email string, since time.Time) (int, error) {
	count := 0
	for _, code := range f.codes {
		if code.Email == email && !code.CreatedAt.Before(since) {
			count++
		}
	}
	return count, nil
}

func (f *fakeOTPs) IncrementAttempts(_ context.Context, id string) error {
	for _, code := range f.codes {
		if code.ID == id {
			code.Attempts++
		}
	}
	return nil
}

// Consume mirrors the repository: only a still-pending code can be claimed, so
// a racer that lost the update sees ErrOTPConsumed.
func (f *fakeOTPs) Consume(_ context.Context, id string, at time.Time) error {
	if f.consumeErr != nil {
		return f.consumeErr
	}
	for _, code := range f.codes {
		if code.ID != id {
			continue
		}
		if code.ConsumedAt != nil {
			return errs.ErrOTPConsumed
		}
		consumed := at
		code.ConsumedAt = &consumed
	}
	return nil
}

func (f *fakeOTPs) ConsumePending(_ context.Context, email string, at time.Time) error {
	for _, code := range f.codes {
		if code.Email == email && code.ConsumedAt == nil {
			consumed := at
			code.ConsumedAt = &consumed
		}
	}
	return nil
}

func (f *fakeOTPs) DeleteExpired(_ context.Context, now time.Time) error {
	kept := f.codes[:0]
	for _, code := range f.codes {
		if !code.ExpiresAt.Before(now) {
			kept = append(kept, code)
		}
	}
	f.codes = kept
	return nil
}

type fakeSessions struct {
	byHash  map[string]*domain.AuthSession
	touched []string
}

func newFakeSessions() *fakeSessions {
	return &fakeSessions{byHash: map[string]*domain.AuthSession{}}
}

func (f *fakeSessions) Create(_ context.Context, session *domain.AuthSession) error {
	if session.ID == "" {
		session.ID = uuid.NewString()
	}
	copy := *session
	f.byHash[session.TokenHash] = &copy
	return nil
}

func (f *fakeSessions) GetByTokenHash(_ context.Context, tokenHash string) (*domain.AuthSession, error) {
	session, ok := f.byHash[tokenHash]
	if !ok {
		return nil, errs.ErrSessionNotFound
	}
	return session, nil
}

func (f *fakeSessions) Touch(_ context.Context, id string, seenAt, expiresAt time.Time) error {
	for _, session := range f.byHash {
		if session.ID == id {
			seen := seenAt
			session.LastSeenAt = &seen
			session.ExpiresAt = expiresAt
			f.touched = append(f.touched, id)
		}
	}
	return nil
}

func (f *fakeSessions) DeleteByTokenHash(_ context.Context, tokenHash string) error {
	delete(f.byHash, tokenHash)
	return nil
}

func (f *fakeSessions) DeleteExpired(_ context.Context, now time.Time) error {
	for hash, session := range f.byHash {
		if session.ExpiresAt.Before(now) {
			delete(f.byHash, hash)
		}
	}
	return nil
}

type mailerFunc func(context.Context, *email.EmailPayload) error

func (f mailerFunc) SendEmail(ctx context.Context, payload *email.EmailPayload) error {
	return f(ctx, payload)
}

type fakeMailer struct {
	sent chan *email.EmailPayload
}

func newFakeMailer() *fakeMailer {
	return &fakeMailer{sent: make(chan *email.EmailPayload, 16)}
}

func (f *fakeMailer) SendEmail(_ context.Context, payload *email.EmailPayload) error {
	f.sent <- payload
	return nil
}

func (f *fakeMailer) next(t *testing.T) *email.EmailPayload {
	t.Helper()
	select {
	case payload := <-f.sent:
		return payload
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for asynchronous mail delivery")
		return nil
	}
}

type authFixture struct {
	usecase *AuthUsecase
	users   *fakeUsers
	otps    *fakeOTPs
	mails   *fakeMailer
	session *fakeSessions
	now     time.Time
}

func newAuthFixture(t *testing.T) *authFixture {
	t.Helper()

	fixture := &authFixture{
		users:   newFakeUsers(),
		mails:   newFakeMailer(),
		session: newFakeSessions(),
		now:     time.Date(2026, 10, 18, 12, 0, 0, 0, time.UTC),
	}
	fixture.otps = &fakeOTPs{now: func() time.Time { return fixture.now }}

	fixture.usecase = NewAuthUsecase(fixture.users, fixture.otps, fixture.session, fixture.mails, time.Hour)
	fixture.usecase.now = func() time.Time { return fixture.now }
	fixture.usecase.code = func() (string, error) { return "123456", nil }

	return fixture
}

func TestRequestOTPSendsACodeToRegisteredUsers(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "Owner@Example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}

	mail := fixture.mails.next(t)
	if mail.To != "owner@example.com" {
		t.Fatalf("got recipient %q, want the normalized address", mail.To)
	}
	if len(fixture.otps.codes) != 1 {
		t.Fatalf("expected one stored code, got %d", len(fixture.otps.codes))
	}

	stored := fixture.otps.codes[0]
	if stored.CodeHash == "123456" {
		t.Fatal("the code was stored in plaintext")
	}
	if stored.CodeHash != hashToken("123456") {
		t.Fatalf("stored hash %q does not match the issued code", stored.CodeHash)
	}
	if !stored.ExpiresAt.Equal(fixture.now.Add(otpTTL)) {
		t.Fatalf("got expiry %s, want %s", stored.ExpiresAt, fixture.now.Add(otpTTL))
	}
}

func TestRequestOTPStaysSilentForUnknownAddresses(t *testing.T) {
	fixture := newAuthFixture(t)

	if err := fixture.usecase.RequestOTP(context.Background(), "stranger@example.com"); err != nil {
		t.Fatalf("an unknown address must not produce an error: %v", err)
	}
	select {
	case mail := <-fixture.mails.sent:
		t.Fatalf("an unknown address must not receive mail, got %+v", mail)
	default:
	}
	if len(fixture.otps.codes) != 0 {
		t.Fatal("an unknown address must not leave a code behind")
	}
}

func TestRequestOTPReturnsWithoutWaitingForMailDelivery(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	fixture.usecase.mailer = mailerFunc(func(ctx context.Context, _ *email.EmailPayload) error {
		once.Do(func() { close(started) })
		select {
		case <-release:
		case <-ctx.Done():
		}
		return nil
	})

	start := time.Now()
	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}
	if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
		t.Fatalf("request waited for mail delivery for %s", elapsed)
	}
	close(release)
	<-started
}

func TestRequestOTPRespectsTheResendWindow(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("first request: %v", err)
	}

	fixture.now = fixture.now.Add(30 * time.Second)
	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("second request inside the window: %v", err)
	}
	if len(fixture.otps.codes) != 1 {
		t.Fatalf("expected the second request to be skipped, got %d codes", len(fixture.otps.codes))
	}

	fixture.now = fixture.now.Add(2 * time.Minute)
	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("third request after the window: %v", err)
	}
	if len(fixture.otps.codes) != 2 {
		t.Fatalf("expected a new code after the window, got %d", len(fixture.otps.codes))
	}
}

func TestRequestOTPRejectsMalformedAddresses(t *testing.T) {
	fixture := newAuthFixture(t)

	for _, address := range []string{"", "   ", "not-an-address", "@example.com"} {
		if err := fixture.usecase.RequestOTP(context.Background(), address); !errors.Is(err, errs.ErrInvalidEmail) {
			t.Fatalf("expected %q to be rejected, got %v", address, err)
		}
	}
}

func TestRequestOTPRejectsNonBareAddresses(t *testing.T) {
	fixture := newAuthFixture(t)

	// net/mail parses all of these successfully, but none of them is a
	// deliverable bare mailbox — accepting them would store an undeliverable
	// spelling as the user's identity.
	for _, address := range []string{
		"Name <owner@example.com>",
		"owner@example.com (comment)",
		"<owner@example.com>",
	} {
		if err := fixture.usecase.RequestOTP(context.Background(), address); !errors.Is(err, errs.ErrInvalidEmail) {
			t.Fatalf("expected %q to be rejected, got %v", address, err)
		}
	}
}

func TestRequestOTPSupersedesEarlierCodes(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	codes := []string{"11111111", "22222222"}
	issued := 0
	fixture.usecase.code = func() (string, error) {
		code := codes[issued%len(codes)]
		issued++
		return code, nil
	}

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("first request: %v", err)
	}
	fixture.now = fixture.now.Add(2 * time.Minute)
	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("second request: %v", err)
	}
	if len(fixture.otps.codes) != 2 {
		t.Fatalf("expected two code rows, got %d", len(fixture.otps.codes))
	}
	if fixture.otps.codes[0].ConsumedAt == nil {
		t.Fatal("the superseded code was not invalidated")
	}
	if fixture.otps.codes[1].ConsumedAt != nil {
		t.Fatal("the fresh code must stay pending")
	}

	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "11111111"); !errors.Is(err, errs.ErrOTPInvalid) {
		t.Fatalf("the superseded code must not verify, got %v", err)
	}
	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "22222222"); err != nil {
		t.Fatalf("the fresh code must verify: %v", err)
	}
}

func TestVerifyIssuesASessionAndConsumesTheCode(t *testing.T) {
	fixture := newAuthFixture(t)
	user := fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}

	token, verified, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456")
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if verified.ID != user.ID {
		t.Fatalf("got user %s, want %s", verified.ID, user.ID)
	}
	if token == "" {
		t.Fatal("verify did not return a session token")
	}

	session, ok := fixture.session.byHash[hashToken(token)]
	if !ok {
		t.Fatal("no session was created for the token")
	}
	if session.UserID != user.ID || !session.ExpiresAt.Equal(fixture.now.Add(time.Hour)) {
		t.Fatalf("unexpected session: %+v", session)
	}
	if fixture.otps.codes[0].ConsumedAt == nil {
		t.Fatal("the code was not consumed")
	}

	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456"); !errors.Is(err, errs.ErrOTPInvalid) {
		t.Fatalf("a consumed code must not work twice, got %v", err)
	}
}

// Two requests can both read the same pending code before either consumes it.
// The loser of that race must not mint a session of its own.
func TestVerifyRejectsACodeAnotherRequestConsumed(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}
	fixture.otps.consumeErr = errs.ErrOTPConsumed

	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456"); !errors.Is(err, errs.ErrOTPInvalid) {
		t.Fatalf("a code claimed by another request must be rejected, got %v", err)
	}
	if len(fixture.session.byHash) != 0 {
		t.Fatalf("losing the consume race must not create a session, got %d", len(fixture.session.byHash))
	}
}

func TestVerifyCountsFailedAttemptsAndLocks(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}

	for attempt := 1; attempt <= otpMaxAttempts; attempt++ {
		if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "000000"); !errors.Is(err, errs.ErrOTPInvalid) {
			t.Fatalf("attempt %d: expected ErrOTPInvalid, got %v", attempt, err)
		}
		if fixture.otps.codes[0].Attempts != attempt {
			t.Fatalf("attempt %d: counter is %d", attempt, fixture.otps.codes[0].Attempts)
		}
	}

	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "000000"); !errors.Is(err, errs.ErrOTPAttemptsExhausted) {
		t.Fatalf("expected the code to be locked, got %v", err)
	}
	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456"); !errors.Is(err, errs.ErrOTPAttemptsExhausted) {
		t.Fatalf("a locked code must reject the correct value too, got %v", err)
	}
}

func TestVerifyRejectsExpiredCodes(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}

	fixture.now = fixture.now.Add(otpTTL + time.Second)
	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456"); !errors.Is(err, errs.ErrOTPExpired) {
		t.Fatalf("expected ErrOTPExpired, got %v", err)
	}
}

func TestVerifyRejectsUnknownAddressesAndMissingCodes(t *testing.T) {
	fixture := newAuthFixture(t)

	if _, _, err := fixture.usecase.Verify(context.Background(), "stranger@example.com", "123456"); !errors.Is(err, errs.ErrOTPInvalid) {
		t.Fatalf("expected ErrOTPInvalid for an unknown address, got %v", err)
	}

	fixture.users.add("owner@example.com")
	if _, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456"); !errors.Is(err, errs.ErrOTPInvalid) {
		t.Fatalf("expected ErrOTPInvalid when no code was requested, got %v", err)
	}
}

func TestUserResolvesSlidesAndExpiresSessions(t *testing.T) {
	fixture := newAuthFixture(t)
	user := fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}
	token, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456")
	if err != nil {
		t.Fatalf("verify: %v", err)
	}

	resolved, err := fixture.usecase.User(context.Background(), token)
	if err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if resolved.ID != user.ID {
		t.Fatalf("got user %s, want %s", resolved.ID, user.ID)
	}
	if len(fixture.session.touched) != 1 {
		t.Fatalf("expected the session to be touched once, got %d", len(fixture.session.touched))
	}

	fixture.now = fixture.now.Add(30 * time.Second)
	if _, err := fixture.usecase.User(context.Background(), token); err != nil {
		t.Fatalf("resolve inside the touch gap: %v", err)
	}
	if len(fixture.session.touched) != 1 {
		t.Fatalf("the session was touched again inside the gap: %d", len(fixture.session.touched))
	}

	fixture.now = fixture.now.Add(2 * time.Hour)
	if _, err := fixture.usecase.User(context.Background(), token); !errors.Is(err, errs.ErrSessionNotFound) {
		t.Fatalf("an expired session must not resolve, got %v", err)
	}
}

func TestUserSlidesTheWindowForward(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}
	token, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456")
	if err != nil {
		t.Fatalf("verify: %v", err)
	}

	fixture.now = fixture.now.Add(50 * time.Minute)
	if _, err := fixture.usecase.User(context.Background(), token); err != nil {
		t.Fatalf("resolve: %v", err)
	}

	session := fixture.session.byHash[hashToken(token)]
	if !session.ExpiresAt.After(fixture.now.Add(time.Hour - time.Minute)) {
		t.Fatalf("the window was not slid forward: expires %s, now %s", session.ExpiresAt, fixture.now)
	}
}

func TestLogoutInvalidatesTheSession(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}
	token, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456")
	if err != nil {
		t.Fatalf("verify: %v", err)
	}

	if err := fixture.usecase.Logout(context.Background(), token); err != nil {
		t.Fatalf("logout: %v", err)
	}
	if _, err := fixture.usecase.User(context.Background(), token); !errors.Is(err, errs.ErrSessionNotFound) {
		t.Fatalf("the session survived logout: %v", err)
	}
	if err := fixture.usecase.Logout(context.Background(), token); err != nil {
		t.Fatalf("logging out twice must be harmless: %v", err)
	}
}

func TestPurgeExpiredRemovesOnlyExpiredAuthRows(t *testing.T) {
	fixture := newAuthFixture(t)
	fixture.users.add("owner@example.com")

	if err := fixture.usecase.RequestOTP(context.Background(), "owner@example.com"); err != nil {
		t.Fatalf("request otp: %v", err)
	}
	token, _, err := fixture.usecase.Verify(context.Background(), "owner@example.com", "123456")
	if err != nil {
		t.Fatalf("verify: %v", err)
	}

	if err := fixture.usecase.PurgeExpired(context.Background()); err != nil {
		t.Fatalf("purge before expiry: %v", err)
	}
	if len(fixture.otps.codes) != 1 || len(fixture.session.byHash) != 1 {
		t.Fatal("live auth rows were purged before expiry")
	}

	fixture.now = fixture.now.Add(2 * time.Hour)
	if err := fixture.usecase.PurgeExpired(context.Background()); err != nil {
		t.Fatalf("purge after expiry: %v", err)
	}
	if len(fixture.otps.codes) != 0 {
		t.Fatalf("expired OTP rows survived: %d", len(fixture.otps.codes))
	}
	if _, ok := fixture.session.byHash[hashToken(token)]; ok {
		t.Fatal("expired session row survived")
	}
}

func TestBootstrapUpsertsAnAdminUser(t *testing.T) {
	fixture := newAuthFixture(t)

	user, err := fixture.usecase.Bootstrap(context.Background(), " Owner@Example.com ", "Owner")
	if err != nil {
		t.Fatalf("bootstrap: %v", err)
	}
	if user.Role != domain.UserRoleAdmin || user.Email != "owner@example.com" {
		t.Fatalf("unexpected bootstrap user: %+v", user)
	}

	again, err := fixture.usecase.Bootstrap(context.Background(), "owner@example.com", "Owner")
	if err != nil {
		t.Fatalf("bootstrap twice: %v", err)
	}
	if again.ID != user.ID {
		t.Fatalf("bootstrap created a second user: %s vs %s", again.ID, user.ID)
	}
	if len(fixture.users.byEmail) != 1 {
		t.Fatalf("expected one user, got %d", len(fixture.users.byEmail))
	}
}

func TestCreateUserRequiresAnAdmin(t *testing.T) {
	fixture := newAuthFixture(t)
	member := fixture.users.add("member@example.com")

	if _, err := fixture.usecase.CreateUser(context.Background(), member, "new@example.com", "New", ""); !errors.Is(err, errs.ErrForbidden) {
		t.Fatalf("expected ErrForbidden, got %v", err)
	}
	if _, err := fixture.usecase.CreateUser(context.Background(), nil, "new@example.com", "New", ""); !errors.Is(err, errs.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for a missing actor, got %v", err)
	}
	if len(fixture.users.byEmail) != 1 {
		t.Fatalf("a forbidden call must not add a user, got %d", len(fixture.users.byEmail))
	}
}

func TestCreateUserAddsAnAllowlistedAddress(t *testing.T) {
	fixture := newAuthFixture(t)
	admin := &domain.User{ID: uuid.NewString(), Email: "admin@example.com", Role: domain.UserRoleAdmin}

	user, err := fixture.usecase.CreateUser(context.Background(), admin, " New@Example.com ", " New User ", "")
	if err != nil {
		t.Fatalf("create user: %v", err)
	}
	if user.Email != "new@example.com" || user.Role != domain.UserRoleMember {
		t.Fatalf("unexpected user: %+v", user)
	}
	if user.Name == nil || *user.Name != "New User" {
		t.Fatalf("name not stored: %+v", user)
	}

	if _, err := fixture.usecase.CreateUser(context.Background(), admin, "new@example.com", "", ""); !errors.Is(err, errs.ErrUserConflict) {
		t.Fatalf("expected ErrUserConflict, got %v", err)
	}
}

func TestCreateUserValidatesEmailAndRole(t *testing.T) {
	fixture := newAuthFixture(t)
	admin := &domain.User{ID: uuid.NewString(), Email: "admin@example.com", Role: domain.UserRoleAdmin}

	if _, err := fixture.usecase.CreateUser(context.Background(), admin, "not-an-email", "", ""); !errors.Is(err, errs.ErrInvalidEmail) {
		t.Fatalf("expected ErrInvalidEmail, got %v", err)
	}
	if _, err := fixture.usecase.CreateUser(context.Background(), admin, "new@example.com", "", "superuser"); !errors.Is(err, errs.ErrInvalidRole) {
		t.Fatalf("expected ErrInvalidRole, got %v", err)
	}

	created, err := fixture.usecase.CreateUser(context.Background(), admin, "second@example.com", "", "admin")
	if err != nil || created.Role != domain.UserRoleAdmin {
		t.Fatalf("explicit admin role not honoured: %+v (%v)", created, err)
	}
}

func TestGenerateCodeProducesEightDigits(t *testing.T) {
	for range 100 {
		code, err := generateCode()
		if err != nil {
			t.Fatalf("generate code: %v", err)
		}
		if len(code) != 8 {
			t.Fatalf("got %q, want eight digits", code)
		}
		for _, digit := range code {
			if digit < '0' || digit > '9' {
				t.Fatalf("got non-digit character in %q", code)
			}
		}
	}
}

func TestHashTokenIsDeterministicAndNotReversible(t *testing.T) {
	sum := sha256.Sum256([]byte("token"))
	if hashToken("token") != hex.EncodeToString(sum[:]) {
		t.Fatal("hashToken is not a sha256 of the input")
	}
	if hashToken("token") == "token" {
		t.Fatal("the token was stored in plaintext")
	}
}
