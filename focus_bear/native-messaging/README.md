# Native Messaging

This is how the extension talks to the Focus Bear app. Browsers won't let an extension talk to an app directly, so there's a small program in the middle (`host.js`) that the browser starts up. It passes messages back and forth.

```
Extension  <-->  host.js  <-->  Focus Bear app
```

## Step 1: Build and load the extension

You'll need [Node.js](https://nodejs.org) installed, since the browser runs `host.js` with it.

```bash
cd focus_bear
npm run build
```

Load `dist` as an unpacked extension in Chrome or Opera GX, or `dist-firefox` in Firefox.

## Step 2: Register the host

On Windows:

```bash
node native-messaging/dev-register.js
```

This sets it up for Firefox, Chrome and Opera GX. It uses the extension ID `incfjmcgahhofcffefmkfigcckmplkhf` by default. If your ID is different (check the extensions page), add it on the end:

```bash
node native-messaging/dev-register.js <your-extension-id>
```

On Mac, the Focus Bear app registers its own host, so users install nothing: the app ships `FocusBearHost` (a small Swift version of `host.js`, inside `Focus Bear.app/Contents/MacOS`) and writes its manifest for every installed browser it supports each time it launches (Mac-App PR 2893). It only covers Chromium browsers once the extension's Chrome Web Store ID is in the app, and it never overwrites a manifest that points somewhere else. So to work on `host.js` itself, run `node native-messaging/register-mac-host.js` instead; as on Linux, add your Chrome extension ID on the end to register Chrome as well. To go back to the app's host, delete `com.focusbear.host.json` from the browser's `NativeMessagingHosts` folder and relaunch Focus Bear.

On Linux, run `node native-messaging/register-linux-host.js` instead. Add your Chrome extension ID on the end to also register Chrome, Chromium, Brave and Opera. Without an ID, only Firefox is registered.

Restart the browser once you're done.

## Step 3: Test it

If you don't have the Focus Bear app running, you can use the fake one:

```bash
node native-messaging/mock-app.js
```

Reload the extension and the mock should say `Host connected` after a few seconds. Then you can type:

- `block youtube.com x.com` to send a new blocklist (this replaces the whole list)
- `start 25 write report` to start a 25 minute session
- `pause`, `resume` or `cancel` to control the session
- `list` to see the current blocklist
- `quit` to stop it

Make sure the real app is closed first, as they both use the same connection.

## Messages

Everything is JSON with a `type` field.

From the extension:

- `PING` with the browser name. The host replies with `PONG`
- `GET_BLOCKLIST`. The app replies with `BLOCKLIST_RESPONSE`, or you get an `ERROR` if the app isn't running
- `GET_WHITELIST` and `WHITELIST_UPDATE`
- `REQUEST_SESSION_START` with `durationSeconds`, `breakSeconds` and `task`
- `REQUEST_SESSION_PAUSE`, `REQUEST_SESSION_RESUME`, `REQUEST_SESSION_CANCEL`

From the host, when it connects to the app:

- `NATIVE_HOST_CONNECTED` with `browser`, `protocolVersion` and `capabilities`: what the extension said in its last `PING`, or `null` before its first one. The host has no version of its own; it passes on the extension's, and does the same in every `PING` it forwards. An extension that doesn't send a `protocolVersion` speaks version 1 (sessions and block lists); version 2 adds tab reporting (`TAB_URL` / `NAVIGATE_TAB`).

From the app:

- `PROTOCOL_VERSION` (Mac), the answer to `NATIVE_HOST_CONNECTED`: the app's `protocolVersion` (now `1`), its `capabilities` (`request_result`: every session request gets a `REQUEST_RESULT`; `stops_instead_of_pausing`: `SESSION_START` says when a session can't be paused) and `appVersion` (the Focus Bear version, e.g. `3.36.599`). The host only logs it; the app logs how the extension's version compares with its own. Different versions are normal: each side uses only what both support.
- `BLOCKLIST_UPDATE` with the full blocklist in `data`
- `WHITELIST_UPDATE` and `WHITELIST_RESPONSE`
- `SESSION_START` with `durationSeconds` (time left), `totalSeconds` (full session length, for the timer ring), `breakSeconds`, `onBreak` and `intention` (the app's name for the task). The Mac app adds `stopsInsteadOfPausing: true` for a session it ends rather than pauses; the popup then shows End Session instead of Pause
- `SESSION_PAUSE`, `SESSION_RESUME`, `SESSION_CANCEL`
- `REQUEST_RESULT` (Mac), the answer to every `REQUEST_SESSION_*`: `request`, `accepted`, and when refused a `reason` such as `STRICT`, `SUPER_STRICT` or `ROUTINE_RUNNING`. The popup explains the reason
- `ERROR` with `error` (Mac), when the app couldn't use a line: not JSON, or a type it doesn't know. The host logs it; neither side ever answers an `ERROR`

Anything marked (Mac) is optional: an app that never sends it (Windows, older Mac builds) works as before.

When the host connects to the app, it asks for the blocklist straight away, so the extension still gets it if the browser was opened first. If a session or focus break is already running, the app sends a `SESSION_START` with the time left (plus `SESSION_PAUSE` if it's paused), so closing and reopening the browser doesn't lose it. If the app closes, the host keeps trying to reconnect every 2 seconds.

## If something's not working

- **"Specified native messaging host not found"** in the service worker console means the host isn't registered, or the extension ID doesn't match. Run step 2 again with the right ID.
- The host writes a log to `%TEMP%\focusbear-native-host.log` on Windows, which is the first place to look.
- If the mock says the pipe is already in use, the real app or another mock is still running.
- On Windows the app only accepts one browser at a time. If Chrome is connected, Firefox won't connect until Chrome is closed (and the other way round).
