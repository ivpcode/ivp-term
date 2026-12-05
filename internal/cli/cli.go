// Package cli is the `ivpt` command: it lists, starts and attaches to the
// sessions kept by the ivpterm daemon. The desktop app and the standalone
// server binary (cmd/ivpt) both run it.
package cli

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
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
  ivpt a [session] [opts] attach; a name that does not exist yet is started
                          (no name: pick from a list, or start one)
  ivpt new [name] [opts]  start a session and attach to it
  ivpt kill <session>     end a session and its programs
  ivpt rename <session> <new name>
  ivpt kill-server        end every session and stop the background daemon
  ivpt version

Options for a and new (they apply when the session is started):
  -e "command"            run this command instead of a shell (through your login
                          shell, so it never lands in the shell history); the
                          session ends when the command does
  -c dir                  start in this folder (default: the current one)
  -d                      start it in the background, do not attach; prints its name
  --no-bar                no status bar on the last row (also: IVPT_STATUS=off)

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
			return true, cliAttach(attachOpts{})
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
	case "a", "attach", "r", "resume", "new", "n":
		o, err := parseAttach(rest)
		if err != nil {
			return true, usageError(err.Error())
		}
		o.create = cmd == "new" || cmd == "n"
		if o.detached {
			return true, cliStart(o)
		}
		return true, cliAttach(o)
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

// attachOpts are the arguments of `ivpt a` and `ivpt new`.
type attachOpts struct {
	name     string
	cmd      string // -e: command instead of a shell
	dir      string // -c: starting folder
	detached bool   // -d: start only, do not attach
	noBar    bool   // --no-bar
	create   bool   // `new`: always start a new session
}

func parseAttach(args []string) (attachOpts, error) {
	var o attachOpts
	for i := 0; i < len(args); i++ {
		a := args[i]
		value := func() (string, error) {
			if i+1 >= len(args) {
				return "", fmt.Errorf("%s needs a value", a)
			}
			i++
			return args[i], nil
		}
		var err error
		switch a {
		case "-e", "--exec":
			o.cmd, err = value()
		case "-c", "--cwd":
			o.dir, err = value()
		case "-d", "--detached":
			o.detached = true
		case "--no-bar":
			o.noBar = true
		default:
			if strings.HasPrefix(a, "-") {
				return o, fmt.Errorf("unknown option %s", a)
			}
			if o.name != "" {
				return o, fmt.Errorf("unexpected argument %q", a)
			}
			o.name = a
		}
		if err != nil {
			return o, err
		}
	}
	if o.dir != "" {
		abs, err := filepath.Abs(o.dir)
		if err != nil {
			return o, err
		}
		if st, err := os.Stat(abs); err != nil || !st.IsDir() {
			return o, fmt.Errorf("no such folder: %s", o.dir)
		}
		o.dir = abs
	}
	return o, nil
}

// start creates a session from the options.
func (o attachOpts) start(ctl *daemon.Client, name string, cols, rows int) (string, error) {
	if o.cmd != "" && !atLeast(ctl.Version, "0.6.0") {
		return "", fmt.Errorf("the running ivpt daemon (%s) cannot start commands: run `ivpt kill-server` (it ends every session) to update it", ctl.Version)
	}
	cwd := o.dir
	if cwd == "" {
		cwd, _ = os.Getwd()
	}
	info, err := ctl.Session(ipc.Request{Op: "create", Name: name, Cwd: cwd, Cmd: o.cmd, Cols: cols, Rows: rows})
	return info.ID, err
}

// atLeast compares "x.y.z" versions; development builds count as new.
func atLeast(have, want string) bool {
	parse := func(v string) []int {
		v = strings.TrimPrefix(v, "v")
		if strings.ContainsAny(v, "-+") {
			return nil // 0.1.0-dev and the like: a local build
		}
		var out []int
		for _, p := range strings.Split(v, ".") {
			n, err := strconv.Atoi(p)
			if err != nil {
				return nil
			}
			out = append(out, n)
		}
		return out
	}
	h, w := parse(have), parse(want)
	if h == nil || w == nil {
		return true
	}
	for i := range w {
		hv := 0
		if i < len(h) {
			hv = h[i]
		}
		if hv != w[i] {
			return hv > w[i]
		}
	}
	return true
}

// cliStart is `ivpt a NAME -d`: make sure the session exists, without attaching.
func cliStart(o attachOpts) int {
	ctl, err := connect(true)
	if err != nil {
		return fail(err)
	}
	defer ctl.Close()
	cols, rows := termSize()
	id, err := pick(ctl, o, cols, rows)
	if err != nil {
		return fail(err)
	}
	if list, err := ctl.List(); err == nil {
		for _, s := range list {
			if s.ID == id {
				fmt.Println(s.Label())
				return 0
			}
		}
	}
	fmt.Println(id)
	return 0
}

// pick resolves which session to attach to, creating one when asked or when none exists.
func pick(ctl *daemon.Client, o attachOpts, cols, rows int) (string, error) {
	name := o.name
	if o.create {
		return o.start(ctl, name, cols, rows)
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
		return o.start(ctl, name, cols, rows)
	}
	switch len(list) {
	case 0:
		return o.start(ctl, "", cols, rows)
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
			return o.start(ctl, "", cols, rows)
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
