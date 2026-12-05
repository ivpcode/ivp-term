//go:build !windows

package daemon

import (
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
)

// Persistent reports whether sessions outlive the app on this platform.
const Persistent = true

// SocketPath is where the daemon listens: $IVPTERM_SOCK, else a private
// per-user directory that is the same for the desktop and SSH logins.
func SocketPath() string {
	if p := os.Getenv("IVPTERM_SOCK"); p != "" {
		return p
	}
	if runtime.GOOS == "darwin" {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, "Library", "Application Support", "ivpterm", "ivpterm.sock")
		}
	}
	if dir := os.Getenv("XDG_RUNTIME_DIR"); dir != "" {
		return filepath.Join(dir, "ivpterm", "ivpterm.sock")
	}
	return filepath.Join(os.TempDir(), fmt.Sprintf("ivpterm-%d", os.Getuid()), "ivpterm.sock")
}

// Dial connects to the running daemon without starting one.
func Dial() (net.Conn, error) {
	return net.DialTimeout("unix", SocketPath(), 2*time.Second)
}

// DialOrStart connects to the daemon, starting it in the background first if needed.
func DialOrStart() (net.Conn, error) {
	if c, err := Dial(); err == nil {
		return c, nil
	}
	if err := start(); err != nil {
		return nil, err
	}
	var last error
	for i := 0; i < 60; i++ {
		c, err := Dial()
		if err == nil {
			return c, nil
		}
		last = err
		time.Sleep(50 * time.Millisecond)
	}
	return nil, fmt.Errorf("ivpterm daemon did not start: %w", last)
}

// start launches `<this executable> daemon` in its own session, detached from
// the app and from the terminal, so it survives both.
func start() error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	dir := filepath.Dir(SocketPath())
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	logf, err := os.OpenFile(filepath.Join(dir, "daemon.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer logf.Close()
	cmd := exec.Command(exe, "daemon")
	cmd.Stdout, cmd.Stderr = logf, logf
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// Run is the daemon's main loop: it serves clients until no session and no
// client is left, or until it is told to stop.
func Run(version string) error {
	path := SocketPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	_ = os.Chmod(filepath.Dir(path), 0o700)
	if c, err := Dial(); err == nil {
		c.Close()
		return errors.New("an ivpterm daemon is already running")
	}
	_ = os.Remove(path) // stale socket from a crashed daemon
	l, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	_ = os.Chmod(path, 0o600)
	defer os.Remove(path)

	srv := NewServer(version)
	go func() { _ = srv.Serve(l) }()

	signal.Ignore(syscall.SIGHUP, syscall.SIGPIPE)
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)

	for {
		select {
		case <-stop:
			srv.Shutdown()
			l.Close()
			return nil
		case <-srv.Quit():
			time.Sleep(100 * time.Millisecond) // let the reply reach the client
			srv.Shutdown()
			l.Close()
			return nil
		case <-srv.Empty():
			// Give a client that is just starting a moment to connect.
			time.Sleep(3 * time.Second)
			if len(srv.List()) == 0 && srv.clientCount() == 0 {
				l.Close()
				return nil
			}
		}
	}
}

// SetVersion is a no-op: the standalone daemon gets its version from Run.
func SetVersion(string) {}
