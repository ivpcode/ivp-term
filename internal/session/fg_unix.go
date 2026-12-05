//go:build !windows

package session

import (
	"github.com/aymanbagabas/go-pty"
	"golang.org/x/sys/unix"
)

// foregroundPID returns the process group leading the terminal's foreground
// (the program the user is running right now), or 0 if unknown.
func foregroundPID(p pty.Pty) int {
	u, ok := p.(pty.UnixPty)
	if !ok {
		return 0
	}
	pgrp := 0
	_ = u.Control(func(fd uintptr) {
		if n, err := unix.IoctlGetInt(int(fd), unix.TIOCGPGRP); err == nil {
			pgrp = n
		}
	})
	return pgrp
}
