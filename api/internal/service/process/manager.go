// Package process lazily spawns and tracks one `crush server` child per
// managed project. Children are bound to the manager's lifetime, not to
// the request that triggered the spawn, so a finished HTTP request never
// kills a running agent.
package process

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/andikapradanaarif/vishnu/internal/domain"
)

type Status string

const (
	StatusDown     Status = "down"
	StatusStarting Status = "starting"
	StatusUp       Status = "up"
)

var (
	ErrHealthTimeout = errors.New("crush server did not become healthy in time")
	ErrUnreachable   = errors.New("crush server unreachable")
	ErrNotConfigured = errors.New("project has neither a port nor an upstream")
)

type Options struct {
	CrushBin             string
	PortStart            int
	HealthTimeout        time.Duration
	HealthPollInterval   time.Duration
	HealthRequestTimeout time.Duration
	HealthCacheTTL       time.Duration
	StopTimeout          time.Duration
	LogLines             int
	// DetachGraceSeconds sets crush's CRUSH_SERVER_DETACH_GRACE — how
	// long a disconnected client's claim (and the run it was watching)
	// survives. The upstream 10s default kills a run after a laptop
	// sleep or a flaky network hop; a browser UI needs a wider window.
	// Set VISHNU_CRUSH_DETACH_GRACE=10 to match upstream exactly.
	DetachGraceSeconds int
	// Headless opts into crush v0.104's explicit-server lifecycle: the
	// child stays up when idle and workspaces/runs survive client detaches.
	// The default false preserves vishnu's client-spawned reaping behavior.
	Headless bool
}

func LoadOptions() Options {
	return Options{
		CrushBin:             getenv("VISHNU_CRUSH_BIN", "crush"),
		PortStart:            getenvInt("VISHNU_PORT_START", 9201),
		HealthTimeout:        15 * time.Second,
		HealthPollInterval:   100 * time.Millisecond,
		HealthRequestTimeout: 500 * time.Millisecond,
		HealthCacheTTL:       3 * time.Second,
		StopTimeout:          5 * time.Second,
		LogLines:             1000,
		DetachGraceSeconds:   getenvInt("VISHNU_CRUSH_DETACH_GRACE", 120),
		Headless:             getenvBool("VISHNU_CRUSH_HEADLESS", false),
	}
}

type Manager struct {
	opts    Options
	client  *http.Client
	mu      sync.Mutex
	entries map[string]*entry
}

type entry struct {
	mu       sync.Mutex
	cmd      *exec.Cmd
	done     chan struct{}
	logs     *RingBuffer
	upstream string
	external bool
	port     int
	healthy  bool
	checked  time.Time
	exited   bool
}

func NewManager(opts Options) *Manager {
	defaults := LoadOptions()
	if opts.CrushBin == "" {
		opts.CrushBin = defaults.CrushBin
	}
	if opts.PortStart == 0 {
		opts.PortStart = defaults.PortStart
	}
	if opts.HealthTimeout == 0 {
		opts.HealthTimeout = defaults.HealthTimeout
	}
	if opts.HealthPollInterval == 0 {
		opts.HealthPollInterval = defaults.HealthPollInterval
	}
	if opts.HealthRequestTimeout == 0 {
		opts.HealthRequestTimeout = defaults.HealthRequestTimeout
	}
	if opts.HealthCacheTTL == 0 {
		opts.HealthCacheTTL = defaults.HealthCacheTTL
	}
	if opts.StopTimeout == 0 {
		opts.StopTimeout = defaults.StopTimeout
	}
	if opts.LogLines == 0 {
		opts.LogLines = defaults.LogLines
	}
	if opts.DetachGraceSeconds == 0 {
		opts.DetachGraceSeconds = defaults.DetachGraceSeconds
	}

	return &Manager{
		opts:    opts,
		client:  &http.Client{Timeout: opts.HealthRequestTimeout},
		entries: map[string]*entry{},
	}
}

