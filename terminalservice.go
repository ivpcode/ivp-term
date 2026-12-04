package main

import (
	"encoding/base64"

	"github.com/ivpcode/ivp-term/internal/session"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Event names shared with the frontend (see frontend/src/events.ts).
const (
	EventData            = "pty:data"         // {id, data(base64)}
	EventExit            = "pty:exit"         // {id, code}
	EventSessionsChanged = "sessions:changed" // []session.Info
	EventFocusSession    = "session:focus"    // {window, id}
	EventMenuAction      = "menu:action"      // {window, action}
)

// DataEvent carries a chunk of PTY output.
type DataEvent struct {
	ID   string `json:"id"`
	Data string `json:"data"` // base64: raw bytes may split UTF-8 sequences
}

// ExitEvent is emitted when a shell process terminates.
type ExitEvent struct {
	ID   string `json:"id"`
	Code int    `json:"code"`
}

// TargetEvent addresses a single window.
type TargetEvent struct {
	Window string `json:"window"`
	ID     string `json:"id,omitempty"`
	Action string `json:"action,omitempty"`
}

// TerminalService is the API the frontend uses to drive terminal sessions.
type TerminalService struct {
	app      *App
	sessions *session.Manager
}

func newTerminalService(app *App) *TerminalService {
	ts := &TerminalService{app: app}
	ts.sessions = session.NewManager(Version, session.Callbacks{
		OnData: func(id string, data []byte) {
			app.emit(EventData, DataEvent{ID: id, Data: base64.StdEncoding.EncodeToString(data)})
		},
		OnExit: func(id string, code int) {
			app.emit(EventExit, ExitEvent{ID: id, Code: code})
		},
		OnChanged: func() {
			app.emit(EventSessionsChanged, ts.sessions.List())
		},
	})
	return ts
}

// Create starts a new shell for the given window. An empty cwd means $HOME.
func (t *TerminalService) Create(window, cwd string, cols, rows int) (session.Info, error) {
	return t.sessions.Create(session.Options{Window: window, Cwd: cwd, Cols: cols, Rows: rows})
}

// Write sends keyboard input to a session.
func (t *TerminalService) Write(id, data string) error {
	return t.sessions.Write(id, []byte(data))
}

// Resize updates the PTY size of a session.
func (t *TerminalService) Resize(id string, cols, rows int) error {
	return t.sessions.Resize(id, cols, rows)
}

// Close kills a session.
func (t *TerminalService) Close(id string) error {
	return t.sessions.Close(id)
}

// SetTitle stores the title the shell reported via OSC 0/2.
func (t *TerminalService) SetTitle(id, title string) error {
	return t.sessions.SetTitle(id, title)
}

// SetCwd stores the working directory the shell reported via OSC 7.
func (t *TerminalService) SetCwd(id, cwd string) error {
	return t.sessions.SetCwd(id, cwd)
}

// Rename gives a session a user-defined name ("" restores the automatic title).
func (t *TerminalService) Rename(id, name string) error {
	return t.sessions.Rename(id, name)
}

// List returns all sessions across all windows.
func (t *TerminalService) List() []session.Info {
	return t.sessions.List()
}

// Focus brings the window owning a session to the front and selects the session.
func (t *TerminalService) Focus(id string) error {
	info, err := t.sessions.Get(id)
	if err != nil {
		return err
	}
	if w, ok := t.app.wails.Window.GetByName(info.Window); ok {
		w.Show()
		w.Focus()
	}
	t.app.emit(EventFocusSession, TargetEvent{Window: info.Window, ID: id})
	return nil
}

// NewWindow opens a new terminal window.
func (t *TerminalService) NewWindow() {
	t.app.NewWindow()
}

// Version returns the application version.
func (t *TerminalService) Version() string {
	return Version
}

// HomeDir returns the user's home directory (used to shorten paths in the UI).
func (t *TerminalService) HomeDir() string {
	return session.HomeDir()
}

// ServiceShutdown is called by Wails when the application quits.
func (t *TerminalService) ServiceShutdown() error {
	t.sessions.Shutdown()
	return nil
}

var _ application.ServiceShutdown = (*TerminalService)(nil)
