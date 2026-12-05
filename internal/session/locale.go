package session

import (
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
)

// Apps started from Finder or the Dock on macOS get no LANG/LC_* at all. Shells then run in
// the "C" locale, and tmux (and other programs) print every non-ASCII character as "_".
// Terminal.app and iTerm set a UTF-8 locale for their shells; so do we, when none is set.

var (
	sysLocaleOnce sync.Once
	sysLocale     string
)

func isUTF8(v string) bool {
	v = strings.ToLower(v)
	return strings.Contains(v, "utf-8") || strings.Contains(v, "utf8")
}

// systemLocale returns a UTF-8 locale name that exists on this machine, such as it_IT.UTF-8.
func systemLocale() string {
	sysLocaleOnce.Do(func() {
		sysLocale = "en_US.UTF-8"
		if runtime.GOOS != "darwin" {
			sysLocale = "C.UTF-8"
			return
		}
		out, err := exec.Command("/usr/bin/defaults", "read", "-g", "AppleLocale").Output()
		if err != nil {
			return
		}
		// e.g. "it_IT", "en_IT", "it_IT@rg=itzzzz"
		name, _, _ := strings.Cut(strings.TrimSpace(string(out)), "@")
		for _, candidate := range []string{name + ".UTF-8", languageDefault(name)} {
			if candidate == "" || strings.HasPrefix(candidate, ".") {
				continue
			}
			if _, err := os.Stat("/usr/share/locale/" + candidate); err == nil {
				sysLocale = candidate
				return
			}
		}
	})
	return sysLocale
}

// languageDefault maps a region the system may not ship (en_IT) to its language's main one (en_US).
func languageDefault(name string) string {
	lang, _, _ := strings.Cut(name, "_")
	main := map[string]string{"en": "en_US", "it": "it_IT", "de": "de_DE", "fr": "fr_FR", "es": "es_ES", "pt": "pt_PT", "nl": "nl_NL", "ja": "ja_JP", "zh": "zh_CN"}
	if m, ok := main[lang]; ok {
		return m + ".UTF-8"
	}
	return ""
}

// withUTF8Locale makes sure the shell's character set is UTF-8 without overriding a locale
// the user chose: it only fills in LANG (and a non-UTF-8 LC_CTYPE) when they are missing.
func withUTF8Locale(env []string, lookup func(string) string) []string {
	if isUTF8(firstNonEmpty(lookup("LC_ALL"), lookup("LC_CTYPE"), lookup("LANG"))) {
		return env
	}
	if lookup("LC_ALL") != "" {
		return env // explicitly set by the user: respect it
	}
	loc := lookup("LANG")
	if !isUTF8(loc) {
		loc = systemLocale()
		env = setEnv(env, "LANG", loc)
	}
	if v := lookup("LC_CTYPE"); v != "" && !isUTF8(v) {
		env = setEnv(env, "LC_CTYPE", loc)
	}
	return env
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if v != "" {
			return v
		}
	}
	return ""
}

func setEnv(env []string, key, value string) []string {
	out := env[:0:0]
	for _, kv := range env {
		if !strings.HasPrefix(kv, key+"=") {
			out = append(out, kv)
		}
	}
	return append(out, key+"="+value)
}
