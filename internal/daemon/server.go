// Package daemon keeps terminal sessions alive independently of any window.
//
// The server owns every shell (through session.Manager) and keeps the most
// recent output of each in a ring buffer. Clients — the ivpterm GUI and the
// `ivpt` command line, possibly over SSH — attach to a session to see its
// output (the buffer is replayed first) and type into it, then detach; the
// shell keeps running until it exits or a client kills it.
package daemon

import (
	"encoding/json"
	"errors"
	"net"
	"sync"
	"time"

	"github.com/ivpcode/ivp-term/internal/ipc"
	"github.com/ivpcode/ivp-term/internal/session"
)

// replaySize is how much recent output is kept per session for reattaching.
const replaySize = 1 << 20

// Server is the session daemon.
type Server struct {
	version string
	mgr     *session.Manager

	mu       sync.Mutex
	rings    map[string]*ring
	attached map[string]map[*attachment]struct{}
	controls map[*ipc.Conn]struct{}
	changed  chan struct{}
	empty    chan struct{} // signalled when no session and no client is left
	quit     chan struct{} // closed by a "shutdown" request
	quitOnce sync.Once
}

type attachment struct {
	conn   *ipc.Conn
	raw    net.Conn
	client string
	cols   int
	rows   int
	active time.Time
	done   chan struct{}
	once   sync.Once

	// Output waiting to be sent. Small chunks (a TUI redrawing over ssh writes
	// thousands) are merged, so only a client that is really stuck, with
	// maxBacklog bytes queued, gets dropped.
	qmu     sync.Mutex
	pending []byte
	sending bool
	wake    chan struct{}
}

const (
	maxBacklog = 8 << 20
	maxFrame   = 256 << 10
)

// push queues output for the client; false means it is too far behind.
func (a *attachment) push(b []byte) bool {
	a.qmu.Lock()
	if len(a.pending)+len(b) > maxBacklog {
		a.qmu.Unlock()
		return false
	}
	a.pending = append(a.pending, b...)
	a.qmu.Unlock()
	select {
	case a.wake <- struct{}{}:
	default:
	}
	return true
}

// take hands the writer everything queued so far.
func (a *attachment) take() []byte {
	a.qmu.Lock()
	defer a.qmu.Unlock()
	b := a.pending
	a.pending = nil
	a.sending = len(b) > 0
	return b
}

func (a *attachment) idle() bool {
	a.qmu.Lock()
	defer a.qmu.Unlock()
	return len(a.pending) == 0 && !a.sending
}

func (a *attachment) close() {
	a.once.Do(func() {
		close(a.done)
		_ = a.raw.Close()
	})
}

// NewServer creates a daemon whose shells report version in $TERM_PROGRAM_VERSION.
func NewServer(version string) *Server {
	s := &Server{
		version:  version,
		rings:    map[string]*ring{},
		attached: map[string]map[*attachment]struct{}{},
		controls: map[*ipc.Conn]struct{}{},
		changed:  make(chan struct{}, 1),
		empty:    make(chan struct{}, 1),
		quit:     make(chan struct{}),
	}
	s.mgr = session.NewManager(version, session.Callbacks{
		OnData:    s.onData,
		OnExit:    s.onExit,
		OnChanged: s.notifyChanged,
	})
	go s.broadcastLoop()
	return s
}

// Quit is closed when a client asks the daemon to stop.
func (s *Server) Quit() <-chan struct{} { return s.quit }

// Empty is signalled whenever the daemon has no session and no client.
func (s *Server) Empty() <-chan struct{} { return s.empty }

// Shutdown kills every session.
func (s *Server) Shutdown() { s.mgr.Shutdown() }

// Serve accepts clients until the listener is closed.
func (s *Server) Serve(l net.Listener) error {
	for {
		c, err := l.Accept()
		if err != nil {
			return err
		}
		go s.Handle(c)
	}
}

// Handle serves one client connection.
func (s *Server) Handle(raw net.Conn) {
	defer raw.Close()
	conn := ipc.NewConn(raw)
	kind, payload, err := conn.Recv()
	if err != nil || kind != ipc.KindHello {
		return
	}
	var hello ipc.Hello
	if json.Unmarshal(payload, &hello) != nil {
		return
	}
	if hello.Protocol != ipc.Version {
		_ = conn.SendJSON(ipc.KindResp, ipc.Response{Error: "protocol mismatch: restart the ivpterm daemon (ivpt kill-server)", Version: s.version})
		return
	}
	switch hello.Mode {
	case "control":
		s.serveControl(conn)
	case "attach":
		s.serveAttach(conn, raw, hello)
	}
	s.checkEmpty()
}

