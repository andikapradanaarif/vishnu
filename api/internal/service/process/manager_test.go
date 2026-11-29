package process

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/andikapradanaarif/vishnu/internal/domain"
)

func freePort(t *testing.T) int {
	t.Helper()

	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve port: %v", err)
	}
	defer func() { _ = listener.Close() }()

	return listener.Addr().(*net.TCPAddr).Port
}

func TestAllocPortSkipsBusyPorts(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("reserve port: %v", err)
	}
	defer func() { _ = listener.Close() }()
	busy := listener.Addr().(*net.TCPAddr).Port

	manager := NewManager(Options{PortStart: busy})
	got, err := manager.AllocPort(nil)
	if err != nil {
		t.Fatalf("alloc port: %v", err)
	}
	if got <= busy {
		t.Fatalf("got port %d, want one above the busy %d", got, busy)
	}
}

func TestAllocPortSkipsPortsClaimedByRegisteredProjects(t *testing.T) {
	manager := NewManager(Options{PortStart: freePort(t)})
	first, err := manager.AllocPort(nil)
	if err != nil {
		t.Fatalf("first alloc: %v", err)
	}

	// The first project's crush has not spawned, so nothing is listening on
	// its port — only the registry knows the port is spoken for.
	second, err := manager.AllocPort([]int{first})
	if err != nil {
		t.Fatalf("second alloc: %v", err)
	}
	if second == first {
		t.Fatalf("got %d twice, want the reserved port to be skipped", first)
	}
}

func TestCrushChildEnvLifecycleModes(t *testing.T) {
	base := []string{
		"PATH=/bin",
		"CRUSH_SPAWNED_SERVER=0",
		"CRUSH_SERVER_DETACH_GRACE=10",
	}

	spawned := crushChildEnv(base, false, 120)
	if got := countEnvValue(spawned, "CRUSH_SPAWNED_SERVER=1"); got != 1 {
		t.Fatalf("spawned env has %d spawned markers, want exactly one: %v", got, spawned)
	}
	if got := countEnvValue(spawned, "CRUSH_SERVER_DETACH_GRACE=120"); got != 1 {
		t.Fatalf("spawned env has %d detach-grace overrides, want exactly one: %v", got, spawned)
	}

	headless := crushChildEnv(base, true, 120)
	for _, kv := range headless {
		if strings.HasPrefix(kv, "CRUSH_SPAWNED_SERVER=") || strings.HasPrefix(kv, "CRUSH_SERVER_DETACH_GRACE=") {
			t.Fatalf("headless child must not inherit lifecycle override %q", kv)
		}
	}
}

func TestCrushChildEnvAllowlistDropsControlPlaneSecrets(t *testing.T) {
	base := []string{
		"PATH=/bin",
		"HOME=/home/vishnu",
		"SSH_AUTH_SOCK=/tmp/agent.sock",
		"LC_ALL=C.UTF-8",
		"CRUSH_OPENAI_API_KEY=provider-key",
		"GIT_SSH_COMMAND=ssh -i /key",
		"HTTPS_PROXY=http://proxy:3128",
		"DB_PASS=postgres-secret",
		"BREVO_API_KEY=mail-secret",
		"VISHNU_SESSION_TTL=720h",
		"RANDOM_PARENT_SECRET=secret",
	}

	env := crushChildEnv(base, false, 120)
	for _, kv := range env {
		key, _, _ := strings.Cut(kv, "=")
		switch key {
		case "DB_PASS", "BREVO_API_KEY", "VISHNU_SESSION_TTL", "RANDOM_PARENT_SECRET":
			t.Fatalf("control-plane secret %q leaked into the child environment", key)
		}
	}
	for _, want := range []string{
		"PATH=/bin",
		"HOME=/home/vishnu",
		"SSH_AUTH_SOCK=/tmp/agent.sock",
		"LC_ALL=C.UTF-8",
		"OPENAI_API_KEY=provider-key",
		"GIT_SSH_COMMAND=ssh -i /key",
		"HTTPS_PROXY=http://proxy:3128",
	} {
		if countEnvValue(env, want) != 1 {
			t.Fatalf("child environment missing %q: %v", want, env)
		}
	}
	if countEnvValue(env, "CRUSH_OPENAI_API_KEY=provider-key") != 0 {
		t.Fatalf("prefixed provider credential was not mapped away: %v", env)
	}
}

