# Exam Center (desktop shell)

A Windows app for school-managed lab PCs that loads the hosted web app. It is
**not** a second codebase: outside an exam it is an ordinary web window with the
whole site available (dashboard, learning, assignments, chat, profile and so on).
When a paper opens, every other page and app is closed for the student until the
paper is submitted.

```
student signs in  ->  whole website normally  ->  available exams
                  ->  paper (everything else locked)  ->  result  ->  website
        (same web app, loaded from the school's server)
```

## What it adds

| Control | How |
|---|---|
| Whole site normally, locked during a paper | Every portal route loads normally outside a sitting. Once a paper is open, `client/src/utils/examShell.js` locks routing and `ExamSession` keeps the lock until submission; the native window also enters exam lockdown until `setExamActive(false)`. |
| No external navigation | The main process allows only the school's origin as a document and denies every new window. While a paper is open, same-origin document navigation is also restricted to that paper. |
| Screenshot / recording block | `setContentProtection(true)` hides the window from most capture paths. |
| Cannot leave before submitting | The page marks the sitting active once the paper is on screen; the window refuses to close until it is submitted. A renderer crash clears the flag. |
| App switching is blocked while a paper is open | The window becomes kiosk/fullscreen, always-on-top, hidden from the taskbar and non-minimisable/resizable/closable. Any blur, minimize, hide or fullscreen exit refocuses it, the Windows key and app-switch combinations are swallowed, and Alt+Tab / Alt+F4 / Win+D / Ctrl+Shift+Esc are registered as global shortcuts where Windows allows it. |
| Forced exit is reported | The shell writes an active-sitting marker while the paper is open. End Task, a crash, power loss or Windows shutdown leaves it behind; the next launch reports it to the server as a `forced_exit` proctoring event, even if a different student signs in next. |
| Power failure reopens the paper | If the marker still has a usable token, the next launch restores that student's login and opens `/student/exam-session/<examId>` directly, instead of the portal where BnexusAI lives. If the paper has ended, the normal result/exam-list routing takes over. |
| Camera checks for phones | On a PC with a webcam, a hidden monitor runs a bundled phone detector while a proctored paper is open. When a phone is confirmed in two consecutive frames, it captures one still image, attaches it to that student's sitting as `camera_phone` evidence, and alerts the invigilator. It never decides a grade. |
| Camera cover / tamper report | The monitor checks the frame every two seconds. A black, white, featureless, frozen or disconnected view is reported as `camera_covered` (severity 3) after four seconds, then reminded once a minute while it persists. A disconnected camera is retried every 15 seconds so switching it off mid-paper does not silently end monitoring. |
| Native activity is recorded | A refused close, blocked system shortcut, blocked popup/navigation and a second app launch are sent to the same proctoring catalogue the page uses (`nav_attempt`, `shortcut`, `new_tab`), tagged with source `shell`. |
| One instance per PC | A second launch focuses the sitting already open and records the attempt. |
| Server can require the shell | Set `EXAM_SHELL_REQUIRED=1` on the server and enter the same `EXAM_SHELL_KEY` in the shell setup. Every exam request is signed (HMAC, clock window, one-use nonce); a normal browser opening the paper URL is refused. |
| Devtools / reload blocked during a paper | While a paper is open F12, Ctrl+Shift+I/J/C, F5, Ctrl+R, Ctrl+P, Ctrl+U, F11 and zoom shortcuts are swallowed. Outside a sitting the app behaves like a normal web window. |
| Answers flushed on leave | Blur, minimize, screen lock, suspend and Windows shutdown ask the page to sync immediately, on top of the five-second sync. |
| Fresh login per student | The session uses an in-memory partition: cookies and storage are gone when the app exits, so the next student on a shared PC types their own credentials. The only exception is a sitting left open by a power cut, which is reopened from the encrypted marker for that one student. |

## What it does **not** do

