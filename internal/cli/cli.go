// Package cli is the `ivpt` command: it lists, starts and attaches to the
// sessions kept by the ivpterm daemon. The desktop app and the standalone
// server binary (cmd/ivpt) both run it.
package cli

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/ivpcode/ivp-term/internal/daemon"
	"github.com/ivpcode/ivp-term/internal/ipc"
	"github.com/ivpcode/ivp-term/internal/session"
)

const cliUsage = `ivpt — ivpterm sessions that keep running, from the app or over SSH

Usage:
  ivpt                    %s
  ivpt ls [-j]            list sessions (-j: JSON)
  ivpt a [session]        attach; a name that does not exist yet is started
                          (no name: pick from a list, or start one)
  ivpt new [name]         start a session and attach to it
  ivpt kill <session>     end a session and its programs
  ivpt rename <session> <new name>
  ivpt kill-server        end every session and stop the background daemon
  ivpt version

A session is named by its name, its Term-N name or just N ("ivpt a 2").
While attached, press Ctrl-\ to detach: the session keeps running.
`

// Version is the version reported by `ivpt version` and given to the daemon.
var Version = "0.1.0-dev"

// Standalone is true when there is no app to open: in the server binary, and
// when the app is run through its `ivpt` link. `ivpt` alone then attaches.
var Standalone bool

func usage() string {
	first := "open the app"
	if Standalone {
		first = "attach (same as ivpt a)"
	}
	return fmt.Sprintf(cliUsage, first)
}

// Run handles command-line use. It reports false when the app should start.
func Run(args []string) (handled bool, code int) {
	if len(args) == 0 {
		if Standalone {
			return true, cliAttach("", false)
		}
		return false, 0
	}
	// macOS passes -psn_… when an app is opened from Finder on old systems.
	if strings.HasPrefix(args[0], "-psn_") {
		return false, 0
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "daemon":
		if err := daemon.Run(Version); err != nil {
			fmt.Fprintln(os.Stderr, "ivpterm daemon:", err)
			return true, 1
		}
		return true, 0
	case "help", "-h", "--help":
		fmt.Print(usage())
		return true, 0
	case "version", "-v", "--version":
		fmt.Println("ivpt (ivpterm)", Version)
		return true, 0
	case "ls", "list":
		return true, cliList(len(rest) > 0 && rest[0] == "-j")
	case "a", "attach", "r", "resume":
		name := ""
		if len(rest) > 0 {
			name = rest[0]
		}
		return true, cliAttach(name, false)
	case "new", "n":
		name := ""
		if len(rest) > 0 {
			name = rest[0]
		}
		return true, cliAttach(name, true)
	case "kill":
		if len(rest) != 1 {
			return true, usageError("kill needs a session")
		}
		return true, cliDo(ipc.Request{Op: "kill", ID: rest[0]}, "")
	case "rename", "rn":
		if len(rest) != 2 {
			return true, usageError("rename needs a session and a new name")
		}
		return true, cliDo(ipc.Request{Op: "rename", ID: rest[0], Name: rest[1]}, "")
	case "kill-server":
		return true, cliDo(ipc.Request{Op: "shutdown"}, "ivpterm daemon stopped")
	}
	return true, usageError("unknown command " + strconv.Quote(cmd))
}

func usageError(msg string) int {
	fmt.Fprintf(os.Stderr, "ivpt: %s\n\n%s", msg, usage())
	return 2
}

func fail(err error) int {
	fmt.Fprintln(os.Stderr, "ivpt:", err)
	return 1
}

// connect opens a control connection; start=false never launches the daemon.
func connect(start bool) (*daemon.Client, error) {
	dial := daemon.Dial
	if start {
		dial = daemon.DialOrStart
	}
	return daemon.Connect(dial, "cli", nil, nil)
}

func cliList(asJSON bool) int {
	ctl, err := connect(false)
	var list []session.Info
	if err == nil {
		defer ctl.Close()
		if list, err = ctl.List(); err != nil {
			return fail(err)
		}
	}
	if asJSON {
		if list == nil {
			list = []session.Info{}
		}
		b, _ := json.MarshalIndent(list, "", "  ")
		fmt.Println(string(b))
		return 0
	}
	if len(list) == 0 {
		fmt.Println("no sessions — start one with: ivpt new")
		return 0
	}
	printSessions(list)
	return 0
}

