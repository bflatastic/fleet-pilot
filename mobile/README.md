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

4. Register your iPhone for internal builds. It prints a link and a QR code: open it on the
   iPhone, and install the profile it offers (Settings → General → VPN & Device Management).

   ```powershell
   npx eas-cli@latest device:create
   ```

5. On the iPhone, turn on Developer Mode: Settings → Privacy & Security → Developer Mode, then
   restart. iOS asks for it before it opens a development build.

## 2. Build and install

### Development build (to work on the app)

```powershell
npx eas-cli@latest build --platform ios --profile development
```

The first build asks for your Apple ID and sets up signing for `dev.fleetpilot.app`. When it
offers to set up a **push notifications key**, answer yes; EAS keeps it for you. When the build
is done (about 10–20 minutes), open the link or scan the QR code it prints with the iPhone to
install it.

Then start the JavaScript server on the computer and open the app on the iPhone:

```powershell
npm start
```

The iPhone and the computer have to be on the same network. If they are not, run
`npx expo start --dev-client --tunnel` instead. Edits now reload on the iPhone.

### Preview build (to use every day)

A standalone build that needs no running server on the computer:

```powershell
npx eas-cli@latest build --platform ios --profile preview
```

Install it from its link or QR code, as above. Only registered devices can install it.

### TestFlight (optional)

```powershell
npx eas-cli@latest build --platform ios --profile production
```

```powershell
npx eas-cli@latest submit --platform ios --latest
```

The first submit creates the app in App Store Connect. After Apple's processing, install it from
the TestFlight app.

## 3. Pair the iPhone with the computer

1. Install Tailscale on the iPhone and sign in to the same tailnet as the computer.
2. On the computer, open Fleet Pilot → Settings → Phone access, turn it on, and choose
   **Pair an iPhone**. It shows a QR code and a six-digit code, good once for ten minutes.
3. Scan the QR code with the iPhone camera: it opens the app and pairs. Or open the app and enter
   the address and the code shown.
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