func (m *Manager) Ensure(ctx context.Context, project domain.Project) (string, error) {
	if project.Mode == domain.ProjectModeExternal {
		upstream := value(project.Upstream)
		if upstream == "" {
			return "", ErrNotConfigured
		}

		e := m.entry(project.ID)
		e.mu.Lock()
		defer e.mu.Unlock()

		e.external = true
		e.upstream = upstream

		if m.fresh(e) {
			return upstream, nil
		}
		if m.recentlyChecked(e) {
			return "", fmt.Errorf("%w: %s", ErrUnreachable, upstream)
		}
		if !m.healthy(ctx, upstream) {
			// A caller-cancelled probe proves nothing about the upstream;
			// negative-caching it would briefly mark a healthy remote down.
			if ctx.Err() == nil {
				m.markUnhealthy(e)
			}
			return "", fmt.Errorf("%w: %s", ErrUnreachable, upstream)
		}
		m.markHealthy(e)
		return upstream, nil
	}

	if project.Port == nil || *project.Port == 0 || project.Path == nil || *project.Path == "" {
		return "", ErrNotConfigured
	}

	e := m.entry(project.ID)
	e.mu.Lock()
	defer e.mu.Unlock()

	e.port = *project.Port
	e.upstream = fmt.Sprintf("http://127.0.0.1:%d", e.port)

	if m.fresh(e) {
		return e.upstream, nil
	}

	if e.cmd == nil || e.exited {
		if err := m.spawn(project, e); err != nil {
			return "", err
		}
	}

	// The spawn outlives the request that triggered it: a browser that drops
	// the workspace call mid-spawn must not abort the health wait and get the
	// child it just started killed underneath it.
	if err := m.waitHealthy(context.WithoutCancel(ctx), e); err != nil {
		m.signal(e, syscall.SIGTERM)
		return "", err
	}
	return e.upstream, nil
}

func (m *Manager) Stop(ctx context.Context, id string) error {
	e := m.lookup(id)
	if e == nil {
		return nil
	}

	e.mu.Lock()
	defer e.mu.Unlock()

	if e.cmd == nil || e.exited {
		m.forget(id)
		return nil
	}

	m.signal(e, syscall.SIGTERM)

	deadline := m.opts.StopTimeout
	if d, ok := ctx.Deadline(); ok {
		deadline = time.Until(d)
	}

	select {
	case <-e.done:
	case <-time.After(deadline):
		slog.Warn("Crush server ignored SIGTERM, killing", "project", id)
		m.signal(e, syscall.SIGKILL)
		// SIGKILL is not guaranteed to reap the process (EPERM, a zombie
		// parent, an uninterruptible state). Waiting without a bound here
		// would hold e.mu forever and wedge every later call for the project.
		select {
		case <-e.done:
		case <-time.After(m.opts.StopTimeout):
			slog.Warn("Crush server did not exit after SIGKILL", "project", id)
		}
	}

	m.forget(id)
	return nil
}