func TestLoadOptionsReadsHeadlessMode(t *testing.T) {
	t.Setenv("VISHNU_CRUSH_HEADLESS", "true")
	if !LoadOptions().Headless {
		t.Fatal("VISHNU_CRUSH_HEADLESS=true must enable headless children")
	}
}

func countEnvValue(env []string, want string) int {
	count := 0
	for _, kv := range env {
		if kv == want {
			count++
		}
	}
	return count
}

func TestEnsureExternalChecksHealthWithoutSpawning(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/health" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	manager := NewManager(Options{CrushBin: "definitely-not-a-crush-binary"})
	upstream := server.URL
	project := domain.Project{
		ID:       "external",
		Name:     "external",
		Mode:     domain.ProjectModeExternal,
		Upstream: &upstream,
		Status:   domain.ProjectStatusReady,
	}

	got, err := manager.Ensure(context.Background(), project)
	if err != nil {
		t.Fatalf("ensure external: %v", err)
	}
	if got != upstream {
		t.Fatalf("got %q, want %q", got, upstream)
	}
	if status := manager.LiveStatus(project.ID); status != StatusUp {
		t.Fatalf("got status %q, want %q", status, StatusUp)
	}
}

func TestEnsureExternalFailsWhenUnreachable(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	upstream := server.URL
	server.Close()

	manager := NewManager(Options{})
	project := domain.Project{
		ID:       "gone",
		Name:     "gone",
		Mode:     domain.ProjectModeExternal,
		Upstream: &upstream,
		Status:   domain.ProjectStatusReady,
	}

	if _, err := manager.Ensure(context.Background(), project); !errors.Is(err, ErrUnreachable) {
		t.Fatalf("expected ErrUnreachable, got %v", err)
	}
}

func TestEnsureExternalNegativeCachesAFailedProbe(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer server.Close()

	manager := NewManager(Options{HealthCacheTTL: time.Minute})
	upstream := server.URL
	project := domain.Project{
		ID:       "downstream",
		Name:     "downstream",
		Mode:     domain.ProjectModeExternal,
		Upstream: &upstream,
		Status:   domain.ProjectStatusReady,
	}

	if _, err := manager.Ensure(context.Background(), project); !errors.Is(err, ErrUnreachable) {
		t.Fatalf("expected ErrUnreachable, got %v", err)
	}
	if _, err := manager.Ensure(context.Background(), project); !errors.Is(err, ErrUnreachable) {
		t.Fatalf("expected cached ErrUnreachable, got %v", err)
	}
	if status := manager.LiveStatus(project.ID); status != StatusDown {
		t.Fatalf("got status %q, want down", status)
	}
	if requests != 1 {
		t.Fatalf("got %d health probes, want the failure negative-cached after one", requests)
	}
}

func TestEnsureExternalDoesNotNegativeCacheACancelledProbe(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	manager := NewManager(Options{HealthCacheTTL: time.Minute, HealthTimeout: 50 * time.Millisecond})
	upstream := server.URL
	project := domain.Project{
		ID:       "external-cancelled",
		Mode:     domain.ProjectModeExternal,
		Upstream: &upstream,
		Status:   domain.ProjectStatusReady,
	}

	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := manager.Ensure(cancelled, project); err == nil {
		t.Fatal("a cancelled probe must fail")
	}

	if _, err := manager.Ensure(context.Background(), project); err != nil {
		t.Fatalf("the cancelled probe was negative-cached; follow-up failed: %v", err)
	}
}

func TestEnsureRejectsAProjectWithoutAPort(t *testing.T) {
	manager := NewManager(Options{})
	project := domain.Project{ID: "noport", Name: "noport", Mode: domain.ProjectModeManaged}

	if _, err := manager.Ensure(context.Background(), project); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("expected ErrNotConfigured, got %v", err)
	}
}

