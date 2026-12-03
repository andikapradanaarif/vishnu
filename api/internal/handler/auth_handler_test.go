package handler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gofiber/fiber/v3"

	"github.com/andikapradanaarif/vishnu/internal/domain"
	"github.com/andikapradanaarif/vishnu/internal/errs"
	"github.com/andikapradanaarif/vishnu/internal/middleware"
)

type fakeAuth struct {
	requestErr   error
	requestCount int
	token        string
	user         *domain.User
	verifyErr    error
	verifyCount  int
	logoutErr    error
	meUser       *domain.User
	meErr        error
}

func (f *fakeAuth) RequestOTP(context.Context, string) error {
	f.requestCount++
	return f.requestErr
}

func (f *fakeAuth) Verify(context.Context, string, string) (string, *domain.User, error) {
	f.verifyCount++
	return f.token, f.user, f.verifyErr
}

func (f *fakeAuth) Logout(context.Context, string) error {
	return f.logoutErr
}

func (f *fakeAuth) UserWithRenewal(context.Context, string) (*domain.User, time.Time, bool, error) {
	return f.meUser, time.Time{}, false, f.meErr
}

func (f *fakeAuth) TTL() time.Duration {
	return time.Hour
}

func authApp(auth AuthService) *fiber.App {
	app := fiber.New()
	NewAuthHandler(auth).Register(app)
	return app
}

func post(t *testing.T, app *fiber.App, target, body string) (*http.Response, string) {
	t.Helper()

	req := httptest.NewRequest("POST", target, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")

	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("POST %s: %v", target, err)
	}
	payload := make([]byte, 1024)
	n, _ := resp.Body.Read(payload)
	_ = resp.Body.Close()

	return resp, string(payload[:n])
}

func TestRequestOTPAnswers200ForUnknownAddresses(t *testing.T) {
	app := authApp(&fakeAuth{})

	resp, body := post(t, app, "/api/auth/request-otp", `{"email":"stranger@example.com"}`)
	if resp.StatusCode != fiber.StatusOK {
		t.Fatalf("got %d %s, want 200 with no hint about membership", resp.StatusCode, body)
	}
	if strings.Contains(strings.ToLower(body), "unknown") || strings.Contains(strings.ToLower(body), "not found") {
		t.Fatalf("the response leaks membership: %s", body)
	}
}

func TestRequestOTPRejectsMalformedBodies(t *testing.T) {
	app := authApp(&fakeAuth{})

	resp, body := post(t, app, "/api/auth/request-otp", "{")
	if resp.StatusCode != fiber.StatusBadRequest || !strings.Contains(body, "invalid_request") {
		t.Fatalf("got %d %s, want 400 invalid_request", resp.StatusCode, body)
	}
}

func TestRequestOTPRateLimitSkipsDeliverySilently(t *testing.T) {
	auth := &fakeAuth{}
	handler := NewAuthHandler(auth)
	handler.otpIPLimiter = newFixedWindowLimiter(2, time.Minute)
	handler.otpGlobalLimiter = newFixedWindowLimiter(10, time.Minute)
	app := fiber.New()
	handler.Register(app)

	for range 3 {
		resp, body := post(t, app, "/api/auth/request-otp", `{"email":"owner@example.com"}`)
		if resp.StatusCode != fiber.StatusOK || !strings.Contains(body, "a code is on its way") {
			t.Fatalf("got %d %s, want the uniform accepted response", resp.StatusCode, body)
		}
	}
	if auth.requestCount != 2 {
		t.Fatalf("auth usecase got %d requests, want only the first two through the limiter", auth.requestCount)
	}
}

