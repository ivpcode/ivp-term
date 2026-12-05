//go:build !linux && !darwin && !windows

package session

func processArgs(int) []string { return nil }
