//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/ivpcode/ivp-term/internal/daemon"
	"golang.org/x/term"
)

// detachKey is Ctrl-\ : one key, no prefix, rarely used by programs.
const detachKey = 0x1c

// Undo modes a full-screen program may have left on: alternate screen, hidden
// cursor, mouse reporting, bracketed paste, kitty keyboard flags, colours.
const resetModes = "\x1b[?1049l\x1b[?25h\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[<u\x1b[0m"

func termSize() (int, int) {
	if c, r, err := term.GetSize(int(os.Stdout.Fd())); err == nil && c > 0 && r > 0 {
		return c, r
	}
	return 80, 24
}

func cliAttach(name string, create bool) int {
	if !term.IsTerminal(int(os.Stdin.Fd())) {
		return fail(fmt.Errorf("attach needs a terminal"))
	}
	ctl, err := connect(true)
	if err != nil {
		return fail(err)
	}
	id, err := pick(ctl, name, create)
	ctl.Close()
	if err != nil {
		return fail(err)
	}
	if id == "" {
		return 0
	}

	cols, rows := termSize()
	type end struct {
		exited bool
		code   int
	}
	done := make(chan end, 1)
	out := os.Stdout
	// Start from a clean screen; the replay rebuilds what the session showed.
	_, _ = out.WriteString("\x1b[H\x1b[2J")
	stream, err := daemon.Attach(daemon.Dial, "cli", id, cols, rows,
		func(b []byte) { _, _ = out.Write(b) },
		func(exited bool, code int) { done <- end{exited, code} })
	if err != nil {
		return fail(err)
	}
	label := stream.Info.Label()
	fmt.Fprintf(out, "\x1b]2;%s\x07", label)

	state, err := term.MakeRaw(int(os.Stdin.Fd()))
	if err != nil {
		stream.Detach()
		return fail(err)
	}
	restore := func() {
		_ = term.Restore(int(os.Stdin.Fd()), state)
		_, _ = out.WriteString(resetModes)
	}

	winch := make(chan os.Signal, 1)
	signal.Notify(winch, syscall.SIGWINCH)
	defer signal.Stop(winch)
	go func() {
		for range winch {
			c, r := termSize()
			_ = stream.Resize(c, r)
		}
	}()

	detached := make(chan struct{})
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := os.Stdin.Read(buf)
			if err != nil {
				stream.Detach()
				return
			}
			chunk := buf[:n]
			for i, b := range chunk {
				if b == detachKey {
					if i > 0 {
						_ = stream.Write(chunk[:i])
					}
					close(detached)
					stream.Detach()
					return
				}
			}
			if stream.Write(chunk) != nil {
				return
			}
		}
	}()

	select {
	case <-detached:
		<-done
		restore()
		fmt.Printf("\r\n[detached from %s — `ivpt a %s` to come back]\r\n", label, label)
		return 0
	case e := <-done:
		restore()
		select {
		case <-detached:
			fmt.Printf("\r\n[detached from %s]\r\n", label)
			return 0
		default:
		}
		if e.exited {
			if e.code < 0 {
				fmt.Printf("\r\n[%s was closed]\r\n", label)
				return 0
			}
			fmt.Printf("\r\n[%s exited with code %d]\r\n", label, e.code)
			return e.code
		}
		fmt.Printf("\r\n[connection to the ivpterm daemon lost]\r\n")
		return 1
	}
}
