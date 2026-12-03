package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSetPermissionSkipMapsLegacyBoolToPermissionMode(t *testing.T) {
	t.Parallel()

	tests := []struct {
		skip bool
		mode string
	}{
		{skip: true, mode: "sysadmin"},
		{skip: false, mode: "normal"},
	}
	for _, tc := range tests {
		t.Run(tc.mode, func(t *testing.T) {
			t.Parallel()

			var gotPath, gotMode string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				gotPath = r.URL.Path
				var body struct {
					Mode string `json:"mode"`
				}
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					t.Errorf("decode mode body: %v", err)
				}
				gotMode = body.Mode
				w.WriteHeader(http.StatusOK)
			}))
			defer server.Close()

			if err := NewCrushClient().SetPermissionSkip(context.Background(), server.URL, "workspace-1", tc.skip); err != nil {
				t.Fatalf("set permission skip: %v", err)
			}
			if gotPath != "/v1/workspaces/workspace-1/permissions/mode" {
				t.Fatalf("got path %q", gotPath)
			}
			if gotMode != tc.mode {
				t.Fatalf("got mode %q, want %q", gotMode, tc.mode)
			}
		})
	}
}

// Since the v0.104-fork-275 crush update a workspace created without an
// explicit permission mode inherits the repo's options.default_mode — a
// project could silently escalate its own permissions. vishnu pins normal
// at creation and replays the project's persisted default after.
func TestEnsureWorkspaceCreatesPinnedToNormalMode(t *testing.T) {
	t.Parallel()

	var gotMode string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/v1/workspaces":
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodPost && r.URL.Path == "/v1/workspaces":
			var body struct {
				PermissionMode string `json:"permission_mode"`
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode create body: %v", err)
			}
			gotMode = body.PermissionMode
			_, _ = w.Write([]byte(`{"id":"workspace-1","path":"/tmp/project"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	id, err := NewCrushClient().EnsureWorkspace(context.Background(), server.URL, "/tmp/project", true)
	if err != nil {
		t.Fatalf("ensure workspace: %v", err)
	}
	if id != "workspace-1" {
		t.Fatalf("got workspace id %q", id)
	}
	if gotMode != "normal" {
		t.Fatalf("got permission_mode %q, want normal pinned at creation", gotMode)
	}
}

func workspacesServer(t *testing.T, listBody string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Method == http.MethodGet && r.URL.Path == "/v1/workspaces" {
			_, _ = w.Write([]byte(listBody))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(server.Close)
	return server
}

func TestEnsureWorkspaceAdoptsTheOnlyWorkspaceOfAnExternalServer(t *testing.T) {
	t.Parallel()

	server := workspacesServer(t, `[{"id":"workspace-1","path":"/srv/code"}]`)
	id, err := NewCrushClient().EnsureWorkspace(context.Background(), server.URL, "", false)
	if err != nil {
		t.Fatalf("ensure workspace: %v", err)
	}
	if id != "workspace-1" {
		t.Fatalf("got workspace id %q", id)
	}
}

// Adopting workspaces[0] here would silently route the project into
// whichever workspace the server happened to list first.
func TestEnsureWorkspaceRefusesAnAmbiguousExternalServer(t *testing.T) {
	t.Parallel()

	server := workspacesServer(t, `[
		{"id":"workspace-1","path":"/srv/one"},
		{"id":"workspace-2","path":"/srv/two"}
	]`)
	_, err := NewCrushClient().EnsureWorkspace(context.Background(), server.URL, "", false)
	if err == nil {
		t.Fatal("expected an ambiguity error for a multi-workspace server")
	}
	if !strings.Contains(err.Error(), "2 workspaces") {
		t.Fatalf("got %v, want the error to name the workspace count", err)
	}
}

func TestEnsureWorkspaceMatchesAPinnedPathOnAMultiWorkspaceServer(t *testing.T) {
	t.Parallel()

	server := workspacesServer(t, `[
		{"id":"workspace-1","path":"/srv/one"},
		{"id":"workspace-2","path":"/srv/two"}
	]`)
	id, err := NewCrushClient().EnsureWorkspace(context.Background(), server.URL, "/srv/two", false)
	if err != nil {
		t.Fatalf("ensure workspace: %v", err)
	}
	if id != "workspace-2" {
		t.Fatalf("got workspace id %q, want the pinned match", id)
	}
}

func TestEnsureWorkspaceErrorsWhenThePinnedPathIsMissing(t *testing.T) {
	t.Parallel()

	server := workspacesServer(t, `[{"id":"workspace-1","path":"/srv/one"}]`)
	_, err := NewCrushClient().EnsureWorkspace(context.Background(), server.URL, "/srv/elsewhere", false)
	if err == nil {
		t.Fatal("expected an error when no workspace matches the pinned path")
	}
	if !strings.Contains(err.Error(), "/srv/elsewhere") {
		t.Fatalf("got %v, want the error to name the pinned path", err)
	}
}
