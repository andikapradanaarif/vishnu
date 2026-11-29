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

func TestProxyForwardDoesNotFollowRedirects(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://169.254.169.254/latest/meta-data", http.StatusFound)
	}))
	defer server.Close()

	resp, err := NewProxy().Forward(context.Background(), server.URL, http.MethodGet, "/v1/workspaces", nil, nil)
	if err != nil {
		t.Fatalf("forward: %v", err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()

	if resp.StatusCode != http.StatusFound {
		t.Fatalf("got status %d, want the upstream redirect passed through", resp.StatusCode)
	}
	if location := resp.Header.Get("Location"); location != "http://169.254.169.254/latest/meta-data" {
		t.Fatalf("got redirect location %q", location)
	}
}
