package ipc

import (
	"bytes"
	"testing"
)

func TestRoundTrip(t *testing.T) {
	var buf bytes.Buffer
	c := NewConn(&buf)
	if err := c.Send(KindOutput, []byte("perchè ❯")); err != nil {
		t.Fatal(err)
	}
	if err := c.SendResize(120, 40); err != nil {
		t.Fatal(err)
	}
	if err := c.SendJSON(KindExit, Exit{Code: 3}); err != nil {
		t.Fatal(err)
	}

	k, p, err := c.Recv()
	if err != nil || k != KindOutput || string(p) != "perchè ❯" {
		t.Fatalf("output: %v %q %v", k, p, err)
	}
	k, p, err = c.Recv()
	cols, rows, ok := ParseResize(p)
	if err != nil || k != KindResize || !ok || cols != 120 || rows != 40 {
		t.Fatalf("resize: %v %d %d %v", k, cols, rows, err)
	}
	k, p, err = c.Recv()
	if err != nil || k != KindExit || string(p) != `{"code":3}` {
		t.Fatalf("exit: %v %s %v", k, p, err)
	}
}
