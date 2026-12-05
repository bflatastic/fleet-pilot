# Fleet Pilot for iPhone

A native iPhone app for Fleet Pilot (Expo, React Native): Overview, Inbox, Sessions with the live
conversation, Tasks, Issues & PRs, Activity and Settings, with notifications. It talks to the
Fleet Pilot on your computer over Tailscale, like the phone page does, and shares its types and
logic with the desktop app (`../src/shared`).

iOS apps are built in the cloud by EAS (Expo Application Services), so a Mac is not needed. You do
need an **Apple Developer Program** membership (paid) to install your own build on an iPhone and
to get notifications.

All commands below run in PowerShell, from this folder (`mobile/`).

## 1. One-time setup

1. Install the app's packages:

   ```powershell
   npm ci
   ```

2. Sign in to Expo. Create a free account at https://expo.dev/signup first if you have none.

   ```powershell
   npx eas-cli@latest login
   ```

3. Link this folder to an EAS project. It writes `extra.eas.projectId` into `app.json`. Commit
   that change: the app needs the project id for notifications.

   ```powershell
   npx eas-cli@latest init
   ```

## 2. Install it from TestFlight

One command builds the app in the cloud and sends it to TestFlight:

```powershell
npm run testflight
```

The first time, it asks you to sign in with your Apple ID (you type it; Expo keeps no password)
and offers to set things up. Answer yes to each:

- the distribution certificate and provisioning profile for `dev.fleetpilot.app`;
- a **push notifications key**, without which the app gets no notifications;
- creating the app in App Store Connect, if it isn't there yet.

The build takes about 15–25 minutes, then Apple processes it for another 5–15. Then:

1. In App Store Connect → your app → TestFlight → Internal Testing, add a group and add yourself.
   Internal testers need no review by Apple.
2. On the iPhone, install the **TestFlight** app from the App Store and open the invitation (it
   arrives by email, or shows in TestFlight when you're signed in with the same Apple ID).
3. Install Fleet Pilot from TestFlight.

For a new version, run `npm run testflight` again: EAS raises the build number by itself, and
TestFlight offers the update.

## 3. Pair the iPhone with the computer

1. Install Tailscale on the iPhone and sign in to the same tailnet as the computer.
2. On the computer, open Fleet Pilot → Settings → Phone access, turn it on, and choose
   **Pair an iPhone**. It shows a QR code and a six-digit code, good once for ten minutes.
3. Open Fleet Pilot on the iPhone: it opens the camera. Point it at the QR code and it pairs.
   Without the camera, choose **Enter the code instead** and type the address and code shown.
4. Allow notifications when the app asks.

On a server without a window, start Fleet Pilot with `npm run server -- --pair`: it prints the
code. The address is the server's Tailscale address.

To lock an iPhone out, remove it under Settings → Phone access on the computer. The app returns to
the pairing screen.

## Notifications

The computer sends a notification when an agent asks a question, an action is blocked, a pull
request is merged or a task fails. Tapping one opens that session. Notifications pass through
Expo's and Apple's servers, so they carry only a title and the session's name, never code or the
agent's words. Turn them off in the app's Settings.

## Working on the app: a development build

A development build loads the app's code from your computer, so edits show at once.

1. Register the iPhone. It prints a link and a QR code: open it on the iPhone, and install the
   profile it offers (Settings → General → VPN & Device Management).

   ```powershell
   npx eas-cli@latest device:create
   ```

2. On the iPhone, turn on Developer Mode: Settings → Privacy & Security → Developer Mode, then
   restart.

3. Build it, and install it from the link or QR code it prints:

   ```powershell
   npx eas-cli@latest build --platform ios --profile development
   ```

4. Start the JavaScript server on the computer, then open the app on the iPhone:

   ```powershell
   npm start
   ```

   The iPhone and the computer have to be on the same network. If they are not, run
   `npx expo start --dev-client --tunnel` instead.

## Checks

```powershell
npm run typecheck
```

```powershell
npm run doctor
```

`npm run web` opens the app in a browser for layout work. A browser can't pair with Fleet Pilot
directly (its same-origin checks refuse a page from another address), so use a development build
for anything that needs the computer.

## How it fits together

- Expo Router: `app/` holds the screens. `(tabs)` is the native tab bar; each tab is a native
  stack with large titles.
- `lib/fleet.ts` keeps the pairing (in the Keychain), streams `/events` and applies the same
  state patches as the desktop pages (`@shared/state-patch`). Screens select only what they show,
  so a change re-renders only the rows it touches.
- `metro.config.js` lets Metro read `../src/shared`. `tsconfig.json` maps `@shared/*` to it.
- EAS uploads the whole repository, so `../src/shared` is in the build. It installs only this
  folder's packages. To see exactly what it uploads:
  `npx eas-cli@latest build:inspect --platform ios --stage archive --output ../../fp-archive`.
