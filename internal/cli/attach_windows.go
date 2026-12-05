//go:build windows

package cli

import "fmt"

func termSize() (int, int) { return 80, 24 }

func cliAttach(string, bool) int {
	return fail(fmt.Errorf("attaching from the command line is not available on Windows yet"))
}