func (m *Manager) Shutdown(ctx context.Context) error {
	for _, id := range m.ids() {
		if err := m.Stop(ctx, id); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) LiveStatus(id string) Status {
	e := m.lookup(id)
	if e == nil {
		return StatusDown
	}

	e.mu.Lock()
	defer e.mu.Unlock()

	if e.external {
		if m.fresh(e) {
			return StatusUp
		}
		if m.recentlyChecked(e) {
			return StatusDown
		}
		if m.healthy(context.Background(), e.upstream) {
			m.markHealthy(e)
			return StatusUp
		}
		m.markUnhealthy(e)
		return StatusDown
	}

	if e.cmd == nil || e.exited {
		return StatusDown
	}
	if m.fresh(e) {
		return StatusUp
	}
	if m.healthy(context.Background(), e.upstream) {
		m.markHealthy(e)
		return StatusUp
	}
	return StatusStarting
}

func (m *Manager) Logs(id string) []string {
	e := m.lookup(id)
	if e == nil {
		return nil
	}
	return e.logs.Lines()
}

// AllocPort walks upward from VISHNU_PORT_START and returns the first port that
// is neither listening nor already claimed by a registered project. Probing
// the listener alone is not enough: a project whose crush has not spawned yet
// holds a port that nothing is bound to, and handing that port to a second
// project makes B's health check succeed against A's server.
func (m *Manager) AllocPort(reserved []int) (int, error) {
	skip := make(map[int]bool, len(reserved))
	for _, port := range reserved {
		skip[port] = true
	}

	for port := m.opts.PortStart; port < m.opts.PortStart+1000; port++ {
		if skip[port] {
			continue
		}
		listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", port))
		if err != nil {
			continue
		}
		_ = listener.Close()
		return port, nil
	}
	return 0, fmt.Errorf("no free port in %d..%d", m.opts.PortStart, m.opts.PortStart+1000)
}

func (m *Manager) spawn(project domain.Project, e *entry) error {
	cmd := exec.Command(
		m.opts.CrushBin, "server",
		"--host", fmt.Sprintf("tcp://127.0.0.1:%d", e.port),
	)
	cmd.Dir = *project.Path
	cmd.Stdout = e.logs
	cmd.Stderr = e.logs
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Env = crushChildEnv(os.Environ(), m.opts.Headless, m.opts.DetachGraceSeconds)

	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start crush server for %s: %w", project.Name, err)
	}

	e.cmd = cmd
	e.exited = false
	e.done = make(chan struct{})
	slog.Info("Started crush server", "project", project.Name, "pid", cmd.Process.Pid, "port", e.port)

	go func() {
		err := cmd.Wait()
		close(e.done)
		e.mu.Lock()
		e.exited = true
		e.healthy = false
		e.mu.Unlock()
		if err != nil {
			slog.Warn("Crush server exited", "project", project.Name, "error", err)
		}
	}()

	return nil
}

func (m *Manager) waitHealthy(ctx context.Context, e *entry) error {
	deadline := time.Now().Add(m.opts.HealthTimeout)
	for {
		if m.healthy(ctx, e.upstream) {
			m.markHealthy(e)
			return nil
		}
		if time.Now().After(deadline) {
			return fmt.Errorf("%w: %s", ErrHealthTimeout, e.upstream)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(m.opts.HealthPollInterval):
		}
	}
}

func (m *Manager) fresh(e *entry) bool {
	return e.healthy && m.recentlyChecked(e)
}

func (m *Manager) recentlyChecked(e *entry) bool {
	return !e.checked.IsZero() && time.Since(e.checked) < m.opts.HealthCacheTTL
}

func (m *Manager) markHealthy(e *entry) {
	e.healthy = true
	e.checked = time.Now()
}

func (m *Manager) markUnhealthy(e *entry) {
	e.healthy = false
	e.checked = time.Now()
}

func (m *Manager) healthy(ctx context.Context, upstream string) bool {
	if upstream == "" {
		return false
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, upstream+"/v1/health", nil)
	if err != nil {
		return false
	}

	resp, err := m.client.Do(req)
	if err != nil {
		return false
	}
	_ = resp.Body.Close()

	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

// signal targets the child's process group rather than the direct child: crush
// spawns LSP and tool subprocesses of its own, and those would orphan when only
// the crush server received the signal.
func (m *Manager) signal(e *entry, sig syscall.Signal) {
	if e.cmd == nil || e.cmd.Process == nil {
		return
	}
	if err := syscall.Kill(-e.cmd.Process.Pid, sig); err != nil && !errors.Is(err, syscall.ESRCH) {
		slog.Warn("Failed to signal crush server", "pid", e.cmd.Process.Pid, "signal", sig, "error", err)
	}
}

func (m *Manager) entry(id string) *entry {
	m.mu.Lock()
	defer m.mu.Unlock()

	e, ok := m.entries[id]
	if !ok {
		e = &entry{logs: NewRingBuffer(m.opts.LogLines)}
		m.entries[id] = e
	}
	return e
}

func (m *Manager) lookup(id string) *entry {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.entries[id]
}

func (m *Manager) forget(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.entries, id)
}

