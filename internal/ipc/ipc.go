// Package ipc is the wire protocol between the ivpterm session daemon and its
// clients (the GUI and the `ivpt` command line). The design follows ivt
// (github.com/ivpcode/tmr): binary frames over a unix socket,
//
//	[1 byte kind][4 bytes big-endian payload length][payload]
//
// with terminal bytes carried raw (no JSON, no base64) and JSON used only for
// control messages.
//
// A connection starts with a Hello frame and is then either a control
// connection (requests, replies and session-list events) or an attach stream
// bound to one session (input, output, resize, detach, exit).
package ipc

import (
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"sync"
)

// Version is bumped when the protocol changes incompatibly.
const Version = 1

const maxFrame = 16 << 20

// Kind identifies a frame.
type Kind byte

const (
	KindHello  Kind = iota + 1 // client → server, JSON Hello
	KindReq                    // client → server, JSON Request (control)
	KindResp                   // server → client, JSON Response (control and hello)
	KindEvent                  // server → client, JSON Event (control)
	KindInput                  // client → server, raw bytes for the pty (attach)
	KindOutput                 // server → client, raw pty output (attach)
	KindResize                 // client → server, cols/rows uint16 (attach)
	KindDetach                 // client → server, end the attach (attach)
	KindExit                   // server → client, JSON Exit (attach)
)

// Hello opens a connection.
type Hello struct {
	Mode     string `json:"mode"`             // "control" or "attach"
	Protocol int    `json:"protocol"`         // ipc.Version
	Client   string `json:"client,omitempty"` // "gui" or "cli": shown in session lists
	ID       string `json:"id,omitempty"`     // attach: session id or name
	Cols     int    `json:"cols,omitempty"`
	Rows     int    `json:"rows,omitempty"`
}

// Request is a control command.
type Request struct {
	Seq   int    `json:"seq"`
	Op    string `json:"op"` // list, create, kill, rename, title, cwd, colors
	ID    string `json:"id,omitempty"`
	Name  string `json:"name,omitempty"`
	Cwd   string `json:"cwd,omitempty"`
	Cmd   string `json:"cmd,omitempty"` // create: run this command instead of a plain shell
	Title string `json:"title,omitempty"`
	Fg    string `json:"fg,omitempty"`
	Bg    string `json:"bg,omitempty"`
	Cols  int    `json:"cols,omitempty"`
	Rows  int    `json:"rows,omitempty"`
}

// Response answers a Hello or a Request.
type Response struct {
	Seq     int             `json:"seq"`
	Error   string          `json:"error,omitempty"`
	Version string          `json:"version,omitempty"` // daemon build
	Session json.RawMessage `json:"session,omitempty"`
	List    json.RawMessage `json:"list,omitempty"`
}

// Event is pushed on control connections.
type Event struct {
	Event string          `json:"event"` // "sessions"
	List  json.RawMessage `json:"list,omitempty"`
}

// Exit ends an attach stream because the session's process terminated.
type Exit struct {
	Code int `json:"code"`
}

// Conn wraps a stream with frame encoding; writes are safe from several goroutines.
type Conn struct {
	rw io.ReadWriter
	mu sync.Mutex
}

// NewConn wraps rw.
func NewConn(rw io.ReadWriter) *Conn { return &Conn{rw: rw} }

// Send writes one frame with a single Write call.
func (c *Conn) Send(kind Kind, payload []byte) error {
	if len(payload) > maxFrame {
		return fmt.Errorf("frame too large: %d bytes", len(payload))
	}
	buf := make([]byte, 5+len(payload))
	buf[0] = byte(kind)
	binary.BigEndian.PutUint32(buf[1:5], uint32(len(payload)))
	copy(buf[5:], payload)
	c.mu.Lock()
	defer c.mu.Unlock()
	_, err := c.rw.Write(buf)
	return err
}

// SendJSON writes v as the JSON payload of a frame.
func (c *Conn) SendJSON(kind Kind, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.Send(kind, b)
}

// SendResize writes a resize frame.
func (c *Conn) SendResize(cols, rows int) error {
	var p [4]byte
	binary.BigEndian.PutUint16(p[0:2], uint16(clamp(cols)))
	binary.BigEndian.PutUint16(p[2:4], uint16(clamp(rows)))
	return c.Send(KindResize, p[:])
}

// Recv reads one frame. It is not safe for concurrent use.
func (c *Conn) Recv() (Kind, []byte, error) {
	var hdr [5]byte
	if _, err := io.ReadFull(c.rw, hdr[:]); err != nil {
		return 0, nil, err
	}
	n := binary.BigEndian.Uint32(hdr[1:5])
	if n > maxFrame {
		return 0, nil, fmt.Errorf("frame too large: %d bytes", n)
	}
	payload := make([]byte, n)
	if _, err := io.ReadFull(c.rw, payload); err != nil {
		return 0, nil, err
	}
	return Kind(hdr[0]), payload, nil
}

// ParseResize decodes a resize payload.
func ParseResize(p []byte) (cols, rows int, ok bool) {
	if len(p) != 4 {
		return 0, 0, false
	}
	return int(binary.BigEndian.Uint16(p[0:2])), int(binary.BigEndian.Uint16(p[2:4])), true
}

func clamp(v int) int {
	if v < 0 {
		return 0
	}
	if v > 0xffff {
		return 0xffff
	}
	return v
}
