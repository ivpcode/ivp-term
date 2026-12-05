// Package session manages pseudo-terminal sessions: spawning shells, piping
// their I/O, resizing, and keeping a registry the UI can render in the sidebar.
package session

import (
	"errors"
	"fmt"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/aymanbagabas/go-pty"
)

// Info is the serialisable view of a session, sent to the frontend.
type Info struct {
	ID        string    `json:"id"`
	Window    string    `json:"window"`
	Title     string    `json:"title"`
	Name      string    `json:"name"`        // user-assigned name; overrides DefaultName when set
	Default   string    `json:"defaultName"` // "Term-N": lowest number not in use when created
	Cwd       string    `json:"cwd"`
	Remote    string    `json:"remote"`              // "user@host" while ssh/mosh runs in the foreground
	RemoteCmd []string  `json:"remoteCmd,omitempty"` // that ssh command line, without a remote command
	Command   string    `json:"command,omitempty"`   // the command it was started with, "" for a shell
	Shell     string    `json:"shell"`
	PID       int       `json:"pid"`
	Running   bool      `json:"running"`
	ExitCode  int       `json:"exitCode"`
	CreatedAt time.Time `json:"createdAt"`
	Colors    Colors    `json:"colors"`  // per-session overrides of the Settings colours
	Clients   []string  `json:"clients"` // attached clients ("gui", "cli"), filled in by the daemon
}

// Colors are a session's own font and background colours; "" means the default.
type Colors struct {
	Fg string `json:"fg"`
	Bg string `json:"bg"`
}

// Label is the name shown to the user: the custom name, else Term-N.
func (i Info) Label() string {
	if i.Name != "" {
		return i.Name
	}
	return i.Default
}

// Options configures a new session.
type Options struct {
	Window string
	Cwd    string
	Cmd    string // run through the login shell instead of an interactive shell; the session ends with it
	Cols   int
	Rows   int
}

// Callbacks lets the owner observe session output and lifecycle without the
// session package depending on the GUI framework.
type Callbacks struct {
	OnData    func(id string, data []byte)
	OnExit    func(id string, code int)
	OnChanged func()
}

type session struct {
	mu   sync.Mutex
	info Info
	pty  pty.Pty
	cmd  *pty.Cmd
}

// Manager owns every live session across all windows.
type Manager struct {
	mu       sync.RWMutex
	sessions map[string]*session
	nextID   int
	version  string
	cb       Callbacks
}

// NewManager creates an empty session manager and starts watching the
// working directory of every running shell.
func NewManager(version string, cb Callbacks) *Manager {
	m := &Manager{sessions: map[string]*session{}, version: version, cb: cb}
	go m.watchCwd(time.Second)
	return m
}

// watchCwd polls each shell's working directory, and the host it is connected
// to when ssh runs in the foreground, and notifies the UI when one changes, so
// the sidebar follows every `cd` and every `ssh` without shell integration.
func (m *Manager) watchCwd(every time.Duration) {
	ticker := time.NewTicker(every)
	defer ticker.Stop()
	for range ticker.C {
		changed := false
		m.mu.RLock()
		for _, s := range m.sessions {
			s.mu.Lock()
			if s.info.Running {
				if cwd := processCwd(s.info.PID); cwd != "" && cwd != s.info.Cwd {
					s.info.Cwd = cwd
					changed = true
				}
				remote, cmd := "", []string(nil)
				if fg := foregroundPID(s.pty); fg > 0 && fg != s.info.PID {
					args := processArgs(fg)
					remote, cmd = RemoteTarget(args), RemoteCommand(args)
				}
				if remote != s.info.Remote || !slices.Equal(cmd, s.info.RemoteCmd) {
					s.info.Remote, s.info.RemoteCmd = remote, cmd
					changed = true
				}
			}
			s.mu.Unlock()
		}
		m.mu.RUnlock()
		if changed {
			m.changed()
		}
	}
}

