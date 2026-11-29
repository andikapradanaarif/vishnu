package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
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