func TestVerifyRateLimitCapsGuessesPerEmail(t *testing.T) {
	auth := &fakeAuth{verifyErr: errs.ErrOTPInvalid}
	handler := NewAuthHandler(auth)
	handler.verifyMailLimiter = newFixedWindowLimiter(3, time.Minute)
	handler.verifyIPLimiter = newFixedWindowLimiter(100, time.Minute)
	app := fiber.New()
	handler.Register(app)

	// Casing and whitespace games must share one budget: the limiter keys
	// on the normalized spelling, just like the account lookup does.
	bodies := []string{
		`{"email":"owner@example.com","code":"00000000"}`,
		`{"email":"Owner@Example.com","code":"00000000"}`,
		`{"email":" owner@example.com ","code":"00000000"}`,
	}
	for _, body := range bodies {
		resp, _ := post(t, app, "/api/auth/verify", body)
		if resp.StatusCode != fiber.StatusUnauthorized {
			t.Fatalf("got %d, want 401 inside the budget", resp.StatusCode)
		}
	}

	resp, body := post(t, app, "/api/auth/verify", `{"email":"owner@example.com","code":"00000000"}`)
	if resp.StatusCode != fiber.StatusTooManyRequests || !strings.Contains(body, "too_many_attempts") {
		t.Fatalf("got %d %s, want 429 too_many_attempts", resp.StatusCode, body)
	}
	if auth.verifyCount != 3 {
		t.Fatalf("the usecase saw %d attempts, want only the first three through the limiter", auth.verifyCount)
	}
}

func TestVerifyRateLimitAppliesToUnknownAddressesToo(t *testing.T) {
	// Throttling happens before the membership check, so probing whether an
	// address exists burns the same budget — the 429 cannot become an oracle.
	auth := &fakeAuth{verifyErr: errs.ErrOTPInvalid}
	handler := NewAuthHandler(auth)
	handler.verifyMailLimiter = newFixedWindowLimiter(1, time.Minute)
	handler.verifyIPLimiter = newFixedWindowLimiter(100, time.Minute)
	app := fiber.New()
	handler.Register(app)

	if resp, _ := post(t, app, "/api/auth/verify", `{"email":"stranger@example.com","code":"00000000"}`); resp.StatusCode != fiber.StatusUnauthorized {
		t.Fatalf("got %d, want 401 for the first attempt", resp.StatusCode)
	}
	resp, body := post(t, app, "/api/auth/verify", `{"email":"stranger@example.com","code":"00000000"}`)
	if resp.StatusCode != fiber.StatusTooManyRequests || !strings.Contains(body, "too_many_attempts") {
		t.Fatalf("got %d %s, want 429 too_many_attempts", resp.StatusCode, body)
	}
	if auth.verifyCount != 1 {
		t.Fatalf("the usecase saw %d attempts, want 1", auth.verifyCount)
	}
}

func TestVerifyRateLimitCapsGuessesPerIP(t *testing.T) {
	auth := &fakeAuth{verifyErr: errs.ErrOTPInvalid}
	handler := NewAuthHandler(auth)
	handler.verifyMailLimiter = newFixedWindowLimiter(100, time.Minute)
	handler.verifyIPLimiter = newFixedWindowLimiter(2, time.Minute)
	app := fiber.New()
	handler.Register(app)

	// Spreading guesses across victim addresses must not dodge the per-IP budget.
	for i, email := range []string{"a@example.com", "b@example.com", "c@example.com"} {
		resp, _ := post(t, app, "/api/auth/verify", `{"email":"`+email+`","code":"00000000"}`)
		want := fiber.StatusUnauthorized
		if i == 2 {
			want = fiber.StatusTooManyRequests
		}
		if resp.StatusCode != want {
			t.Fatalf("attempt %d: got %d, want %d", i+1, resp.StatusCode, want)
		}
	}
	if auth.verifyCount != 2 {
		t.Fatalf("the usecase saw %d attempts, want 2", auth.verifyCount)
	}
}

func TestVerifySetsAnHttpOnlyCookie(t *testing.T) {
	app := authApp(&fakeAuth{
		token: "session-token",
		user:  &domain.User{ID: "u1", Email: "owner@example.com", Role: domain.UserRoleAdmin},
	})

	resp, body := post(t, app, "/api/auth/verify", `{"email":"owner@example.com","code":"123456"}`)
	if resp.StatusCode != fiber.StatusOK {
		t.Fatalf("got %d %s, want 200", resp.StatusCode, body)
	}

	cookie := sessionCookie(t, resp)
	if cookie.Value != "session-token" {
		t.Fatalf("got cookie value %q", cookie.Value)
	}
	if !cookie.HttpOnly {
		t.Fatal("the session cookie must be HttpOnly")
	}
	if cookie.SameSite != http.SameSiteLaxMode {
		t.Fatalf("got SameSite %v, want Lax", cookie.SameSite)
	}
	if cookie.Path != "/" {
		t.Fatalf("got path %q, want /", cookie.Path)
	}
	if cookie.Secure {
		t.Fatal("a plain HTTP request must not mark the cookie Secure")
	}
	if !strings.Contains(body, "owner@example.com") {
		t.Fatalf("the response does not carry the user: %s", body)
	}
}

