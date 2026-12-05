package main

import (
	"encoding/base64"
	"log"
	"sync"
	"time"

	"github.com/ivpcode/ivp-term/internal/daemon"
	"github.com/ivpcode/ivp-term/internal/ipc"
	"github.com/ivpcode/ivp-term/internal/session"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Event names shared with the frontend (see frontend/src/types.ts).
const (
	EventData            = "pty:data"         // {id, data(base64)}
	EventExit            = "pty:exit"         // {id, code}
	EventSessionsChanged = "sessions:changed" // []session.Info
	EventFocusSession    = "session:focus"    // {window, id}
	EventMenuAction      = "menu:action"      // {window, action}
	EventReset           = "pty:reset"        // {id}: clear the terminal, a replay follows
)

// DataEvent carries a chunk of PTY output.
type DataEvent struct {
	ID   string `json:"id"`
	Data string `json:"data"` // base64: raw bytes may split UTF-8 sequences
}

// ExitEvent is emitted when a session ends: its shell exited (code) or it was
// closed from somewhere else (code -1).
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
//
// The shells live in the ivpterm daemon, not in this process: windows attach to
// sessions and detach from them. Closing a window or quitting the app detaches,
// so the sessions keep running and are shown again when the app reopens; they
// can also be reached from a terminal with `ivpt a`, e.g. over SSH.
type TerminalService struct {
	app *App

	mu      sync.Mutex
	ctl     *daemon.Client
	streams map[string]*attached // session id → this app's attachment
	list    []session.Info       // latest list from the daemon
}

type attached struct {
	stream     *daemon.Stream
	window     string
	cols, rows int
}

func newTerminalService(app *App) *TerminalService {
	daemon.SetVersion(Version)
	return &TerminalService{app: app, streams: map[string]*attached{}}
}

// control returns the control connection, connecting (and starting the daemon) if needed.
func (t *TerminalService) control() (*daemon.Client, error) {
	t.mu.Lock()
	ctl := t.ctl
	t.mu.Unlock()
	if ctl != nil {
		return ctl, nil
	}
	ctl, err := daemon.Connect(daemon.DialOrStart, "gui", t.onList, t.onControlLost)
	if err != nil {
		return nil, err
	}
	if ctl.Version != Version {
		log.Printf("ivpterm: daemon %s, app %s (run `ivpt kill-server` with no sessions open to update it)", ctl.Version, Version)
	}
	t.mu.Lock()
	if t.ctl != nil { // lost a race with another caller
		t.mu.Unlock()
		ctl.Close()
		return t.ctl, nil
	}
	t.ctl = ctl
	t.mu.Unlock()
	if list, err := ctl.List(); err == nil {
		t.onList(list)
	}
	return ctl, nil
}

func (t *TerminalService) onList(list []session.Info) {
	t.mu.Lock()
	t.list = list
	t.mu.Unlock()
	t.app.emit(EventSessionsChanged, t.List())
}

func (t *TerminalService) onControlLost(error) {
	t.mu.Lock()
	t.ctl = nil
	t.mu.Unlock()
	// Reconnect in the background so the sidebar stays current.
	go func() {
		for i := 0; i < 20; i++ {
			time.Sleep(500 * time.Millisecond)
			if _, err := t.control(); err == nil {
				return
			}
		}
	}()
}

func (t *TerminalService) request(req ipc.Request) (session.Info, error) {
	ctl, err := t.control()
	if err != nil {
		return session.Info{}, err
	}
	return ctl.Session(req)
}

// Create starts a new session and attaches it to the window. An empty cwd means $HOME.
func (t *TerminalService) Create(window, cwd string, cols, rows int) (session.Info, error) {
	info, err := t.request(ipc.Request{Op: "create", Cwd: cwd, Cols: cols, Rows: rows})
	if err != nil {
		return session.Info{}, err
	}
	return t.Attach(window, info.ID, cols, rows)
}

// Attach shows a running session in the window; its recent output is replayed first.
func (t *TerminalService) Attach(window, id string, cols, rows int) (session.Info, error) {
	if _, err := t.control(); err != nil {
		return session.Info{}, err
	}
	t.mu.Lock()
	if old := t.streams[id]; old != nil {
		old.window = window // already attached here: just move it
		t.mu.Unlock()
		return t.decorate(old.stream.Info), nil
	}
	t.mu.Unlock()

	a, err := t.attach(window, id, cols, rows)
	if err != nil {
		return session.Info{}, err
	}
	t.app.emit(EventSessionsChanged, t.List())
	return t.decorate(a.stream.Info), nil
}

func (t *TerminalService) attach(window, id string, cols, rows int) (*attached, error) {
	a := &attached{window: window, cols: cols, rows: rows}
	stream, err := daemon.Attach(daemon.DialOrStart, "gui", id, cols, rows,
		func(b []byte) {
			t.app.emit(EventData, DataEvent{ID: id, Data: base64.StdEncoding.EncodeToString(b)})
		},
		func(exited bool, code int) {
			t.mu.Lock()
			mine := t.streams[id] == a
			if mine {
				delete(t.streams, id)
			}
			t.mu.Unlock()
			switch {
			case !mine:
			case exited:
				t.app.emit(EventExit, ExitEvent{ID: id, Code: code})
			default:
				// Dropped (the app fell too far behind, or the daemon restarted):
				// attach again rather than leave a frozen terminal.
				go t.reattach(a, id)
			}
			t.app.emit(EventSessionsChanged, t.List())
		})
	if err != nil {
		return nil, err
	}
	a.stream = stream
	t.mu.Lock()
	t.streams[id] = a
	t.mu.Unlock()
	return a, nil
}

func (t *TerminalService) reattach(old *attached, id string) {
	for i := 0; i < 10; i++ {
		time.Sleep(time.Duration(100*(i+1)) * time.Millisecond)
		t.mu.Lock()
		taken := t.streams[id] != nil
		t.mu.Unlock()
		if taken {
			return
		}
		t.app.emit(EventReset, TargetEvent{ID: id})
		if _, err := t.attach(old.window, id, old.cols, old.rows); err == nil {
			t.app.emit(EventSessionsChanged, t.List())
			return
		}
		if ctl, err := t.control(); err == nil {
			if list, err := ctl.List(); err == nil && !contains(list, id) {
				t.app.emit(EventExit, ExitEvent{ID: id, Code: -1}) // it ended meanwhile
				return
			}
		}
	}
	t.app.emit(EventExit, ExitEvent{ID: id, Code: -1})
}

func contains(list []session.Info, id string) bool {
	for _, s := range list {
		if s.ID == id {
			return true
		}
	}
	return false
}

// ClaimRunning hands the sessions that are running but shown nowhere to a
// window that opens while the app shows no session (the app was just started,
// or every window was closed), so they come back as tabs.
func (t *TerminalService) ClaimRunning(window string) []session.Info {
	if _, err := t.control(); err != nil {
		return nil
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if len(t.streams) > 0 {
		return []session.Info{}
	}
	out := []session.Info{}
	for _, s := range t.list {
		if t.streams[s.ID] == nil && s.Running {
			out = append(out, s)
		}
	}
	return out
}

// Detach removes a session from this app; it keeps running in the background.
func (t *TerminalService) Detach(id string) {
	t.mu.Lock()
	a := t.streams[id]
	delete(t.streams, id)
	t.mu.Unlock()
	if a != nil {
		a.stream.Detach()
	}
	t.app.emit(EventSessionsChanged, t.List())
}

// DetachWindow detaches every session shown in a window (the window is closing).
func (t *TerminalService) DetachWindow(window string) {
	t.mu.Lock()
	var ids []string
	for id, a := range t.streams {
		if a.window == window {
			ids = append(ids, id)
		}
	}
	t.mu.Unlock()
	for _, id := range ids {
		t.Detach(id)
	}
}

func (t *TerminalService) stream(id string) *daemon.Stream {
	t.mu.Lock()
	defer t.mu.Unlock()
	if a := t.streams[id]; a != nil {
		return a.stream
	}
	return nil
}

// Write sends keyboard input to a session.
func (t *TerminalService) Write(id, data string) error {
	if s := t.stream(id); s != nil {
		return s.Write([]byte(data))
	}
	return session.ErrNotFound
}

// Resize updates the size of the session's terminal.
func (t *TerminalService) Resize(id string, cols, rows int) error {
	t.mu.Lock()
	a := t.streams[id]
	if a != nil {
		a.cols, a.rows = cols, rows
	}
	t.mu.Unlock()
	if a != nil {
		return a.stream.Resize(cols, rows)
	}
	return nil
}

// Close ends a session for good: its shell and everything running in it.
func (t *TerminalService) Close(id string) error {
	t.Detach(id)
	_, err := t.request(ipc.Request{Op: "kill", ID: id})
	return err
}

// SetTitle stores the title the shell reported via OSC 0/2.
func (t *TerminalService) SetTitle(id, title string) error {
	_, err := t.request(ipc.Request{Op: "title", ID: id, Title: title})
	return err
}

// SetCwd stores the working directory the shell reported via OSC 7.
func (t *TerminalService) SetCwd(id, cwd string) error {
	_, err := t.request(ipc.Request{Op: "cwd", ID: id, Cwd: cwd})
	return err
}

// Rename gives a session a user-defined name ("" restores Term-N).
func (t *TerminalService) Rename(id, name string) error {
	_, err := t.request(ipc.Request{Op: "rename", ID: id, Name: name})
	return err
}

// SetColors stores the session's own colours, so they come back on reattach.
func (t *TerminalService) SetColors(id, fg, bg string) error {
	_, err := t.request(ipc.Request{Op: "colors", ID: id, Fg: fg, Bg: bg})
	return err
}

// List returns every session; Window is the app window showing it, "" if none.
func (t *TerminalService) List() []session.Info {
	t.mu.Lock()
	list := append([]session.Info(nil), t.list...)
	t.mu.Unlock()
	for i := range list {
		list[i] = t.decorate(list[i])
	}
	return list
}

func (t *TerminalService) decorate(info session.Info) session.Info {
	t.mu.Lock()
	defer t.mu.Unlock()
	info.Window = ""
	if a := t.streams[info.ID]; a != nil {
		info.Window = a.window
	}
	if info.Clients == nil {
		info.Clients = []string{}
	}
	return info
}

// Persistent reports whether sessions keep running after the app quits.
func (t *TerminalService) Persistent() bool {
	return daemon.Persistent
}

// Focus brings the window showing a session to the front and selects the session.
func (t *TerminalService) Focus(id string) error {
	info := t.decorate(session.Info{ID: id})
	if info.Window == "" {
		return session.ErrNotFound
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

// ServiceShutdown is called by Wails when the app quits: detach, never kill.
func (t *TerminalService) ServiceShutdown() error {
	t.mu.Lock()
	streams := t.streams
	t.streams = map[string]*attached{}
	ctl := t.ctl
	t.mu.Unlock()
	for _, a := range streams {
		a.stream.Detach()
	}
	if ctl != nil {
		ctl.Close()
	}
	return nil
}

var _ application.ServiceShutdown = (*TerminalService)(nil)