// ErrNotFound is returned when a session id is unknown.
var ErrNotFound = errors.New("session not found")

// Create spawns a new shell attached to a fresh PTY.
func (m *Manager) Create(opts Options) (Info, error) {
	if opts.Cols <= 0 {
		opts.Cols = 80
	}
	if opts.Rows <= 0 {
		opts.Rows = 24
	}
	if opts.Cwd == "" {
		opts.Cwd = HomeDir()
	}

	p, err := pty.New()
	if err != nil {
		return Info{}, fmt.Errorf("open pty: %w", err)
	}
	if err := p.Resize(opts.Cols, opts.Rows); err != nil {
		_ = p.Close()
		return Info{}, fmt.Errorf("resize pty: %w", err)
	}

	shell, args := DefaultShell()
	title := shellName(shell)
	if opts.Cmd != "" {
		args = commandArgs(shell, opts.Cmd)
		if f := strings.Fields(opts.Cmd); len(f) > 0 {
			title = f[0]
		}
	}
	cmd := p.Command(shell, args...)
	cmd.Dir = opts.Cwd
	cmd.Env = baseEnv(m.version)
	if err := cmd.Start(); err != nil {
		_ = p.Close()
		return Info{}, fmt.Errorf("start %s: %w", shell, err)
	}
	// The child has its own copy of the slave side. Keeping ours open would stop
	// the master from ever reporting EOF, so a shell that exits would go unnoticed.
	if u, ok := p.(pty.UnixPty); ok {
		_ = u.Slave().Close()
	}

	m.mu.Lock()
	m.nextID++
	id := fmt.Sprintf("s%d", m.nextID)
	defaultName := m.freeDefaultNameLocked()
	s := &session{
		pty: p,
		cmd: cmd,
		info: Info{
			ID:        id,
			Window:    opts.Window,
			Title:     title,
			Command:   opts.Cmd,
			Default:   defaultName,
			Cwd:       opts.Cwd,
			Shell:     shell,
			PID:       cmd.Process.Pid,
			Running:   true,
			CreatedAt: time.Now(),
		},
	}
	m.sessions[id] = s
	m.mu.Unlock()

	go m.pump(s)
	m.changed()
	return s.snapshot(), nil
}

// freeDefaultNameLocked returns "Term-N" with the lowest N not used by a live
// session, so closing Term-2 and opening a new tab gives Term-2 again.
// m.mu must be held.
func (m *Manager) freeDefaultNameLocked() string {
	used := map[string]bool{}
	for _, s := range m.sessions {
		used[s.info.Default] = true
	}
	for n := 1; ; n++ {
		name := fmt.Sprintf("Term-%d", n)
		if !used[name] {
			return name
		}
	}
}

// pump copies PTY output to the frontend until the shell exits.
func (m *Manager) pump(s *session) {
	buf := make([]byte, 32*1024)
	for {
		n, err := s.pty.Read(buf)
		if n > 0 && m.cb.OnData != nil {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			m.cb.OnData(s.info.ID, chunk)
		}
		if err != nil {
			// io.EOF on macOS/Windows, EIO on Linux: either way the shell is gone.
			break
		}
	}

	code := 0
	if err := s.cmd.Wait(); err != nil && s.cmd.ProcessState == nil {
		code = -1
	}
	if s.cmd.ProcessState != nil {
		code = s.cmd.ProcessState.ExitCode()
	}

	s.mu.Lock()
	s.info.Running = false
	s.info.ExitCode = code
	s.mu.Unlock()
	_ = s.pty.Close()

	if m.cb.OnExit != nil {
		m.cb.OnExit(s.info.ID, code)
	}
	m.changed()
}

// Write sends user input to the session.
func (m *Manager) Write(id string, data []byte) error {
	s, err := m.get(id)
	if err != nil {
		return err
	}
	_, err = s.pty.Write(data)
	return err
}