// ---------------------------------------------------------------- control

func (s *Server) serveControl(conn *ipc.Conn) {
	s.mu.Lock()
	s.controls[conn] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.controls, conn)
		s.mu.Unlock()
	}()
	_ = conn.SendJSON(ipc.KindResp, ipc.Response{Version: s.version})

	for {
		kind, payload, err := conn.Recv()
		if err != nil {
			return
		}
		if kind != ipc.KindReq {
			continue
		}
		var req ipc.Request
		if json.Unmarshal(payload, &req) != nil {
			continue
		}
		resp := s.handle(req)
		resp.Seq = req.Seq
		if conn.SendJSON(ipc.KindResp, resp) != nil {
			return
		}
	}
}

func (s *Server) handle(req ipc.Request) ipc.Response {
	var (
		info session.Info
		err  error
	)
	switch req.Op {
	case "shutdown":
		s.quitOnce.Do(func() { close(s.quit) })
		return ipc.Response{}
	case "list":
		list, _ := json.Marshal(s.List())
		return ipc.Response{List: list}
	case "create":
		info, err = s.mgr.Create(session.Options{Cwd: req.Cwd, Cmd: req.Cmd, Cols: req.Cols, Rows: req.Rows})
		if err == nil {
			if req.Name != "" {
				_ = s.mgr.Rename(info.ID, req.Name)
				info.Name = req.Name
			}
		}
	case "kill":
		if info, err = s.mgr.Find(req.ID); err == nil {
			err = s.mgr.Close(info.ID)
			s.dropSession(info.ID, -1)
		}
	case "rename":
		if info, err = s.mgr.Find(req.ID); err == nil {
			err = s.mgr.Rename(info.ID, req.Name)
		}
	case "title":
		err = s.mgr.SetTitle(req.ID, req.Title)
	case "cwd":
		err = s.mgr.SetCwd(req.ID, req.Cwd)
	case "colors":
		err = s.mgr.SetColors(req.ID, session.Colors{Fg: req.Fg, Bg: req.Bg})
	default:
		err = errors.New("unknown request " + req.Op)
	}
	if err != nil {
		return ipc.Response{Error: err.Error()}
	}
	raw, _ := json.Marshal(s.withClients(info))
	return ipc.Response{Session: raw}
}

// List returns every session with the clients attached to it.
func (s *Server) List() []session.Info {
	list := s.mgr.List()
	for i := range list {
		list[i] = s.withClients(list[i])
	}
	return list
}

func (s *Server) withClients(info session.Info) session.Info {
	s.mu.Lock()
	defer s.mu.Unlock()
	info.Clients = []string{}
	for a := range s.attached[info.ID] {
		info.Clients = append(info.Clients, a.client)
	}
	return info
}