func (m *Manager) ids() []string {
	m.mu.Lock()
	defer m.mu.Unlock()

	ids := make([]string, 0, len(m.entries))
	for id := range m.entries {
		ids = append(ids, id)
	}
	return ids
}

func value(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func getenvInt(key string, fallback int) int {
	v, err := strconv.Atoi(os.Getenv(key))
	if err != nil || v == 0 {
		return fallback
	}
	return v
}

func getenvBool(key string, fallback bool) bool {
	if v := os.Getenv(key); v != "" {
		if parsed, err := strconv.ParseBool(v); err == nil {
			return parsed
		}
	}
	return fallback
}

var crushChildEnvExact = map[string]bool{
	"PATH":            true,
	"HOME":            true,
	"USER":            true,
	"LOGNAME":         true,
	"SHELL":           true,
	"TMPDIR":          true,
	"LANG":            true,
	"TERM":            true,
	"COLORTERM":       true,
	"XDG_CONFIG_HOME": true,
	"XDG_DATA_HOME":   true,
	"XDG_CACHE_HOME":  true,
	"XDG_RUNTIME_DIR": true,
	"SSH_AUTH_SOCK":   true,
	"SSH_ASKPASS":     true,
	"HTTP_PROXY":      true,
	"HTTPS_PROXY":     true,
	"NO_PROXY":        true,
	"http_proxy":      true,
	"https_proxy":     true,
	"no_proxy":        true,
	"SSL_CERT_FILE":   true,
	"SSL_CERT_DIR":    true,
}

// crushChildEnvKey allowlists the small environment surface a crush child
// and its subprocesses need. In particular the control plane's DB_*, BREVO_*
// and VISHNU_* secrets must never become visible to `/shell env`, repository
// build hooks, or a prompt-injected agent. CRUSH_* remains allowed because
// that is the supported way to pass engine options and explicitly designated
// provider credentials to the engine.
func crushChildEnvKey(key string) bool {
	if crushChildEnvExact[key] {
		return true
	}
	return strings.HasPrefix(key, "LC_") ||
		strings.HasPrefix(key, "CRUSH_") ||
		strings.HasPrefix(key, "GIT_")
}

// crushChildEnv isolates lifecycle overrides from the parent environment.
// Crush v0.104 treats a directly started `crush server` as explicit: it
// never goes idle and keeps workspaces (and their unwatched runs) open
// after clients detach. Unless headless mode is requested, vishnu's
// children are client-spawned infrastructure instead — the detach grace
// and idle reaping documented since v0.101 apply only when crush sees
// the spawned marker.
func crushChildEnv(base []string, headless bool, detachGraceSeconds int) []string {
	env := make([]string, 0, len(base)+2)
	for _, kv := range base {
		key, value, _ := strings.Cut(kv, "=")
		if !crushChildEnvKey(key) ||
			key == "CRUSH_SPAWNED_SERVER" ||
			key == "CRUSH_SERVER_DETACH_GRACE" {
			continue
		}
		// Provider credentials are prefixed in vishnu's environment so the
		// API itself never consumes them. Crush expects the provider's
		// conventional unprefixed name, so map CRUSH_OPENAI_API_KEY ->
		// OPENAI_API_KEY (and likewise for other providers) at the boundary.
		if strings.HasPrefix(key, "CRUSH_") && strings.HasSuffix(key, "_API_KEY") {
			kv = strings.TrimPrefix(key, "CRUSH_") + "=" + value
		}
		env = append(env, kv)
	}
	if headless {
		return env
	}
	env = append(env, "CRUSH_SPAWNED_SERVER=1")
	if detachGraceSeconds > 0 {
		env = append(env, fmt.Sprintf("CRUSH_SERVER_DETACH_GRACE=%d", detachGraceSeconds))
	}
	return env
}
