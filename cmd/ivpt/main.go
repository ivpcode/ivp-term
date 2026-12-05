// ivpt is the server edition of ivpterm: the session daemon and the `ivpt`
// command, with no desktop app and no GUI libraries. Use it on machines you
// reach over SSH; its sessions are the same ones the desktop app shows when
// both are installed on one machine.
package main

import (
	"os"

	"github.com/ivpcode/ivp-term/internal/cli"
)

// Version is overridden at build time: -ldflags "-X main.Version=1.2.3".
var Version = "0.1.0-dev"

func main() {
	cli.Version = Version
	cli.Standalone = true
	_, code := cli.Run(os.Args[1:])
	os.Exit(code)
}
