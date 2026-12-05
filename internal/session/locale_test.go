package session

import (
	"strings"
	"testing"
)

func lookupFrom(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func get(env []string, key string) string {
	for _, kv := range env {
		if strings.HasPrefix(kv, key+"=") {
			return kv[len(key)+1:]
		}
	}
	return ""
}

func TestWithUTF8Locale(t *testing.T) {
	// Launched from Finder: nothing set, LANG gets a UTF-8 locale.
	env := withUTF8Locale([]string{"HOME=/x"}, lookupFrom(nil))
	if !isUTF8(get(env, "LANG")) {
		t.Fatalf("LANG not set to UTF-8: %v", env)
	}

	// Already UTF-8: untouched.
	in := []string{"LANG=it_IT.UTF-8"}
	if out := withUTF8Locale(in, lookupFrom(map[string]string{"LANG": "it_IT.UTF-8"})); len(out) != 1 || get(out, "LANG") != "it_IT.UTF-8" {
		t.Fatalf("changed a UTF-8 locale: %v", out)
	}

	// LC_CTYPE=C overrides LANG for the character set: fix both.
	out := withUTF8Locale([]string{"LC_CTYPE=C"}, lookupFrom(map[string]string{"LC_CTYPE": "C"}))
	if !isUTF8(get(out, "LANG")) || !isUTF8(get(out, "LC_CTYPE")) {
		t.Fatalf("LC_CTYPE=C not fixed: %v", out)
	}

	// LC_ALL chosen by the user: respected.
	out = withUTF8Locale([]string{"LC_ALL=C"}, lookupFrom(map[string]string{"LC_ALL": "C"}))
	if get(out, "LANG") != "" {
		t.Fatalf("overrode LC_ALL: %v", out)
	}
}
