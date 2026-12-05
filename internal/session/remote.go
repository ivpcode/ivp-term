package session

import (
	"path/filepath"
	"regexp"
	"strings"
)

// sshValueFlags are the ssh options that take an argument.
const sshValueFlags = "BbcDEeFIiJLlmOoPpQRSWw"

// RemoteTarget reports where a command line connects to: "user@host" or
// "host" for ssh, autossh and mosh, "" for anything else.
func RemoteTarget(args []string) string {
	if len(args) == 0 {
		return ""
	}
	name := strings.TrimPrefix(filepath.Base(args[0]), "-")
	switch name {
	case "ssh":
		return sshTarget(args[1:], sshValueFlags)
	case "autossh":
		return sshTarget(args[1:], sshValueFlags+"M")
	case "mosh":
		return sshTarget(args[1:], "p")
	}
	return ""
}

func sshTarget(args []string, valueFlags string) string {
	user := ""
	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			if i+1 < len(args) {
				return withUser(args[i+1], user)
			}
			return ""
		}
		if strings.HasPrefix(a, "--") { // long option (mosh): --ssh=…, --predict=…
			continue
		}
		if len(a) > 1 && a[0] == '-' {
			for j := 1; j < len(a); j++ {
				if strings.IndexByte(valueFlags, a[j]) < 0 {
					continue
				}
				val := a[j+1:]
				if val == "" && i+1 < len(args) {
					i++
					val = args[i]
				}
				if a[j] == 'l' {
					user = val
				}
				break
			}
			continue
		}
		return withUser(a, user)
	}
	return ""
}

func withUser(dest, user string) string {
	if rest, ok := strings.CutPrefix(dest, "ssh://"); ok {
		dest = rest
		if i := strings.LastIndexByte(dest, ':'); i > strings.LastIndexByte(dest, ']') {
			dest = dest[:i] // drop :port
		}
		dest = strings.TrimSuffix(dest, "/")
	}
	if user != "" && !strings.Contains(dest, "@") {
		dest = user + "@" + dest
	}
	return dest
}

// titleCwd matches the window title most shells set: "user@host: ~/dir".
var titleCwd = regexp.MustCompile(`^[^\s@]+@[^\s:]+:\s*(\S.*)$`)

// RemoteCwd extracts the remote directory from a title like "user@host: ~/dir".
func RemoteCwd(title string) string {
	if m := titleCwd.FindStringSubmatch(strings.TrimSpace(title)); m != nil {
		return m[1]
	}
	return ""
}
