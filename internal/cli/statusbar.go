package cli

import (
	"bytes"
	"fmt"
	"os"
	"strings"
	"time"
	"unicode/utf8"
)

// The status bar shown while attached from a terminal, so it is always clear you
// are inside an ivpt session. The session gets one row less than the terminal; a
// scroll region (DECSTBM) keeps its output above the last row, where the bar is
// drawn: white on blue, "ivpt <version> │ <session> │ <host>" on the left, the
// detach key and the time on the right. Set IVPT_STATUS=off to hide it.

const (
	saveCursor    = "\x1b7"
	restoreCursor = "\x1b8"
	resetRegion   = "\x1b[r"
	// White on blue #1f6feb: a 256-colour fallback (indexes >= 16 are not remapped by
	// themes, unlike SGR 44), then truecolor for terminals that support it.
	barStyle = "\x1b[0;38;5;231;48;5;27m\x1b[38;2;255;255;255;48;2;31;111;235m"
)

type statusBar struct {
	on         bool
	cols, rows int // the real terminal; the session gets rows-1
	session    string
	host       string
}

func newStatusBar(session string) *statusBar {
	host, _ := os.Hostname()
	if i := strings.IndexByte(host, '.'); i > 0 {
		host = host[:i]
	}
	return &statusBar{on: os.Getenv("IVPT_STATUS") != "off", session: session, host: host}
}

// size records the terminal size and returns the size the session should get.
func (b *statusBar) size(cols, rows int) (int, int) {
	b.cols, b.rows = cols, rows
	if b.active() {
		return cols, rows - 1
	}
	return cols, rows
}

func (b *statusBar) active() bool { return b.on && b.rows >= 3 && b.cols >= 10 }

// setup confines scrolling above the bar and draws it, keeping the cursor where it was.
func (b *statusBar) setup() string {
	if !b.active() {
		return saveCursor + resetRegion + restoreCursor
	}
	return saveCursor + fmt.Sprintf("\x1b[1;%dr", b.rows-1) + restoreCursor + b.draw()
}

// draw paints the bar on the last row without moving the program's cursor.
func (b *statusBar) draw() string {
	if !b.active() {
		return ""
	}
	left := fmt.Sprintf(" ivpt %s │ %s", Version, b.session)
	if b.host != "" {
		left += " │ " + b.host
	}
	right := "Ctrl-\\ detach │ " + time.Now().Format("15:04") + " "
	lw, rw := utf8.RuneCountInString(left), utf8.RuneCountInString(right)
	if lw+rw+1 > b.cols { // narrow: keep what matters most
		right = ""
		rw = 0
		if lw > b.cols {
			left = string([]rune(left)[:b.cols])
			lw = b.cols
		}
	}
	return saveCursor + fmt.Sprintf("\x1b[%d;1H", b.rows) + barStyle +
		left + strings.Repeat(" ", b.cols-lw-rw) + right + "\x1b[0m" + restoreCursor
}

// clear removes the bar and the scroll region when the attach ends.
func (b *statusBar) clear() string {
	if !b.active() {
		return ""
	}
	return resetRegion + fmt.Sprintf("\x1b[%d;1H\x1b[2K", b.rows)
}

// Output that resets the scroll region or wipes the screen (full-screen programs,
// `clear`, `reset`) would lose the bar: these mark when to put it back at once.
var (
	regionBreakers = [][]byte{[]byte("\x1b[r"), []byte("\x1b[?1049"), []byte("\x1b[?47"), []byte("\x1bc")}
	screenWipers   = [][]byte{[]byte("\x1b[2J"), []byte("\x1b[J"), []byte("\x1b[0J"), []byte("\x1b[3J")}
)

// after returns what to write after a chunk of session output to keep the bar intact.
func (b *statusBar) after(chunk []byte) string {
	if !b.active() {
		return ""
	}
	for _, m := range regionBreakers {
		if bytes.Contains(chunk, m) {
			return b.setup()
		}
	}
	for _, m := range screenWipers {
		if bytes.Contains(chunk, m) {
			return b.draw()
		}
	}
	return ""
}
