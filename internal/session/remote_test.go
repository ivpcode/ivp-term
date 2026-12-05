package session

import "testing"

func TestRemoteTarget(t *testing.T) {
	cases := map[string][]string{
		"host":           {"ssh", "host"},
		"ivan@mac.local": {"/usr/bin/ssh", "-p", "2222", "-A", "ivan@mac.local", "ls"},
		"me@box":         {"ssh", "-l", "me", "box"},
		"me@box ":        nil,
		"root@srv":       {"ssh", "-p22", "-vi", "~/.ssh/k", "root@srv"},
		"a@b":            {"ssh", "ssh://a@b:2200"},
		"u@h":            {"mosh", "--ssh=ssh -p 22", "u@h"},
		"x@y":            {"autossh", "-M", "0", "x@y"},
		"":               {"vim", "file"},
	}
	for want, args := range cases {
		if args == nil {
			continue
		}
		if got := RemoteTarget(args); got != want {
			t.Errorf("RemoteTarget(%q) = %q, want %q", args, got, want)
		}
	}
}

func TestRemoteCwd(t *testing.T) {
	for title, want := range map[string]string{
		"ivan@server: ~/app": "~/app",
		"root@db:/var/log":   "/var/log",
		"vim main.go":        "",
		"ivan@server":        "",
	} {
		if got := RemoteCwd(title); got != want {
			t.Errorf("RemoteCwd(%q) = %q, want %q", title, got, want)
		}
	}
}
