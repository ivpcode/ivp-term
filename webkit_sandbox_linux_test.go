//go:build linux

package main

import "testing"

func TestUserNamespacesRestricted(t *testing.T) {
	cases := []struct {
		restrict, label string
		want            bool
	}{
		{"1", "unconfined", true},
		{"1", "", true},
		{"1", "ivpterm (unconfined)", false},
		{"0", "unconfined", false},
		{"", "unconfined", false},
	}
	for _, c := range cases {
		if got := userNamespacesRestricted(c.restrict, c.label); got != c.want {
			t.Errorf("userNamespacesRestricted(%q, %q) = %v, want %v", c.restrict, c.label, got, c.want)
		}
	}
}
