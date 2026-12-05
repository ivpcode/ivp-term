//go:build darwin

package session

import (
	"encoding/binary"
	"strings"

	"golang.org/x/sys/unix"
)

// processArgs returns the command line of pid (kern.procargs2: argc, the
// executable path, padding, then argv).
func processArgs(pid int) []string {
	b, err := unix.SysctlRaw("kern.procargs2", pid)
	if err != nil || len(b) < 4 {
		return nil
	}
	argc := int(binary.LittleEndian.Uint32(b))
	rest := b[4:]
	i := strings.IndexByte(string(rest), 0) // skip the executable path
	if i < 0 {
		return nil
	}
	rest = rest[i:]
	for len(rest) > 0 && rest[0] == 0 {
		rest = rest[1:]
	}
	args := make([]string, 0, argc)
	for len(args) < argc && len(rest) > 0 {
		j := strings.IndexByte(string(rest), 0)
		if j < 0 {
			args = append(args, string(rest))
			break
		}
		args = append(args, string(rest[:j]))
		rest = rest[j+1:]
	}
	return args
}