func TestEnsureReportsAHealthTimeout(t *testing.T) {
	port := freePort(t)
	path := t.TempDir()
	manager := NewManager(Options{
		CrushBin:       writeFakeCrush(t, true),
		HealthTimeout:  300 * time.Millisecond,
		LogLines:       10,
		StopTimeout:    time.Second,
		PortStart:      port,
		HealthCacheTTL: time.Millisecond,
	})

	project := domain.Project{
		ID:     "silent",
		Name:   "silent",
		Mode:   domain.ProjectModeManaged,
		Path:   &path,
		Port:   &port,
		Status: domain.ProjectStatusReady,
	}

	if _, err := manager.Ensure(context.Background(), project); !errors.Is(err, ErrHealthTimeout) {
		t.Fatalf("expected ErrHealthTimeout, got %v", err)
	}
	if status := manager.LiveStatus(project.ID); status == StatusUp {
		t.Fatalf("a server that never answered health must not report up")
	}
	if err := manager.Stop(context.Background(), project.ID); err != nil {
		t.Fatalf("stop after timeout: %v", err)
	}
}

func TestEnsureSpawnsThenStopTerminatesTheChild(t *testing.T) {
	port := freePort(t)
	path := t.TempDir()
	marker := filepath.Join(t.TempDir(), "pid")
	t.Setenv("CRUSH_FAKE_PID", marker)

	manager := NewManager(Options{
		CrushBin:             writeFakeCrush(t, false),
		PortStart:            port,
		HealthTimeout:        10 * time.Second,
		HealthPollInterval:   20 * time.Millisecond,
		HealthRequestTimeout: 500 * time.Millisecond,
		HealthCacheTTL:       time.Second,
		StopTimeout:          5 * time.Second,
		LogLines:             50,
	})

	project := domain.Project{
		ID:     "managed",
		Name:   "managed",
		Mode:   domain.ProjectModeManaged,
		Path:   &path,
		Port:   &port,
		Status: domain.ProjectStatusReady,
	}

	upstream, err := manager.Ensure(context.Background(), project)
	if err != nil {
		t.Fatalf("ensure: %v", err)
	}
	want := fmt.Sprintf("http://127.0.0.1:%d", port)
	if upstream != want {
		t.Fatalf("got %q, want %q", upstream, want)
	}
	if status := manager.LiveStatus(project.ID); status != StatusUp {
		t.Fatalf("got status %q, want %q", status, StatusUp)
	}

	lines := strings.Join(manager.Logs(project.ID), "\n")
	if !strings.Contains(lines, fmt.Sprintf("fake crush on 127.0.0.1:%d", port)) {
		t.Fatalf("child output not captured, got %q", lines)
	}
	if !strings.Contains(lines, "spawned_server=1") {
		t.Fatalf("child must be marked as client-spawned for crush v0.104 lifecycle semantics, got %q", lines)
	}

	pid := readPID(t, marker)
	if err := manager.Stop(context.Background(), project.ID); err != nil {
		t.Fatalf("stop: %v", err)
	}
	if status := manager.LiveStatus(project.ID); status != StatusDown {
		t.Fatalf("got status %q after stop, want %q", status, StatusDown)
	}
	if err := syscall.Kill(pid, 0); !errors.Is(err, syscall.ESRCH) {
		t.Fatalf("child %d is still running after Stop: %v", pid, err)
	}
}

