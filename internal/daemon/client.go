package daemon

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sync"

	"github.com/ivpcode/ivp-term/internal/ipc"
	"github.com/ivpcode/ivp-term/internal/session"
)

// Dialer opens a new connection to the daemon.
type Dialer func() (net.Conn, error)

// Client is a control connection: requests, replies and session-list events.
type Client struct {
	dial    Dialer
	name    string // "gui" or "cli"
	conn    *ipc.Conn
	raw     net.Conn
	Version string // daemon build

	mu      sync.Mutex
	seq     int
	pending map[int]chan ipc.Response
	closed  bool
	err     error
}

// Connect opens a control connection. onList, if set, receives every session-list
// update; onClose is called once if the connection drops.
func Connect(dial Dialer, name string, onList func([]session.Info), onClose func(error)) (*Client, error) {
	raw, err := dial()
	if err != nil {
		return nil, err
	}
	conn := ipc.NewConn(raw)
	if err := conn.SendJSON(ipc.KindHello, ipc.Hello{Mode: "control", Protocol: ipc.Version, Client: name}); err != nil {
		raw.Close()
		return nil, err
	}
	resp, err := readResp(conn)
	if err != nil {
		raw.Close()
		return nil, err
	}
	c := &Client{dial: dial, name: name, conn: conn, raw: raw, Version: resp.Version, pending: map[int]chan ipc.Response{}}
	go c.readLoop(onList, onClose)
	return c, nil
}

func readResp(conn *ipc.Conn) (ipc.Response, error) {
	kind, payload, err := conn.Recv()
	if err != nil {
		return ipc.Response{}, err
	}
	if kind != ipc.KindResp {
		return ipc.Response{}, fmt.Errorf("unexpected frame %d", kind)
	}
	var resp ipc.Response
	if err := json.Unmarshal(payload, &resp); err != nil {
		return ipc.Response{}, err
	}
	if resp.Error != "" {
		return resp, errors.New(resp.Error)
	}
	return resp, nil
}

func (c *Client) readLoop(onList func([]session.Info), onClose func(error)) {
	var err error
	for {
		var kind ipc.Kind
		var payload []byte
		kind, payload, err = c.conn.Recv()
		if err != nil {
			break
		}
		switch kind {
		case ipc.KindResp:
			var resp ipc.Response
			if json.Unmarshal(payload, &resp) == nil {
				c.mu.Lock()
				ch := c.pending[resp.Seq]
				delete(c.pending, resp.Seq)
				c.mu.Unlock()
				if ch != nil {
					ch <- resp
				}
			}
		case ipc.KindEvent:
			var ev ipc.Event
			if onList != nil && json.Unmarshal(payload, &ev) == nil && ev.Event == "sessions" {
				var list []session.Info
				if json.Unmarshal(ev.List, &list) == nil {
					onList(list)
				}
			}
		}
	}
	c.mu.Lock()
	c.closed, c.err = true, err
	for seq, ch := range c.pending {
		close(ch)
		delete(c.pending, seq)
	}
	c.mu.Unlock()
	if onClose != nil {
		onClose(err)
	}
}

// Close ends the control connection.
func (c *Client) Close() error { return c.raw.Close() }

// Do sends a request and waits for its reply.
func (c *Client) Do(req ipc.Request) (ipc.Response, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return ipc.Response{}, errors.New("daemon connection closed")
	}
	c.seq++
	req.Seq = c.seq
	ch := make(chan ipc.Response, 1)
	c.pending[req.Seq] = ch
	c.mu.Unlock()
	if err := c.conn.SendJSON(ipc.KindReq, req); err != nil {
		return ipc.Response{}, err
	}
	resp, ok := <-ch
	if !ok {
		return ipc.Response{}, errors.New("daemon connection closed")
	}
	if resp.Error != "" {
		return resp, errors.New(resp.Error)
	}
	return resp, nil
}

// List returns every session.
func (c *Client) List() ([]session.Info, error) {
	resp, err := c.Do(ipc.Request{Op: "list"})
	if err != nil {
		return nil, err
	}
	var list []session.Info
	err = json.Unmarshal(resp.List, &list)
	return list, err
}

// Session sends a request that answers with one session.
func (c *Client) Session(req ipc.Request) (session.Info, error) {
	resp, err := c.Do(req)
	if err != nil {
		return session.Info{}, err
	}
	var info session.Info
	err = json.Unmarshal(resp.Session, &info)
	return info, err
}

// Stream is an attachment to one session.
type Stream struct {
	conn *ipc.Conn
	raw  net.Conn
	Info session.Info
	once sync.Once
}

// Attach connects to a session (by id or name). onData receives its output,
// starting with the replay of recent output; onEnd is called once when the
// stream ends, with exited=true and the code if the session's process exited.
func Attach(dial Dialer, client, id string, cols, rows int, onData func([]byte), onEnd func(exited bool, code int)) (*Stream, error) {
	raw, err := dial()
	if err != nil {
		return nil, err
	}
	conn := ipc.NewConn(raw)
	if err := conn.SendJSON(ipc.KindHello, ipc.Hello{Mode: "attach", Protocol: ipc.Version, Client: client, ID: id, Cols: cols, Rows: rows}); err != nil {
		raw.Close()
		return nil, err
	}
	resp, err := readResp(conn)
	if err != nil {
		raw.Close()
		return nil, err
	}
	s := &Stream{conn: conn, raw: raw}
	if err := json.Unmarshal(resp.Session, &s.Info); err != nil {
		raw.Close()
		return nil, err
	}
	go func() {
		exited, code := false, 0
		for {
			kind, payload, err := conn.Recv()
			if err != nil {
				break
			}
			if kind == ipc.KindOutput {
				onData(payload)
			} else if kind == ipc.KindExit {
				var e ipc.Exit
				_ = json.Unmarshal(payload, &e)
				exited, code = true, e.Code
				break
			}
		}
		raw.Close()
		if onEnd != nil {
			onEnd(exited, code)
		}
	}()
	return s, nil
}

// Write sends input to the session.
func (s *Stream) Write(p []byte) error { return s.conn.Send(ipc.KindInput, p) }

// Resize tells the daemon this client's terminal size.
func (s *Stream) Resize(cols, rows int) error { return s.conn.SendResize(cols, rows) }

// Detach ends the attachment; the session keeps running.
func (s *Stream) Detach() {
	s.once.Do(func() {
		_ = s.conn.Send(ipc.KindDetach, nil)
		_ = s.raw.Close()
	})
}
