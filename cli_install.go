package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// cliLink is where "Install Command Line Tool" puts the `ivpt` command on macOS.
const cliLink = "/usr/local/bin/ivpt"

// installCLI links the app's executable into /usr/local/bin so `ivpt ls`,
// `ivpt a`… work in any terminal and over SSH. macOS asks for an
// administrator password when the folder is not writable.
func (a *App) installCLI() {
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err == nil {
		if cur, _ := os.Readlink(cliLink); cur == exe {
			a.cliDialog(false, "The ivpt command is already installed in "+cliLink+".")
			return
		}
		err = os.MkdirAll(filepath.Dir(cliLink), 0o755)
		if err == nil {
			_ = os.Remove(cliLink)
			err = os.Symlink(exe, cliLink)
		}
		if err != nil && runtime.GOOS == "darwin" {
			quoted := strings.ReplaceAll(exe, `'`, `'\''`)
			script := fmt.Sprintf(`do shell script "mkdir -p /usr/local/bin && ln -sf '%s' %s" with administrator privileges`, strings.ReplaceAll(quoted, `"`, `\"`), cliLink)
			err = exec.Command("/usr/bin/osascript", "-e", script).Run()
		}
	}
	if err != nil {
		a.cliDialog(true, "Could not install the ivpt command: "+err.Error())
		return
	}
	a.cliDialog(false, "Installed "+cliLink+".\n\nIn a terminal or over SSH:\n  ivpt ls        list sessions\n  ivpt a         attach (Ctrl-\\ to detach)\n  ivpt new NAME  start a session\n  ivpt help      everything else")
}

func (a *App) cliDialog(isErr bool, msg string) {
	d := a.wails.Dialog.Info()
	if isErr {
		d = a.wails.Dialog.Error()
	}
	d.SetTitle("Command Line Tool").SetMessage(msg).Show()
}
