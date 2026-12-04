// ivpterm is a cross-platform terminal emulator: a Go backend driving real
// PTYs, rendered by xterm.js inside a native webview (Wails v3).
package main

import (
	"embed"
	"log"
)

//go:embed all:frontend/dist
var assets embed.FS

// Version is overridden at build time: -ldflags "-X main.Version=v1.2.3".
var Version = "0.1.0-dev"

func main() {
	app := NewApp(assets)
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
