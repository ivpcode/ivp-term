package cli

import (
	"fmt"
	"net/url"
	"os"
)

// announce is a private OSC sequence telling the terminal around `ivpt a` what
// happens: "attach" (with the session and this binary's path), "detach" or "end".
// The ivpterm app uses it to reconnect an SSH connection that drops while attached:
// it reruns the same ssh command with `ivpt a <session>`. Other terminals ignore it.
//
//	ESC ] 7717 ; ivpt ; <event> ; <session> ; <path> BEL   (fields path-escaped)
func announce(event, session string) string {
	path, _ := os.Executable()
	return fmt.Sprintf("\x1b]7717;ivpt;%s;%s;%s\x07", event, url.PathEscape(session), url.PathEscape(path))
}