func printSessions(list []session.Info) {
	home := session.HomeDir()
	for i, s := range list {
		cwd := s.Cwd
		if home != "" && strings.HasPrefix(cwd, home) {
			cwd = "~" + cwd[len(home):]
		}
		if s.Remote != "" {
			cwd = "⇄ " + s.Remote
			if dir := session.RemoteCwd(s.Title); dir != "" {
				cwd += ":" + dir
			}
		}
		fmt.Printf("%2d) %-16s %-34s %6s  %s\n", i+1, s.Label(), cwd, age(s.CreatedAt), attachedTo(s))
	}
}

func attachedTo(s session.Info) string {
	if len(s.Clients) == 0 {
		return "detached"
	}
	count := map[string]int{}
	for _, c := range s.Clients {
		count[c]++
	}
	var parts []string
	for _, c := range []string{"gui", "cli"} {
		if n := count[c]; n > 0 {
			label := map[string]string{"gui": "in the app", "cli": "attached"}[c]
			if n > 1 {
				label += fmt.Sprintf(" ×%d", n)
			}
			parts = append(parts, label)
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, ", ")
}

func age(t time.Time) string {
	d := time.Since(t)
	switch {
	case d < time.Minute:
		return fmt.Sprintf("%ds", int(d.Seconds()))
	case d < time.Hour:
		return fmt.Sprintf("%dm", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%dh", int(d.Hours()))
	}
	return fmt.Sprintf("%dd", int(d.Hours()/24))
}

func cliDo(req ipc.Request, okMsg string) int {
	ctl, err := connect(false)
	if err != nil {
		return fail(fmt.Errorf("no sessions running"))
	}
	defer ctl.Close()
	if _, err := ctl.Do(req); err != nil {
		return fail(err)
	}
	if okMsg != "" {
		fmt.Println(okMsg)
	}
	return 0
}

// pick resolves which session to attach to, creating one when asked or when none exists.
func pick(ctl *daemon.Client, name string, create bool) (string, error) {
	cols, rows := termSize()
	if create {
		cwd, _ := os.Getwd()
		info, err := ctl.Session(ipc.Request{Op: "create", Name: name, Cwd: cwd, Cols: cols, Rows: rows})
		return info.ID, err
	}
	list, err := ctl.List()
	if err != nil {
		return "", err
	}
	if name != "" {
		// Attach to it if it exists, else start it under that name (like tmux new -A).
		for _, s := range list {
			if s.ID == name || s.Name == name || s.Default == name || s.Default == "Term-"+name {
				return s.ID, nil
			}
		}
		if _, err := strconv.Atoi(name); err == nil || strings.HasPrefix(name, "Term-") {
			return "", fmt.Errorf("no session %s (ivpt ls lists them)", name)
		}
		cwd, _ := os.Getwd()
		info, err := ctl.Session(ipc.Request{Op: "create", Name: name, Cwd: cwd, Cols: cols, Rows: rows})
		return info.ID, err
	}
	switch len(list) {
	case 0:
		cwd, _ := os.Getwd()
		info, err := ctl.Session(ipc.Request{Op: "create", Cwd: cwd, Cols: cols, Rows: rows})
		return info.ID, err
	case 1:
		return list[0].ID, nil
	}
	printSessions(list)
	in := bufio.NewReader(os.Stdin)
	for {
		fmt.Printf("Attach to [1-%d], n = new, q = quit: ", len(list))
		line, err := in.ReadString('\n')
		if err != nil {
			return "", fmt.Errorf("cancelled")
		}
		line = strings.TrimSpace(line)
		switch {
		case line == "q" || line == "":
			return "", nil
		case line == "n":
			cwd, _ := os.Getwd()
			info, err := ctl.Session(ipc.Request{Op: "create", Cwd: cwd, Cols: cols, Rows: rows})
			return info.ID, err
		}
		if n, err := strconv.Atoi(line); err == nil && n >= 1 && n <= len(list) {
			return list[n-1].ID, nil
		}
		for _, s := range list {
			if s.Label() == line {
				return s.ID, nil
			}
		}
	}
}