func TestStopKillsTheChildsWholeProcessGroup(t *testing.T) {
	port := freePort(t)
	path := t.TempDir()
	childMarker := filepath.Join(t.TempDir(), "grandchild-pid")
	t.Setenv("CRUSH_FAKE_PID", filepath.Join(t.TempDir(), "pid"))
	t.Setenv("CRUSH_FAKE_GRANDCHILD_PID", childMarker)

	manager := NewManager(Options{
		CrushBin:             writeFakeCrush(t, false),
		PortStart:            port,
		HealthTimeout:        10 * time.Second,
		HealthPollInterval:   20 * time.Millisecond,
		HealthRequestTimeout: 500 * time.Millisecond,
		HealthCacheTTL:       time.Second,
		StopTimeout:          5 * time.Second,
		LogLines:             50,
	})

	project := domain.Project{
		ID:     "group",
		Name:   "group",
		Mode:   domain.ProjectModeManaged,
		Path:   &path,
		Port:   &port,
		Status: domain.ProjectStatusReady,
	}

	if _, err := manager.Ensure(context.Background(), project); err != nil {
		t.Fatalf("ensure: %v", err)
	}
	grandchild := readPID(t, childMarker)

	if err := manager.Stop(context.Background(), project.ID); err != nil {
		t.Fatalf("stop: %v", err)
	}

	for attempt := 0; attempt < 100; attempt++ {
		if err := syscall.Kill(grandchild, 0); errors.Is(err, syscall.ESRCH) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("grandchild %d survived Stop, so the process group was not signalled", grandchild)
}

func TestEnsureRespawnsAfterTheChildDies(t *testing.T) {
	port := freePort(t)
	path := t.TempDir()
	manager := NewManager(Options{
		CrushBin:             writeFakeCrush(t, false),
		PortStart:            port,
		HealthTimeout:        10 * time.Second,
		HealthPollInterval:   20 * time.Millisecond,
		HealthRequestTimeout: 500 * time.Millisecond,
		HealthCacheTTL:       time.Millisecond,
		StopTimeout:          5 * time.Second,
	})

	project := domain.Project{
		ID:     "respawn",
		Name:   "respawn",
		Mode:   domain.ProjectModeManaged,
		Path:   &path,
		Port:   &port,
		Status: domain.ProjectStatusReady,
	}

	if _, err := manager.Ensure(context.Background(), project); err != nil {
		t.Fatalf("first ensure: %v", err)
	}
	if err := manager.Stop(context.Background(), project.ID); err != nil {
		t.Fatalf("stop: %v", err)
	}

	if _, err := manager.Ensure(context.Background(), project); err != nil {
		t.Fatalf("ensure after the child exited: %v", err)
	}
	if status := manager.LiveStatus(project.ID); status != StatusUp {
		t.Fatalf("got status %q after respawn, want %q", status, StatusUp)
	}
	if err := manager.Shutdown(context.Background()); err != nil {
		t.Fatalf("shutdown: %v", err)
	}
}

func writeFakeCrush(t *testing.T, silent bool) string {
	t.Helper()

	dir := t.TempDir()
	source := `package main

import (
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strings"
)

func main() {
	addr := ""
	for i, arg := range os.Args {
		if arg == "--host" && i+1 < len(os.Args) {
			addr = strings.TrimPrefix(os.Args[i+1], "tcp://")
		}
	}
	if marker := os.Getenv("CRUSH_FAKE_PID"); marker != "" {
		os.WriteFile(marker, []byte(fmt.Sprint(os.Getpid())), 0o600)
	}
	if marker := os.Getenv("CRUSH_FAKE_GRANDCHILD_PID"); marker != "" {
		child := exec.Command("sleep", "300")
		if err := child.Start(); err == nil {
			os.WriteFile(marker, []byte(fmt.Sprint(child.Process.Pid)), 0o600)
			go child.Wait()
		}
	}
	if ` + strconv.FormatBool(!silent) + ` {
		fmt.Println("fake crush on "+strings.TrimPrefix(addr, "tcp://"), "spawned_server="+os.Getenv("CRUSH_SPAWNED_SERVER"))
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/health", func(w http.ResponseWriter, r *http.Request) {
		if ` + strconv.FormatBool(!silent) + ` {
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	})
	if err := http.ListenAndServe(addr, mux); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
`

	if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(source), 0o600); err != nil {
		t.Fatalf("write fake crush source: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte("module fakecrush\n\ngo 1.26\n"), 0o600); err != nil {
		t.Fatalf("write fake crush go.mod: %v", err)
	}

	binary := filepath.Join(dir, "crush")
	cmd := exec.Command("go", "build", "-o", binary, ".")
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build fake crush: %v: %s", err, out)
	}
	return binary
}

func readPID(t *testing.T, path string) int {
	t.Helper()

	var raw []byte
	var err error
	for attempt := 0; attempt < 100; attempt++ {
		raw, err = os.ReadFile(path)
		if err == nil && len(raw) > 0 {
			pid, convErr := strconv.Atoi(strings.TrimSpace(string(raw)))
			if convErr == nil {
				return pid
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("child never wrote its pid to %s: %v", path, err)
	return 0
}
