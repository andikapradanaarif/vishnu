package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

var (
	ErrUpstreamUnreachable = errors.New("crush server unreachable")
	ErrUpstreamBadResponse = errors.New("unexpected response from crush server")
)

// CrushClient makes the server-side calls the registry needs — listing
// workspaces to find the one matching a project path, creating it when it
// is missing, and health probes. It is deliberately separate from the
// proxy's streaming Upstream: these calls are short JSON requests and get
// a timeout, where the proxy must never time out an SSE stream.
type CrushClient struct {
	client *http.Client
	// initClient backs calls that may pay a cold child's lazy backend
	// init (~40s on a large .crush db): the port binds and /v1/health
	// answers instantly, but the first workspace-scoped request blocks
	// until init completes — and cancelling it aborts init, so the next
	// call starts it over. It must outlive init; the shared client's
	// 10s ceiling is what turned every ensure into a 502 loop.
	initClient *http.Client
	clientID   string
}

type Workspace struct {
	ID   string `json:"id"`
	Path string `json:"path"`
}

type AgentInfo struct {
	IsReady bool `json:"is_ready"`
}

func NewCrushClient() *CrushClient {
	return &CrushClient{
		client:     &http.Client{Timeout: 10 * time.Second},
		initClient: &http.Client{Timeout: 2 * time.Minute},
		clientID:   uuid.NewString(),
	}
}

// EnsureWorkspace returns the id of the workspace rooted at path. Managed
// projects own their crush server, so a missing workspace is created; external
// servers are route-only, so vishnu reuses an existing workspace instead of
// creating one behind the user's back.
//
// An external project without a pinned path only resolves when the server
// exposes exactly one workspace. Adopting workspaces[0] from a multi-workspace
// server would silently route the project into whichever workspace the server
// happened to list first — the user must pin a workspace path on the project
// instead.
func (c *CrushClient) EnsureWorkspace(ctx context.Context, upstream, path string, create bool) (string, error) {
	workspaces, err := c.listWorkspaces(ctx, upstream)
	if err != nil {
		return "", err
	}
	for _, workspace := range workspaces {
		if path != "" && workspace.Path == path {
			return workspace.ID, nil
		}
	}
	if path != "" {
		if create {
			return c.createWorkspace(ctx, upstream, path)
		}
		return "", fmt.Errorf("%w: %s has no workspace rooted at %s", ErrUpstreamBadResponse, upstream, path)
	}
	if len(workspaces) == 0 {
		return "", fmt.Errorf("%w: %s has no workspaces", ErrUpstreamBadResponse, upstream)
	}
	if len(workspaces) > 1 {
		return "", fmt.Errorf(
			"%w: %s exposes %d workspaces and the project does not pin one — re-add the external project with the workspace path",
			ErrUpstreamBadResponse, upstream, len(workspaces))
	}
	return workspaces[0].ID, nil
}

// EnsureAgent initializes the workspace's agent coordinator when crush
// hasn't yet — the TUI does this on workspace open; without it the agent
// endpoint answers "agent coordinator not initialized".
func (c *CrushClient) EnsureAgent(ctx context.Context, upstream, workspaceID string) error {
	var info AgentInfo
	if err := c.call(ctx, c.initClient, upstream, http.MethodGet, "/v1/workspaces/"+workspaceID+"/agent", nil, &info); err != nil {
		return err
	}
	if info.IsReady {
		return nil
	}
	path := fmt.Sprintf("/v1/workspaces/%s/agent/init?client_id=%s", workspaceID, c.clientID)
	return c.call(ctx, c.initClient, upstream, http.MethodPost, path, nil, nil)
}

// SetMainAgent applies the project's persisted agent choice to a live
// workspace. Crush holds its main agent in coordinator memory only and
// starts every child on the coder default, so a recycled workspace needs
// the stored choice replayed.
func (c *CrushClient) SetMainAgent(ctx context.Context, upstream, workspaceID, agent string) error {
	path := "/v1/workspaces/" + workspaceID + "/agent/main"
	return c.call(ctx, c.client, upstream, http.MethodPost, path, map[string]string{"agent_id": agent}, nil)
}

// SetPermissionSkip applies the project's persisted auto-approve
// default to a live workspace — v0.99.1 replaced the workspace-level
// skip bool with a permission mode. The boolean historically means
// approve everything, so true maps to sysadmin rather than yolo: since
// crush v0.101 yolo still refuses dangerous commands. Crush keeps the
// mode in memory only, so a recycled workspace needs it replayed.
func (c *CrushClient) SetPermissionSkip(ctx context.Context, upstream, workspaceID string, skip bool) error {
	mode := "normal"
	if skip {
		mode = "sysadmin"
	}
	path := "/v1/workspaces/" + workspaceID + "/permissions/mode"
	return c.call(ctx, c.client, upstream, http.MethodPost, path, map[string]string{"mode": mode}, nil)
}

func (c *CrushClient) listWorkspaces(ctx context.Context, upstream string) ([]Workspace, error) {
	var workspaces []Workspace
	if err := c.call(ctx, c.initClient, upstream, http.MethodGet, "/v1/workspaces", nil, &workspaces); err != nil {
		return nil, err
	}
	return workspaces, nil
}

func (c *CrushClient) createWorkspace(ctx context.Context, upstream, path string) (string, error) {
	// Pin the mode explicitly: since the v0.104-fork-275 crush update a
	// workspace created without one inherits the project's configured
	// options.default_mode — a repo could silently escalate its own
	// permissions. "normal" is the fail-safe baseline; the ensure path
	// replays the project's persisted default right after.
	body := map[string]string{"path": path, "client_id": c.clientID, "permission_mode": "normal"}

	var workspace Workspace
	if err := c.call(ctx, c.initClient, upstream, http.MethodPost, "/v1/workspaces", body, &workspace); err != nil {
		return "", err
	}
	if workspace.ID == "" {
		return "", fmt.Errorf("%w: workspace created without an id", ErrUpstreamBadResponse)
	}
	return workspace.ID, nil
}

func (c *CrushClient) call(ctx context.Context, client *http.Client, upstream, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("encode request body: %w", err)
		}
		reader = bytes.NewReader(encoded)
	}

	req, err := http.NewRequestWithContext(ctx, method, upstream+path, reader)
	if err != nil {
		return fmt.Errorf("build upstream request: %w", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Accept", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %s", ErrUpstreamUnreachable, upstream)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Crush's error body carries the actionable detail (e.g. "model
		// provider not configured") — keep a bounded snippet in the error.
		detail, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
		if msg := strings.TrimSpace(string(detail)); msg != "" {
			return fmt.Errorf("%w: %s %s returned %d: %s", ErrUpstreamBadResponse, method, path, resp.StatusCode, msg)
		}
		return fmt.Errorf("%w: %s %s returned %d", ErrUpstreamBadResponse, method, path, resp.StatusCode)
	}
	if out == nil {
		return nil
	}

	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out); err != nil {
		return fmt.Errorf("%w: decode %s %s: %v", ErrUpstreamBadResponse, method, path, err)
	}
	return nil
}
