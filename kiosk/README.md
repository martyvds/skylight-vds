# Kiosk setup: Skylight Calendar 15" (D156)

Notes for turning a Skylight Calendar 15" into a dedicated wall display for
this dashboard.

| | |
|---|---|
| Board | D156, Rockchip RK356x, Mali-G52 GPU |
| OS | Android 12 |
| WebView | Android System WebView 95.0.4638.74 (not updatable on stock firmware) |
| Panel | 1920×1080 at 240 dpi → **1280×720 CSS px**, devicePixelRatio 1.5 |

> ⚠️ These steps change system apps on a device you own. Everything below is
> reversible (`pm enable` / Settings), but proceed at your own risk and keep
> the original Skylight account details handy.

## 1. Enable developer options and ADB

1. **Settings → About tablet** → tap **Build number** 7 times.
2. **Settings → System → Developer options** → enable **USB debugging**
   (and **Wireless debugging** if you prefer `adb connect`).
3. From your computer: `adb devices` and accept the prompt on the screen.

If the Skylight launcher hides Android Settings, open it over ADB:

```sh
adb shell am start -a android.settings.SETTINGS
```

## 2. Wi-Fi ownership gotcha (do this FIRST)

During Skylight onboarding the Wi-Fi network is saved **by the `com.skylight`
app**, not by the system. On Android 12, disabling an app **deletes the Wi-Fi
networks it owns**. If you disable `com.skylight` first, the tablet drops off
the network. Without ADB-over-USB you then have no way back in.

**Before disabling anything:**

1. Open **Android Settings → Network & internet → Internet**.
2. **Add network** manually with your SSID and password, even though it's
   already connected. This creates a system-owned copy.
   (Alternatively forget the network, then re-join it from Android Settings.)
3. Reboot, confirm Wi-Fi reconnects, and only then continue.

## 3. Install a kiosk browser

Pick one:

- **Fully Kiosk Browser** (paid PLUS license for some features): mature, has
  a screen on/off scheduler, motion wake, remote admin and "keep screen on".
  Uses the system WebView (95), which this dashboard targets.
- **FreeKiosk** (open source): a lightweight kiosk launcher around a
  WebView. Fewer features, no license.

Install the APK over ADB:

```sh
adb install path/to/kiosk-browser.apk
```

Set it as the **default Home app** (Settings → Apps → Default apps → Home app)
so it starts on boot.

**Start URL:**

- Add-on direct port: `http://homeassistant.local:8099/`
- Standalone Docker: `http://<server-hostname>:8099/`
- Optional flags: `?perf=1` (disable blur if scrolling stutters), `?view=home` (or `calendar`, `chores`, `cameras`, `photos`, `controls`, `floorplan`)

Prefer a hostname over a hard-coded IP. If mDNS (`.local`) doesn't resolve on
the tablet, give the server a DHCP reservation and a local DNS name on your router.

## 4. Disable the Skylight apps (reversibly)

Only after step 2 has been verified:

```sh
# Main Skylight app (launcher/calendar) and its watchdog that re-launches it
adb shell pm disable-user --user 0 com.skylight
adb shell pm disable-user --user 0 skylight.watchdog
```

**Leave `skylight.keyboard` enabled.** It is the only on-screen keyboard on
many units. Without it you can't type Wi-Fi passwords or URLs.

To undo:

```sh
adb shell pm enable com.skylight
adb shell pm enable skylight.watchdog
```

List what's installed: `adb shell pm list packages | grep -i skylight`.

## 5. Screen: keep on, wake, sleep

- **Keep screen on while the dashboard is visible.** In Fully Kiosk: *Device
  Management → Keep Screen On*. In FreeKiosk, enable its keep-awake option.
  You can also set **Settings → Display → Screen timeout** to the maximum.
- **Night schedule.** Fully Kiosk: *Device Management → Schedule Wake Up/Sleep*
  (e.g. sleep 22:00, wake 06:30). Without Fully, you can drive the screen from
  Home Assistant via the kiosk app's REST/MQTT integration, or with
  `adb shell input keyevent KEYCODE_SLEEP` / `KEYCODE_WAKEUP` from an
  automation host.
- **Brightness.** Lower brightness at night via the kiosk app's
  scheduler. The panel is bright at 100%.
- **Developer option "Stay awake"** keeps the screen on only while charging.
  The Skylight is always on power, so this is a simple fallback.
- **Turn off the kiosk app's own screensaver.** The dashboard has its own
  photo / clock screensaver (`screensaver_*` options). FreeKiosk's
  screensaver (and Fully Kiosk's *Screensaver* / *Dim screen* timers) would
  cover it, and the tap that wakes the kiosk app's screensaver isn't seen by
  the dashboard. In FreeKiosk, disable its screensaver / inactivity timeout
  in the settings; in Fully Kiosk, set *Screensaver timer* to 0. Use the
  kiosk app only for keeping the screen on and the night sleep schedule.

## 6. Time zone and clock

The dashboard clock uses the tablet's time zone. Set it explicitly:

- **Settings → System → Date & time** → enable automatic time, then pick the time zone, or
- over ADB: `adb shell settings put global auto_time 1` and
  `adb shell setprop persist.sys.timezone America/New_York` (substitute your
  zone), then reboot.

## 7. Verify

- Header shows **Live** (green). **Offline · cached** means the tablet can't
  reach the server. The last good data remains visible.
- Touch targets are 48px+ at 1280×720. If text looks tiny or huge, check
  that the kiosk browser isn't overriding zoom/text scaling (set to 100%,
  disable "desktop mode").
- If animations stutter, enable `perfMode` in config or append `?perf=1`.
