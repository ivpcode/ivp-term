//go:build !linux && !(darwin && cgo)

package session

// processCwd is not implemented on this platform yet; the frontend relies on
// OSC 7 shell integration to report the working directory instead.
func processCwd(int) string { return "" }
