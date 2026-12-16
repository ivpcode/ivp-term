//go:build linux

package main

import (
	"os"
	"strings"
)

// allowWebKitToStart handles systems (Ubuntu 23.10+) where AppArmor forbids the
// unprivileged user namespaces WebKitGTK's sandbox needs. The .deb installs a
// profile that allows them; a binary started without it (copied by hand, or the
// profile not loaded) would crash before opening a window ("bwrap: setting up uid
// map: Permission denied"). Then, and only then, WebKit runs without its sandbox:
// the window only ever shows ivpterm's own bundled page, never remote content.
func allowWebKitToStart() {
	if os.Getenv("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS") != "" {
		return
	}
	if !userNamespacesRestricted(readTrim("/proc/sys/kernel/apparmor_restrict_unprivileged_userns"), apparmorLabel()) {
		return
	}
	os.Setenv("WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS", "1")
}

// userNamespacesRestricted: the restriction is on and this process runs without an
// AppArmor profile (label "unconfined"; ours reads "ivpterm (unconfined)").
func userNamespacesRestricted(restrict, label string) bool {
	return restrict == "1" && (label == "" || label == "unconfined")
}

func apparmorLabel() string {
	if l := readTrim("/proc/self/attr/apparmor/current"); l != "" {
		return l
	}
	return readTrim("/proc/self/attr/current")
}

func readTrim(path string) string {
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(strings.TrimRight(string(b), "\x00"))
}
