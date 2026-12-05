package daemon

import (
	"bytes"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ivpcode/ivp-term/internal/ipc"
)

type sink struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (s *sink) add(p []byte) { s.mu.Lock(); s.buf.Write(p); s.mu.Unlock() }
func (s *sink) has(sub string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return strings.Contains(s.buf.String(), sub)
}

func waitFor(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if ok() {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestSessionSurvivesDetach(t *testing.T) {
	t.Setenv("SHELL", "/bin/sh")
	srv := NewServer("test")
	defer srv.Shutdown()
	dial := func() (net.Conn, error) {
		a, b := net.Pipe()
		go srv.Handle(b)
		return a, nil
	}

	ctl, err := Connect(dial, "gui", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	info, err := ctl.Session(ipc.Request{Op: "create", Name: "work", Cols: 80, Rows: 24})
	if err != nil {
		t.Fatal(err)
	}

	// First client: type a command, see the output, detach.
	var first sink
	st, err := Attach(dial, "gui", "work", 80, 24, first.add, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Write([]byte("echo perch\\303\\250-$((40+2))\n"))
	waitFor(t, "first output", func() bool { return first.has("42") })
	st.Detach()

	// The session is still there with nobody attached.
	waitFor(t, "detached", func() bool {
		list, _ := ctl.List()
		return len(list) == 1 && len(list[0].Clients) == 0
	})

	// Second client (e.g. over SSH) by Term-N number: gets the replay, then live output.
	var second sink
	ended := make(chan int, 1)
	st2, err := Attach(dial, "cli", strings.TrimPrefix(info.Default, "Term-"), 100, 30, second.add, func(exited bool, code int) {
		if exited {
			ended <- code
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, "replay", func() bool { return second.has("42") })
	_ = st2.Write([]byte("exit 7\n"))
	select {
	case code := <-ended:
		if code != 7 {
			t.Fatalf("exit code %d, want 7", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no exit notice")
	}
	waitFor(t, "session removed", func() bool { list, _ := ctl.List(); return len(list) == 0 })
}
