#!/bin/sh
# ivpterm .deb post-remove: take the AppArmor profile away with the program.
case "$1" in
  remove|purge|0)
    if [ -f /etc/apparmor.d/ivpterm ]; then
      if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
        apparmor_parser -R /etc/apparmor.d/ivpterm 2>/dev/null || true
      fi
      rm -f /etc/apparmor.d/ivpterm
    fi
    ;;
esac
exit 0
