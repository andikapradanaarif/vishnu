package config

import "testing"

func TestRemoteHost(t *testing.T) {
	cases := []struct {
		host   string
		remote bool
	}{
		{"127.0.0.1", false},
		{"::1", false},
		{"localhost", false},
		{"vishnu-db", false},   // compose service name — private network
		{"db", false},          // single-label hosts-file entry
		{"10.0.0.5", true},     // private IP — still remote
		{"db.example.com", true},
		{"mydb.abcdef.us-east-1.rds.amazonaws.com", true},
	}
	for _, tc := range cases {
		if got := remoteHost(tc.host); got != tc.remote {
			t.Errorf("remoteHost(%q) = %v, want %v", tc.host, got, tc.remote)
		}
	}
}