func TestVerifyMarksCookieSecureBehindATrustedHTTPSProxy(t *testing.T) {
	app := fiber.New(fiber.Config{
		TrustProxy:       true,
		TrustProxyConfig: fiber.TrustProxyConfig{Proxies: []string{"0.0.0.0"}},
	})
	NewAuthHandler(&fakeAuth{
		token: "session-token",
		user:  &domain.User{ID: "u1", Email: "owner@example.com", Role: domain.UserRoleAdmin},
	}).Register(app)

	req := httptest.NewRequest("POST", "/api/auth/verify", strings.NewReader(`{"email":"owner@example.com","code":"123456"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Forwarded-Proto", "https")
	req.RemoteAddr = "127.0.0.1:12345"
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("verify through proxy: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()
	if !sessionCookie(t, resp).Secure {
		t.Fatal("a trusted X-Forwarded-Proto=https request must mark the cookie Secure")
	}
}

func TestVerifyMapsCodeFailures(t *testing.T) {
	cases := []struct {
		name     string
		err      error
		wantCode int
		wantBody string
	}{
		{"invalid", errs.ErrOTPInvalid, fiber.StatusUnauthorized, "invalid_code"},
		{"missing", errs.ErrOTPNotFound, fiber.StatusUnauthorized, "invalid_code"},
		{"expired", errs.ErrOTPExpired, fiber.StatusUnauthorized, "code_expired"},
		{"locked", errs.ErrOTPAttemptsExhausted, fiber.StatusTooManyRequests, "too_many_attempts"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			app := authApp(&fakeAuth{verifyErr: tc.err})

			resp, body := post(t, app, "/api/auth/verify", `{"email":"owner@example.com","code":"000000"}`)
			if resp.StatusCode != tc.wantCode || !strings.Contains(body, tc.wantBody) {
				t.Fatalf("got %d %s, want %d %s", resp.StatusCode, body, tc.wantCode, tc.wantBody)
			}
			if len(resp.Cookies()) != 0 {
				t.Fatal("a failed verification must not set a session cookie")
			}
		})
	}
}

func TestLogoutClearsTheCookie(t *testing.T) {
	app := authApp(&fakeAuth{})

	resp, _ := post(t, app, "/api/auth/logout", "")
	if resp.StatusCode != fiber.StatusNoContent {
		t.Fatalf("got %d, want 204", resp.StatusCode)
	}

	cookie := sessionCookie(t, resp)
	if cookie.Value != "" || cookie.Expires.After(time.Now()) {
		t.Fatalf("the cookie was not cleared: %+v", cookie)
	}
}

func TestMeRequiresAndReturnsASession(t *testing.T) {
	app := authApp(&fakeAuth{meErr: errs.ErrSessionNotFound})

	req := httptest.NewRequest("GET", "/api/auth/me", nil)
	resp, err := app.Test(req)
	if err != nil {
		t.Fatalf("me: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != fiber.StatusUnauthorized {
		t.Fatalf("got %d, want 401", resp.StatusCode)
	}

	app = authApp(&fakeAuth{meUser: &domain.User{ID: "u1", Email: "owner@example.com", Role: domain.UserRoleAdmin}})
	req = httptest.NewRequest("GET", "/api/auth/me", nil)
	req.AddCookie(&http.Cookie{Name: middleware.SessionCookie, Value: "session-token"})

	resp, err = app.Test(req)
	if err != nil {
		t.Fatalf("me: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	payload := make([]byte, 512)
	n, _ := resp.Body.Read(payload)
	if resp.StatusCode != fiber.StatusOK || !strings.Contains(string(payload[:n]), "owner@example.com") {
		t.Fatalf("got %d %s, want the signed-in user", resp.StatusCode, payload[:n])
	}
}

func sessionCookie(t *testing.T, resp *http.Response) *http.Cookie {
	t.Helper()

	for _, cookie := range resp.Cookies() {
		if cookie.Name == middleware.SessionCookie {
			return cookie
		}
	}
	t.Fatalf("response carries no %s cookie", middleware.SessionCookie)
	return nil
}
