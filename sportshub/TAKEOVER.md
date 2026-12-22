# Takeover: any web page, full screen on the TV

The kiosk app can show a web page full screen over the hub, for New Year's Eve, a Super Bowl party or a
playoff night. Home Assistant (or `adb`) opens it with a link:

```bash
adb shell "am start -a android.intent.action.VIEW -d 'sportshub://takeover?url=https%3A%2F%2F<ha-address>%2Flocal%2Fnye%2Findex.html'"
```

URL-encode the page address. Keep both pairs of quotes when the address has its own `&` or `?`.

- **Leave it:** Back or Home on the remote, or `input keyevent KEYCODE_HOME`. Opening another app ends it too.
- **Change the page:** send the link again; it loads the new address, or reloads the same one.
- **Page not reachable:** the screen stays dark and it tries again every 15 seconds. This includes error
  pages (404, 502) and certificate errors, which are never bypassed.
- **Caching is off,** so an edited page shows up the next time it opens.
- **While it shows,** the hub's goal horns and score clips stay quiet.
- **The NYE tile** near the end of the dock, before Hub Settings, reopens the last page used. It appears after the first
  takeover and goes away a week after the last one. It remembers the exact address, including any test
  parameters, so finish testing by opening the real address once.

From Home Assistant, with the stick in the Android TV integration:

```yaml
action: androidtv.adb_command
data:
  entity_id: media_player.<your stick>
  command: "am start -a android.intent.action.VIEW -d 'sportshub://takeover?url={{ url | urlencode }}'"
```

The page gets no access to the hub's settings, files or app launcher.
