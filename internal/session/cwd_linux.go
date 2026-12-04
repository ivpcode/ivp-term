//go:build linux

package session

import (
	"fmt"
	"os"
)

// processCwd returns the current working directory of pid.
func processCwd(pid int) string {
	dir, err := os.Readlink(fmt.Sprintf("/proc/%d/cwd", pid))
	if err != nil {
		return ""
	}
	return dir
}
