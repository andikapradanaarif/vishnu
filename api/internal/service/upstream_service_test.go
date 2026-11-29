package service

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProxyForwardPreservesEscapedPathSegments(t *testing.T) {
	var gotPath, gotRawQuery string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.EscapedPath()
		gotRawQuery = r.URL.RawQuery
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	resp, err := NewProxy().Forward(
		context.Background(),
		server.URL,
		http.MethodGet,
		"/v1/foo%2Fbar?client_id=a%2Bb",
		nil,
		nil,
	)
	if err != nil {
		t.Fatalf("forward: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()

	if gotPath != "/v1/foo%2Fbar" {
		t.Fatalf("upstream received escaped path %q, want /v1/foo%%2Fbar", gotPath)
	}
	if gotRawQuery != "client_id=a%2Bb" {
		t.Fatalf("upstream received query %q", gotRawQuery)
	}
}
