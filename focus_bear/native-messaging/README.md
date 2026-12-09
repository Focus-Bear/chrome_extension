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

On Mac, run `node native-messaging/register-mac-host.js` instead. As on Linux, add your Chrome extension ID on the end to register Chrome as well.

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

From the app:

- `BLOCKLIST_UPDATE` with the full blocklist in `data`
- `WHITELIST_UPDATE` and `WHITELIST_RESPONSE`
- `SESSION_START` with `durationSeconds` (time left), `totalSeconds` (full session length, for the timer ring), `breakSeconds`, `onBreak` and `intention` (the app's name for the task)
- `SESSION_PAUSE`, `SESSION_RESUME`, `SESSION_CANCEL`

When the host connects to the app, it asks for the blocklist straight away, so the extension still gets it if the browser was opened first. If a session or focus break is already running, the app sends a `SESSION_START` with the time left (plus `SESSION_PAUSE` if it's paused), so closing and reopening the browser doesn't lose it. If the app closes, the host keeps trying to reconnect every 2 seconds.

### Who ends a session

A session started from the extension has a work phase and a break. The Mac and Windows apps have no break, so their session ends when the work phase does; the Linux app's session covers both.

- A `SESSION_CANCEL` within 30 seconds of the end of the work phase (either side of it) means the app's work period is over: the extension starts or keeps its break. At any other time it ends the extension's session, break included.
- When the break ends, the extension sends `REQUEST_SESSION_CANCEL` only if the app has not already reported that session over. After that it sends no pause, resume or cancel for the break either, because anything the app is running by then is a newer session.
- A `SESSION_START` always replaces the extension's session, including a break in progress.

Block-list entries are matched against the page's hostname: a domain (`x.com`) covers that host and its subdomains, and an entry without a dot (`netflix`) matches any hostname containing it. Schemes, paths, ports, `*` and a leading `www.` are ignored.

## If something's not working

- **"Specified native messaging host not found"** in the service worker console means the host isn't registered, or the extension ID doesn't match. Run step 2 again with the right ID.
- The host writes a log to `%TEMP%\focusbear-native-host.log` on Windows, which is the first place to look.
- If the mock says the pipe is already in use, the real app or another mock is still running.
- On Windows the app only accepts one browser at a time. If Chrome is connected, Firefox won't connect until Chrome is closed (and the other way round).
