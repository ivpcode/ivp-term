package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// cliLink is where "Install Command Line Tool" puts the `ivpt` command.
const cliLink = "/usr/local/bin/ivpt"

// installCLI links the app's executable as `ivpt` so `ivpt ls`, `ivpt a`…
// work in any terminal and over SSH. When /usr/local/bin is not writable it
// asks for an administrator password (osascript on macOS, pkexec on Linux);
// on Linux it falls back to ~/.local/bin.
func (a *App) installCLI() {
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil {
		a.cliDialog(true, "Could not install the ivpt command: "+err.Error())
		return
	}
	if p, err := exec.LookPath("ivpt"); err == nil {
		if real, _ := filepath.EvalSymlinks(p); real == exe {
			a.cliDialog(false, "The ivpt command is already installed ("+p+").\n\n"+cliHelp)
			return
		}
	}
	link, err := linkCLI(exe)
	if err != nil {
		a.cliDialog(true, "Could not install the ivpt command: "+err.Error())
		return
	}
	msg := "Installed " + link + ".\n\n" + cliHelp
	if p, err := exec.LookPath("ivpt"); err != nil || p != link {
		msg += "\n\n" + filepath.Dir(link) + " is not in your PATH: add it to use ivpt."
	}
	a.cliDialog(false, msg)
}

const cliHelp = "In a terminal or over SSH:\n  ivpt ls        list sessions\n  ivpt a         attach (Ctrl-\\ to detach)\n  ivpt new NAME  start a session\n  ivpt help      everything else"

func linkCLI(exe string) (string, error) {
	err := os.MkdirAll(filepath.Dir(cliLink), 0o755)
	if err == nil {
		_ = os.Remove(cliLink)
		if err = os.Symlink(exe, cliLink); err == nil {
			return cliLink, nil
		}
	}
	switch runtime.GOOS {
	case "darwin":
		quoted := strings.ReplaceAll(exe, `'`, `'\''`)
		script := fmt.Sprintf(`do shell script "mkdir -p /usr/local/bin && ln -sf '%s' %s" with administrator privileges`, strings.ReplaceAll(quoted, `"`, `\"`), cliLink)
		if err = exec.Command("/usr/bin/osascript", "-e", script).Run(); err == nil {
			return cliLink, nil
		}
	case "linux":
		if pk, e := exec.LookPath("pkexec"); e == nil {
			if exec.Command(pk, "ln", "-sf", exe, cliLink).Run() == nil {
				return cliLink, nil
			}
		}
		home, e := os.UserHomeDir()
		if e != nil {
			return "", e
		}
		link := filepath.Join(home, ".local", "bin", "ivpt")
		if e = os.MkdirAll(filepath.Dir(link), 0o755); e != nil {
			return "", e
		}
		_ = os.Remove(link)
		if e = os.Symlink(exe, link); e != nil {
			return "", e
		}
		return link, nil
	}
	return "", err
}

func (a *App) cliDialog(isErr bool, msg string) {
	d := a.wails.Dialog.Info()
	if isErr {
		d = a.wails.Dialog.Error()
	}
	d.SetTitle("Command Line Tool").SetMessage(msg).Show()
}