// Resize changes the terminal size of the session.
func (m *Manager) Resize(id string, cols, rows int) error {
	s, err := m.get(id)
	if err != nil {
		return err
	}
	if cols <= 0 || rows <= 0 {
		return nil
	}
	return s.pty.Resize(cols, rows)
}

// Close terminates the session and forgets it.
func (m *Manager) Close(id string) error {
	m.mu.Lock()
	s, ok := m.sessions[id]
	delete(m.sessions, id)
	m.mu.Unlock()
	if !ok {
		return ErrNotFound
	}
	if s.cmd.Process != nil {
		_ = s.cmd.Process.Kill()
	}
	_ = s.pty.Close()
	m.changed()
	return nil
}

// CloseWindow terminates every session owned by a window.
func (m *Manager) CloseWindow(window string) {
	for _, info := range m.List() {
		if info.Window == window {
			_ = m.Close(info.ID)
		}
	}
}

// Move reassigns a session to another window (used by tab drag-out, roadmap).
func (m *Manager) Move(id, window string) error {
	return m.update(id, func(i *Info) { i.Window = window })
}

// SetTitle records the title reported by the shell (OSC 0/2).
func (m *Manager) SetTitle(id, title string) error {
	return m.update(id, func(i *Info) { i.Title = title })
}

// SetCwd records the working directory reported by the shell (OSC 7).
func (m *Manager) SetCwd(id, cwd string) error {
	return m.update(id, func(i *Info) { i.Cwd = cwd })
}

// Rename sets a user-defined name for the session ("" clears it).
func (m *Manager) Rename(id, name string) error {
	return m.update(id, func(i *Info) { i.Name = name })
}

// SetColors stores the session's own font and background colours.
func (m *Manager) SetColors(id string, c Colors) error {
	return m.update(id, func(i *Info) { i.Colors = c })
}

// Find resolves an id, a name, a Term-N default name or just its number.
func (m *Manager) Find(key string) (Info, error) {
	list := m.List()
	for _, match := range []func(Info) bool{
		func(i Info) bool { return i.ID == key },
		func(i Info) bool { return i.Name == key },
		func(i Info) bool { return i.Default == key || i.Default == "Term-"+key },
	} {
		for _, i := range list {
			if match(i) {
				return i, nil
			}
		}
	}
	return Info{}, ErrNotFound
}

// Get returns a single session.
func (m *Manager) Get(id string) (Info, error) {
	s, err := m.get(id)
	if err != nil {
		return Info{}, err
	}
	return s.snapshot(), nil
}

// List returns every session ordered by creation time.
func (m *Manager) List() []Info {
	m.mu.RLock()
	out := make([]Info, 0, len(m.sessions))
	for _, s := range m.sessions {
		out = append(out, s.snapshot())
	}
	m.mu.RUnlock()
	sort.Slice(out, func(a, b int) bool { return out[a].CreatedAt.Before(out[b].CreatedAt) })
	return out
}

// Shutdown kills every session; called when the app quits.
func (m *Manager) Shutdown() {
	for _, info := range m.List() {
		_ = m.Close(info.ID)
	}
}

func (m *Manager) get(id string) (*session, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.sessions[id]
	if !ok {
		return nil, ErrNotFound
	}
	return s, nil
}

func (m *Manager) update(id string, f func(*Info)) error {
	s, err := m.get(id)
	if err != nil {
		return err
	}
	s.mu.Lock()
	f(&s.info)
	s.mu.Unlock()
	m.changed()
	return nil
}

func (m *Manager) changed() {
	if m.cb.OnChanged != nil {
		m.cb.OnChanged()
	}
}

func (s *session) snapshot() Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.info
}

func shellName(path string) string {
	for i := len(path) - 1; i >= 0; i-- {
		if path[i] == '/' || path[i] == '\\' {
			return path[i+1:]
		}
	}
	return path
}
