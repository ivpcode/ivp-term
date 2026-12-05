package daemon

// ring keeps the most recent bytes written to it (after ivt's ring buffer).
type ring struct {
	buf  []byte
	pos  int
	full bool
}

func newRing(size int) *ring { return &ring{buf: make([]byte, size)} }

// Write appends p, discarding the oldest bytes once the buffer is full.
func (r *ring) Write(p []byte) {
	size := len(r.buf)
	if len(p) >= size {
		copy(r.buf, p[len(p)-size:])
		r.pos, r.full = 0, true
		return
	}
	n := copy(r.buf[r.pos:], p)
	if n < len(p) {
		copy(r.buf, p[n:])
		r.full = true
	}
	r.pos = (r.pos + len(p)) % size
	if r.pos == 0 {
		r.full = true
	}
}

// Bytes returns the contents oldest-first. Once the buffer has wrapped, the
// partial first line is dropped so the replay never starts inside an escape
// sequence or a multi-byte character.
func (r *ring) Bytes() []byte {
	if !r.full {
		return append([]byte(nil), r.buf[:r.pos]...)
	}
	out := make([]byte, 0, len(r.buf))
	out = append(out, r.buf[r.pos:]...)
	out = append(out, r.buf[:r.pos]...)
	for i, b := range out {
		if b == '\n' {
			return out[i+1:]
		}
	}
	return out
}