- The in-app app-switch block (kiosk, always-on-top, refocus, global
  shortcuts) is a strong deterrent, not a kernel-level lock. Electron alone
  cannot guarantee blocking **Alt+Tab, the Windows key or Ctrl+Alt+Del**; for a
  hard guarantee use **Assigned Access** or **Shell Launcher**; see below.
- A hard kill (End Task, Task Manager, power loss) cannot be prevented. The
  marker makes it visible and reported on the next launch, and reopens the
  student's paper when the token can be restored. While that sitting is live,
  the server also refuses BnexusAI so a second login cannot be used to look up
  answers.
- Content protection is best-effort. A phone camera or an external recorder is
  outside any app's reach. The camera monitor is a reporting aid for phones
  brought in front of the PC webcam; it is not a guarantee that no phone can
  ever photograph the screen, and it does not watch other devices in the room.
  Physical invigilation remains the primary control.
- The optional signed-request gate proves requests came from an app holding the
  exam key; it is not hardware attestation. The key lives on the lab PC, so a
  local administrator can extract it. Use OS kiosk mode for the hard boundary.
- There is no mandatory minimum shell version yet. A school can keep using an
  old installer until the server is upgraded, so plan installer rollout with
  content releases.

## Forced exits

A process cannot stop its own Task Manager kill, so the shell treats "closed
properly" as a positive signal instead of trying to block everything:

1. When the paper opens the page calls `setExamActive(true, { sessionId,
   examId, studentId, authToken })`. The main process writes
   `%APPDATA%/eduos-exam-shell/active-sitting.json` and keeps it fresh on every
   five-second sync.
2. Submitting calls `setExamActive(false)` and deletes the marker. A normal
   close between exams has nothing to delete.
3. End Task, a renderer crash, power loss or a Windows shutdown leaves the
   marker. The shutdown path tags it `system-shutdown`; a crash tags it
   `renderer-crash`; anything else reports as `app-terminated`.
4. On the next launch, before login, the main process posts the marker to
   `POST /api/exams/shell/exit-report` and clears it only after the server
   confirms. The token is encrypted with Electron `safeStorage` (Windows DPAPI),
   never returned to the page, and omitted if the OS keyring is unavailable. In
   that case the page reports the marker as soon as the owning student signs in.