func (s *Server) notifyChanged() {
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

// broadcastLoop pushes the session list to control clients, coalescing bursts.
func (s *Server) broadcastLoop() {
	for range s.changed {
		time.Sleep(30 * time.Millisecond)
		list, _ := json.Marshal(s.List())
		s.mu.Lock()
		conns := make([]*ipc.Conn, 0, len(s.controls))
		for c := range s.controls {
			conns = append(conns, c)
		}
		s.mu.Unlock()
		for _, c := range conns {
			_ = c.SendJSON(ipc.KindEvent, ipc.Event{Event: "sessions", List: list})
		}
		s.checkEmpty()
	}
}

func (s *Server) checkEmpty() {
	s.mu.Lock()
	clients := len(s.controls)
	for _, set := range s.attached {
		clients += len(set)
	}
	s.mu.Unlock()
	if clients == 0 && len(s.mgr.List()) == 0 {
		select {
		case s.empty <- struct{}{}:
		default:
		}
	}
}

// ---------------------------------------------------------------- attach

func (s *Server) serveAttach(conn *ipc.Conn, raw net.Conn, hello ipc.Hello) {
	info, err := s.mgr.Find(hello.ID)
	if err != nil {
		_ = conn.SendJSON(ipc.KindResp, ipc.Response{Error: "no session " + hello.ID})
		return
	}
	a := &attachment{
		conn: conn, raw: raw, client: hello.Client,
		cols: hello.Cols, rows: hello.Rows, active: time.Now(),
		done: make(chan struct{}), wake: make(chan struct{}, 1),
	}
	if a.client == "" {
		a.client = "cli"
	}

	// Register and snapshot the buffer atomically, so no output is lost or doubled.
	s.mu.Lock()
	var replay []byte
	if r := s.rings[info.ID]; r != nil {
		replay = r.Bytes()
	}
	if s.attached[info.ID] == nil {
		s.attached[info.ID] = map[*attachment]struct{}{}
	}
	s.attached[info.ID][a] = struct{}{}
	s.mu.Unlock()
	s.notifyChanged()

	defer func() {
		a.close()
		s.mu.Lock()
		delete(s.attached[info.ID], a)
		s.mu.Unlock()
		s.applySize(info.ID)
		s.notifyChanged()
	}()

	rawInfo, _ := json.Marshal(s.withClients(info))
	if conn.SendJSON(ipc.KindResp, ipc.Response{Session: rawInfo, Version: s.version}) != nil {
		return
	}
	if len(replay) > 0 {
		_ = conn.Send(ipc.KindOutput, replay)
	}
	go s.writer(a)
	s.redraw(info.ID, a.cols, a.rows)

	for {
		kind, payload, err := conn.Recv()
		if err != nil {
			return
		}
		switch kind {
		case ipc.KindInput:
			a.active = time.Now()
			_ = s.mgr.Write(info.ID, payload)
		case ipc.KindResize:
			if c, r, ok := ipc.ParseResize(payload); ok && c > 0 && r > 0 {
				s.mu.Lock()
				a.cols, a.rows, a.active = c, r, time.Now()
				s.mu.Unlock()
				_ = s.mgr.Resize(info.ID, c, r)
			}
		case ipc.KindDetach:
			return
		}
	}
}

// writer forwards output to one client in as few frames as possible; a client
// that falls maxBacklog behind is dropped instead of slowing the shell down for
// everybody else (it can reattach and get the replay).
func (s *Server) writer(a *attachment) {
	for {
		select {
		case <-a.done:
			return
		case <-a.wake:
			b := a.take()
			for len(b) > 0 {
				n := min(len(b), maxFrame)
				if a.conn.Send(ipc.KindOutput, b[:n]) != nil {
					a.close()
					return
				}
				b = b[n:]
			}
			a.qmu.Lock()
			a.sending = false
			a.qmu.Unlock()
		}
	}
}

// redraw sizes the pty for the client that just attached and nudges full-screen
// programs into repainting, since the replayed bytes may not rebuild their screen.
func (s *Server) redraw(id string, cols, rows int) {
	if cols <= 0 || rows <= 0 {
		return
	}
	_ = s.mgr.Resize(id, cols, rows+1)
	time.AfterFunc(60*time.Millisecond, func() { _ = s.mgr.Resize(id, cols, rows) })
}

// applySize gives the pty the size of the most recently active remaining client.
func (s *Server) applySize(id string) {
	s.mu.Lock()
	var best *attachment
	for a := range s.attached[id] {
		if best == nil || a.active.After(best.active) {
			best = a
		}
	}
	s.mu.Unlock()
	if best != nil && best.cols > 0 && best.rows > 0 {
		_ = s.mgr.Resize(id, best.cols, best.rows)
	}
}

func (s *Server) onData(id string, data []byte) {
	s.mu.Lock()
	r := s.rings[id]
	if r == nil {
		r = newRing(replaySize)
		s.rings[id] = r
	}
	r.Write(data)
	for a := range s.attached[id] {
		if !a.push(data) {
			a.close() // stuck: it can reattach and replay
		}
	}
	s.mu.Unlock()
}

func (s *Server) onExit(id string, code int) {
	s.dropSession(id, code)
	_ = s.mgr.Close(id)
}

// dropSession ends every attachment of a session (telling clients the exit code
// unless it was killed, code < 0) and forgets its buffer.
func (s *Server) dropSession(id string, code int) {
	s.mu.Lock()
	clients := s.attached[id]
	delete(s.attached, id)
	delete(s.rings, id)
	s.mu.Unlock()
	for a := range clients {
		// Let queued output reach the client before the exit notice.
		deadline := time.After(500 * time.Millisecond)
	drain:
		for !a.idle() {
			select {
			case <-deadline:
				break drain
			case <-time.After(5 * time.Millisecond):
			}
		}
		_ = a.conn.SendJSON(ipc.KindExit, ipc.Exit{Code: code})
		a.close()
	}
	s.notifyChanged()
}

func (s *Server) clientCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := len(s.controls)
	for _, set := range s.attached {
		n += len(set)
	}
	return n
}
