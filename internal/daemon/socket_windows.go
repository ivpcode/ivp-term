//go:build windows

package daemon

import (
	"errors"
	"net"
	"sync"
)

// Persistent reports whether sessions outlive the app on this platform. On
// Windows the daemon runs inside the app for now, so sessions end with it.
const Persistent = false

var (
	inproc     *Server
	inprocOnce sync.Once
	version    = "dev"
)

// SetVersion sets the version reported by the in-process daemon.
func SetVersion(v string) { version = v }

func local() *Server {
	inprocOnce.Do(func() { inproc = NewServer(version) })
	return inproc
}

// SocketPath is not used on Windows.
func SocketPath() string { return "" }

// Dial connects to the in-process daemon.
func Dial() (net.Conn, error) { return DialOrStart() }

// DialOrStart connects to the in-process daemon.
func DialOrStart() (net.Conn, error) {
	a, b := net.Pipe()
	go local().Handle(b)
	return a, nil
}

// Run is not supported on Windows yet.
func Run(string) error { return errors.New("the session daemon is not available on Windows yet") }
