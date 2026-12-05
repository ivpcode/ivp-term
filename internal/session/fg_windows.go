//go:build windows

package session

import "github.com/aymanbagabas/go-pty"

func foregroundPID(pty.Pty) int { return 0 }

func processArgs(int) []string { return nil }
