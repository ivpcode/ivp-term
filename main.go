// ivpterm is a cross-platform terminal emulator: a Go backend driving real
// PTYs, rendered by xterm.js inside a native webview (Wails v3).
package main

import (
	"embed"
	"log"
	"os"
)

//go:embed all:frontend/dist
var assets embed.FS

// Version is overridden at build time: -ldflags "-X main.Version=v1.2.3".
var Version = "0.1.0-dev"

func main() {
	// Subcommands (ls, a, new, kill, daemon…) run without starting the GUI,
	// so the same binary works over SSH.
	if handled, code := runCLI(os.Args[1:]); handled {
		os.Exit(code)
	}
	app := NewApp(assets)
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