5. If the marker has an `examId` and a decryptable token, the same launch puts
   the token back as the httpOnly cookie (and, through the preload bridge, as
   the page's localStorage JWT), then loads the exam session directly. The
   student does not get a second login screen where they could drift into
   BnexusAI. This restore is one-shot: the token is handed to the preload once
   and the partition is still memory-only.
6. The server independently refuses BnexusAI and the AI tools while an
   in-progress `ExamSession` exists (`code: exam_in_progress`), so opening a
   normal browser and signing in again cannot unlock the AI either. Submitting
   the paper lifts the block.

The server stores a `forced_exit` proctoring event (severity 3, source `shell`),
increments the sitting's flag count, and alerts the invigilator's live board. It
does **not** grade the paper: just like every other observation, the invigilator
decides. In `strict` lockdown the existing heartbeat watchdog can submit an
abandoned sitting independently of this report.

## Camera phone monitoring

The camera monitor starts only when all of these are true:

- the sitting is proctored (`exam.proctorEnabled !== false`);
- the shell is running a paper (`setExamActive(true)`);
- `EXAM_SHELL_CAMERA` is not `0`.

Before a proctored paper opens, the shell runs a one-shot camera check through
the same hidden-window permission path. If no camera exists, Windows/privacy
policy blocks access, or the camera is busy, the exam stays closed with a
**Camera required** screen and a **Check camera again** button. In other words,
the desktop app no longer opens a proctored paper on a machine without a
working camera. The monitor then uses the camera throughout the sitting.

Both the check and monitor run in a hidden window in their own in-memory
session, so the exam page never receives the stream and the permission grant
cannot be reused. Electron grants this internal window access itself; Windows
shows no per-app prompt for Win32 desktop apps. If Windows Settings disables
camera access for desktop apps, the student sees the camera error screen.

1. The detector is COCO-SSD `ssdlite_mobilenet_v2`, bundled under
   `desktop/models/` and served over the `exam-model://` protocol. No internet
   or cloud API is needed under a network allowlist.
2. A hit must appear in two consecutive frames at `cell phone` confidence 0.5
   or higher. One ambiguous frame is ignored.
3. The confirmed frame is captured as a JPEG with a visible timestamp and posted
   to `POST /api/exams/proctor/camera-evidence` by the main process, using the
   student's own token and the shell signature. The page cannot post evidence
   for another sitting.
4. The server verifies the image magic bytes, stores it privately under
   `uploads/exam-evidence/`, records a `camera_phone` event (severity 3) on that
   session, and alerts the invigilator's live board. The same phone is debounced
   for 12 seconds and capped at 40 images per sitting.
5. Invigilators view the still in the proctoring timeline or live board. The
   image has no public URL; reading it needs a staff login and the file must be
   referenced by that session's evidence event.

Cover and tamper reporting:

- every two seconds the monitor samples a small frame and looks at brightness,
  contrast and edge detail; a black, white or featureless view is treated as a
  covered lens;
- a camera that stops producing frames, freezes, is disabled or unplugged is
  reported as `camera_covered` and the monitor tries to reopen it every 15
  seconds;
- the first report waits four seconds (so a hand passing the lens is not an
  accusation) and then repeats once a minute while the problem persists;
- a visible camera automatically clears the state, and the next obstruction
  reports again;
- cover detection is a reporting aid, not a claim that every possible
  obstruction is caught. Physical invigilation remains necessary.

Privacy boundaries:

- video frames are never streamed, recorded or uploaded continuously; only the
  confirmed still is saved;
- audio is never requested;
- the monitor stops on submit, on leaving the paper, on app exit, and if the
  server says the sitting has ended or the login is no longer valid;
- a camera that disappears mid-paper, or a model failure after the paper opens,
  records one `camera_unavailable` event (severity 1) so a clean-looking sitting
  is not mistaken for one that was camera-covered;
- a school can disable the feature globally with `EXAM_SHELL_CAMERA=0`, in
  which case the pre-exam camera gate is skipped too.

## Requiring the shell on the server

The app is useful on its own, but a student can still open the paper URL in a
normal browser on a different machine. The server gate closes that:

```env
# server/.env
EXAM_SHELL_REQUIRED=1
EXAM_SHELL_KEY=<long random value, at least 8 characters>
```

Enter the same key on each shell's setup screen. Every request to the school
origin is signed with `HMAC-SHA256(device, timestamp, nonce, method, path)`;
the server checks the signature, a five-minute clock window and a one-use nonce
on `/session`, `/start`, `/lockdown/ready`, `/sync` and `/submit`. Without the
key the browser gets `403 exam_shell_required`.

This is a provisioning gate, not hardware attestation: the key is on the lab PC
and a local administrator can extract it. Keep the OS kiosk as the hard
boundary. Use `POST /api/exams/shell/exit-report` (above) for forced-exit
reporting whether or not the gate is on.

## Protected configuration (Safe Exam Browser-style)

The shell can load a password-protected policy file that controls the exam
window, navigation, shortcuts, clipboard, camera and proxy, mirroring the parts
of Safe Exam Browser's configuration that Electron can enforce on a managed lab
PC.

The file lives at:

```text
%APPDATA%\eduos-exam-shell\exam-center.examconfig
```

It is encrypted with AES-256-GCM using a key derived from the admin password
with scrypt. The admin password itself is never stored. A derived key is sealed
by the OS keyring (Windows DPAPI) after a successful admin unlock so the shell
can launch unattended; if the file is copied from another PC, edited, or the
cache is missing, the shell fails closed and asks for the admin password before
loading any exam content.

Open the configuration window with:

```powershell
"Exam Center.exe" --config
```

or from the GUI: press **Admin configuration** at the bottom of the login
screen, the **Admin configuration** button on the unreachable-server screen, or
**Admin configuration…** on the setup screen. The unreachable-server button is
always present so a wrong server address or port can be corrected without the
command line. Existing configurations always require the admin password to
view or change. A new install asks the
admin to create a password (at least 8 characters). The window can also import
and export the same protected `.examconfig` file for distributing a standard
config to lab PCs; importing requires the source file's password, and saving
re-encrypts the settings with this PC's admin password.

| Configuration area | Settings |
|---|---|
| School server / start URL | Optional protected server origin (overrides the setup screen's address when set). |
| Exam window & kiosk | Kiosk mode, fullscreen, always-on-top, hide from taskbar, lock window during an active exam, block close before submission, content protection (screenshot/recording block). These apply only while a paper is open; the normal app window returns after submission. |
| Browser, navigation & shortcuts | Block keyboard escape shortcuts, allow/block devtools, reload, zoom shortcuts, printing, downloads, extra-origin navigation, additional allowed origins allowlist. |
| Clipboard | Allow/block copy, cut and paste independently. |
| Camera monitoring | Enable camera, phone detection, covered/blocked/frozen camera detection. |
| Network / proxy | System proxy, direct connection, or fixed Chromium proxy rules with a bypass list. |
| Admin password | Set or change the password protecting the configuration file. |

Notes and boundaries:

- Server, window, shortcut and network changes apply on the next launch; the
  config window tells the admin to restart after saving. If the school server
  requires the exam gate key, run `--setup` once per PC to store that key; the
  protected config manages the server address while setup still saves the key.
- Popups/new windows are always denied; extra origins only widen document
  navigation when explicitly enabled.
- Kiosk/fullscreen/refocus/shortcut blocking are in-app controls. True Alt+Tab,
  Windows-key or Task Manager blocking still requires Assigned Access or Shell
  Launcher (see [docs/windows-kiosk.md](docs/windows-kiosk.md)).
- Environment variables remain development overrides: `EXAM_SHELL_URL`,
  `EXAM_SHELL_KEY`, `EXAM_SHELL_KIOSK=1/0`, `EXAM_SHELL_CAMERA=0/1` and
  `EXAM_SHELL_DEVTOOLS=1/0`. They take precedence over the protected policy.
- If the admin password is lost, an OS administrator must delete
  `exam-center.examconfig` and recreate it.

## Run it

```bash
cd desktop
npm install

# point it at a dev server (client on 5173, API proxied to 8080)
EXAM_SHELL_URL=http://localhost:5173 npm start --prefix .
```

Without an override the shell opens the hosted client at
`https://school-management-system-beta-umber.vercel.app/` and sends its native
API calls to the hosted Render backend at `https://srms-kwm7.onrender.com`.
No first-run server configuration is needed. A self-hosted school server can
still be entered on the `--setup` screen; the address and exam key are saved to
`%APPDATA%/eduos-exam-shell/shell-config.json` (Electron's `userData` folder).

| Variable | Meaning |
|---|---|
| `EXAM_SHELL_URL` | Client/server origin. Overrides the default Vercel client, saved address and protected configuration; useful in development. |
| `EXAM_SHELL_KEY` | Exam gate key. Overrides the key entered on the setup screen; must match the server's `EXAM_SHELL_KEY`. |
| `EXAM_SHELL_KIOSK=1` / `=0` | Force kiosk (fullscreen, no menu) during an active paper on or off. Packaged builds default to on during exams unless the protected configuration sets otherwise; outside exams the window is normal. |
| `EXAM_SHELL_CAMERA=1` / `=0` | Force camera monitoring on or off, overriding the protected configuration. |
| `EXAM_SHELL_DEVTOOLS=1` / `=0` | Allow or block devtools in a packaged build. Never enable this in a lab. |

The setup screen also asks for the exam key when the server uses the gate. The
key is stored in `%APPDATA%/eduos-exam-shell/shell-config.json`, encrypted with the OS
keyring when available, and is never exposed to the exam page.

Reconfigure a machine with:

```powershell
"Exam Center.exe" --setup    # server address + exam key
"Exam Center.exe" --config   # protected exam/configuration policy
```

The setup screen checks the API health endpoint before saving, so a typo is
caught there instead of on the login screen. With the built-in hosted client,
`--setup` only needs to be used to enter an exam gate key; the default address
and health check already work without configuration. If the protected
configuration sets a server address, change it through `--config` rather than
`--setup`.

## Build

```bash
cd desktop
npm run test     # policy unit tests, no Electron download needed
npm run dist     # Windows NSIS installer in desktop/dist
```

- Set the app icon and a code-signing certificate before rolling out: an
  unsigned installer shows SmartScreen warnings on every lab PC.
- The installer is per-machine (`perMachine: true`) so an image can install it
  once and every student account gets the same executable.
- The app auto-updates its **content** because it loads the hosted web app.
  Shell upgrades are ordinary installer upgrades; no forced-update gate exists
  yet.
- Signing, power-loss, offline, multi-monitor, no-admin and rollback checks are
  in [docs/deployment-checklist.md](docs/deployment-checklist.md).

## Windows kiosk notes

| Windows edition | Real app-switch block |
|---|---|
| Enterprise / Education / IoT | **Shell Launcher v2** can run this `.exe` as the shell. |
| Pro | Assigned Access generally needs a packaged (MSIX) app or Edge kiosk; otherwise the Electron window is the strongest app-level control. |
| Home | No supported kiosk mode. Treat the shell as best-effort only. |

Recommended lab setup:

1. Install the shell and sign the installer.
2. Create a dedicated local student account (no admin rights).
3. Put the shell on the account's desktop/startup.
4. Apply Assigned Access or Shell Launcher to that account.
5. Keep Ctrl+Alt+Del available (it cannot be removed) but disable Task Manager
   and lock/logoff options through policy for exam accounts.
6. Join the machine to the school's management tool so the policy is not local.

Detailed steps, ready-to-run scripts and a rollback path:
[`docs/windows-kiosk.md`](docs/windows-kiosk.md) and
[`deployment/`](deployment/).

## For the Android build

The web app only depends on the `window.examShell` contract, so the future APK
can reuse all of this. Implement the same object from a Capacitor plugin:

```js
window.examShell = {
  isShell: true,
  appName: 'Exam Center',             // display name shown by the web app (shellName alias accepted)
  shellName: 'Exam Center',
  platform: 'android',
  version: '1.0.0',
  setExamActive(active, meta) {},     // track whether to allow Back/Home; meta identifies the sitting
  markAlive() {},                    // liveness stamp for a forced-exit report
  onLifecycle(handler) {},           // 'blur' | 'pause' | 'screen-lock' | ...
  onFlushRequest(handler) {},        // App.addListener('pause') -> handler()
  pendingExitReport() {},            // marker left by a previous run, or null
  clearExitReport(reportId) {},      // report accepted; delete the marker
  retry() {}
};
```

Android mappings:

- `App.addListener('appStateChange')` → `onLifecycle('blur' | 'focus')`,
  `App.addListener('pause')` → flush.
- `FLAG_SECURE` on the activity → screenshot/recents blocking.
- `startLockTask()` + Device Owner provisioning → real app-switch lock; screen
  pinning alone is user-exitable.
- Back button and recents blocked while `setExamActive(true)`.

The active-exam route lock and all exam screens stay in the web app, so the APK
only needs the container, the bridge and device provisioning. Outside a paper it
loads the same full website normally; `setExamActive(true)` locks navigation to
the paper until submission.
