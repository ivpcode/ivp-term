package session

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// DefaultShell returns the shell executable and arguments used for new sessions.
//
//   - macOS / Linux: $SHELL (falls back to /bin/zsh on macOS, /bin/bash elsewhere),
//     started as a login shell so that GUI-launched apps get the user's full PATH.
//   - Windows: PowerShell 7 (pwsh.exe) if available, then Windows PowerShell, then cmd.exe.
func DefaultShell() (string, []string) {
	if runtime.GOOS == "windows" {
		for _, candidate := range []string{"pwsh.exe", "powershell.exe"} {
			if path, err := exec.LookPath(candidate); err == nil {
				return path, []string{"-NoLogo"}
			}
		}
		if comspec := os.Getenv("COMSPEC"); comspec != "" {
			return comspec, nil
		}
		return "cmd.exe", nil
	}

	shell := os.Getenv("SHELL")
	if shell == "" {
		if runtime.GOOS == "darwin" {
			shell = "/bin/zsh"
		} else {
			shell = "/bin/bash"
		}
	}
	return shell, []string{"-l"}
}

// commandArgs makes the shell run one command and exit, so the command gets the
// user's login environment (PATH from the profile) without going through an
// interactive prompt or its history.
func commandArgs(shell, command string) []string {
	if runtime.GOOS == "windows" {
		if b := strings.ToLower(filepath.Base(shell)); b == "pwsh.exe" || b == "powershell.exe" {
			return []string{"-NoLogo", "-Command", command}
		}
		return []string{"/c", command}
	}
	return []string{"-l", "-c", command}
}

// HomeDir returns the user's home directory, or "" if it cannot be determined.
func HomeDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return home
}

// baseEnv builds the environment for a new shell process.
func baseEnv(version string) []string {
	env := os.Environ()
	filtered := env[:0]
	for _, kv := range env {
		// Never leak another terminal's identity into ours.
		if hasPrefix(kv, "TERM=", "TERM_PROGRAM=", "TERM_PROGRAM_VERSION=", "COLORTERM=", "TERM_SESSION_ID=") {
			continue
		}
		filtered = append(filtered, kv)
	}
	if runtime.GOOS != "windows" {
		filtered = withUTF8Locale(filtered, os.Getenv)
	}
	return append(filtered,
		"TERM=xterm-256color",
		"COLORTERM=truecolor",
		"TERM_PROGRAM=ivpterm",
		"TERM_PROGRAM_VERSION="+version,
	)
}

func hasPrefix(s string, prefixes ...string) bool {
	for _, p := range prefixes {
		if len(s) >= len(p) && s[:len(p)] == p {
			return true
		}
	}
	return false
}
