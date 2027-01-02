# Exam Center deployment checklist

Use this before a real sitting. It covers the operational failures that an
in-app test cannot prove: signing, power, network, monitors and account rights.

## 1. Build and sign the installer

- [ ] `cd desktop && npm ci && npm test && npm run dist`
- [ ] The artifact is `desktop/dist/ExamCenter-<version>-setup.exe`.
- [ ] Sign it with the school's code-signing certificate before copying it to a
      lab. An unsigned installer triggers SmartScreen on every PC.

```powershell
# Example: sign on a Windows build machine.
$cert = Get-ChildItem Cert:\CurrentUser\My | Where-Object { $_.Subject -like '*EduProject*' }
Set-AuthenticodeSignature -FilePath .\dist\ExamCenter-0.1.0-setup.exe `
  -Certificate $cert -TimestampServer 'http://timestamp.digicert.com'
Get-AuthenticodeSignature .\dist\ExamCenter-0.1.0-setup.exe | Format-List Status
```

With electron-builder, `CSC_LINK` (path/base64 to the `.pfx`) and
`CSC_KEY_PASSWORD` sign the app and installer automatically.

- [ ] Verify the signature on a clean PC, not the build machine.
- [ ] Record the SHA-256 of the approved installer and keep it with the exam
      plan. Compare it before installing on each lab PC.

## 2. Accounts and install

- [ ] Server production settings are complete (see
      [docs/DEPLOYMENT.md](../../docs/DEPLOYMENT.md)): `NODE_ENV=production`,
      private `JWT_SECRET` (not the dev fallback), `CARD_SIGNING_SECRET`,
      `AI_KEY_ENCRYPTION_SECRET`, HTTPS with `COOKIE_SECURE=true` (or an
      explicit `COOKIE_SECURE=false` for a trusted plain-HTTP LAN), and
      `EXAM_SHELL_REQUIRED=1` + a matching `EXAM_SHELL_KEY` when proctored exams
      must run only in the shell.
- [ ] The stale `PUBLIC_URL.txt` tunnel URL has been replaced with the real
      HTTPS origin (or left blank for local only).
- [ ] The exam account is a local standard user, never an administrator.
- [ ] The installer is per-machine; every student account uses the same
      executable.
- [ ] The shell opens the hosted Vercel client by default; no `--setup` is
      needed unless a self-hosted server URL or an exam gate key must be saved.
- [ ] Outside an exam, sign in and open several website pages (dashboard,
      learning, assignments, profile) to confirm the whole site loads normally
      in an ordinary, resizable window.
- [ ] Start a practice paper: confirm every other route redirects back to the
      paper, window lockdown starts, and submitting restores the normal window
      and full website access.
- [ ] `--config` has the intended protected policy (kiosk, shortcuts, clipboard,
      camera, proxy), the admin password is stored in the school's password
      manager, and a known export copy is kept for rollback/other PCs.
- [ ] Verify `%APPDATA%\eduos-exam-shell\exam-center.examconfig` is unreadable as
      plaintext (it should be an encrypted JSON envelope, not readable settings).
- [ ] On a test copy of the config file, confirm launching without the cached
      key asks for the admin password and does not open the exam page.
- [ ] The account cannot open Explorer/desktop/settings (see
      [windows-kiosk.md](windows-kiosk.md)).
- [ ] A separate recovery administrator account is not kiosked.

## 3. Power loss and forced exits

The shell writes `%APPDATA%\eduos-exam-shell\active-sitting.json` while a paper is
open and reports it on the next launch. The server records one `forced_exit`
per `reportId`.

- [ ] Kill the app with Task Manager during a practice paper. Reopen; the
      invigilator board must show exactly one forced exit.
- [ ] Repeat with the network disconnected: reopen online and confirm the marker
      is still reported (it is retried until the server confirms).
- [ ] Pull the power (or hold the power button) during a practice paper. Reboot,
      reopen, and confirm the app restores the login and opens the paper
      directly (not the login/portal), and the marker is reported.
- [ ] While that paper is still open, open the exam URL in Edge/Chrome and try
      BnexusAI. The server must refuse it with `exam_in_progress`; after the
      paper is submitted, the AI must work again.
- [ ] Windows shutdown/logoff during a paper: confirm the page flushes answers
      and the marker reports `system-shutdown`.
- [ ] A deleted/never-created sitting must clear the marker instead of retrying
      forever (the server returns 404).

If a marker never clears, capture `%APPDATA%\eduos-exam-shell\active-sitting.json`
and the server log before deleting it. It is evidence that a report was refused.

## 4. Camera phone monitoring

Runs only for proctored sittings on a PC with a webcam. The detector model is
bundled in the installer, so this must work with the lab network allowlisted.

- [ ] On a practise paper, hold a phone in front of the webcam. After two
      confirmed frames, exactly one `camera_phone` alert appears on the
      invigilator board and one still image is attached to that student's
      sitting. Lowering and raising the phone again should wait out the
      12-second debounce rather than flood the report.
- [ ] Open the thumbnail as an invigilator; the full still must load. Open the
      same evidence URL as a student or without a login; it must be refused.
- [ ] Try `/uploads/exam-evidence/<file>` directly; it must return 404 even for
      staff, because evidence has no public URL.
- [ ] Disable the webcam in Windows privacy settings or unplug it, then start a
      proctored paper. A **Camera required** screen must appear and the paper
      must not open. Re-enable/plug in the camera, click **Check camera again**,
      and confirm the paper opens.
- [ ] During a practice paper, cover the lens with tape or a hand. After about
      four seconds the invigilator board must show `camera_covered` and the
      student page must show a **Camera warning** banner; leave it covered and
      confirm the reminder repeats about once a minute, not every frame. Uncover
      the lens and confirm the next cover reports again and the banner clears
      after a clear frame. In a dark room the same banner must mention lighting
      so the student knows to turn on a light.
- [ ] During a practice paper, disable the camera in Windows privacy settings or
      unplug a USB webcam. Confirm a `camera_covered` event is recorded, then
      re-enable it and confirm monitoring resumes without restarting the exam.
- [ ] Put a sheet of paper over the lens; confirm the white/featureless view is
      reported as covered.
- [ ] Confirm a normal, lit room is not reported as covered while the student
      sits still or moves normally.
- [ ] A machine with no webcam must be refused before a proctored exam opens,
      showing the missing-camera message instead of the paper. An unproctored
      exam or a PC configured with camera monitoring off must still open.
- [ ] Set `EXAM_SHELL_CAMERA=0` (or turn camera monitoring off in `--config`) on
      one PC and confirm no camera window opens and no `camera_unavailable`
      event is recorded. Also test turning phone detection or cover detection off
      individually in the protected configuration.
- [ ] Test configured shortcut/clipboard relaxations (e.g. allow copy, block
      paste) and confirm they change behavior only after saving and restarting.
- [ ] Start an unproctored/practice exam; no camera monitor should start.
- [ ] Submit the paper and confirm the camera indicator light turns off (the
      hidden window is destroyed). Repeat after a forced exit.
- [ ] On a PC with DroidCam/Iriun or another virtual webcam installed, confirm
      the monitor opens the built-in/USB camera (its indicator light turns on),
      not the virtual device, which can return an empty black frame.
- [ ] Check the privacy notice shown on the student start screen mentions the
      camera check. Physical invigilation is still the control for phones used
      out of the webcam's view.

## 5. Offline, flaky and slow networks

- [ ] Unplug the network for two minutes during a paper, answer questions, then
      reconnect. The five-second sync must catch up without losing answers.
- [ ] Confirm the server-side watchdog does not end a `strict` sitting for a
      short network blip shorter than the configured grace period.
- [ ] Confirm a long absence (past the grace period) ends the sitting even if
      the tab was closed, and that the result is graded once.
- [ ] Test with the school's real proxy/VPN and TLS inspection; a missing
      certificate makes the shell show the offline page.

## 6. Multi-monitor and display changes

- [ ] Test the exact monitor layout in the lab: one screen, two extended
      screens, and a projector mirrored to the primary display.
- [ ] The kiosk window is on the primary display. Confirm nothing sensitive is
      left on a second display.
- [ ] If second displays must not be usable, disable them with display policy;
      do not rely on the app to cover them.
- [ ] Unplug/replug a monitor during a practice paper. The window must stay in
      front and the page must keep syncing.
- [ ] Test at the lab's real resolution and DPI scaling; the paper must remain
      usable and the countdown visible.

## 7. Shell gate and key rotation

If `EXAM_SHELL_REQUIRED=1`:

- [ ] Every lab shell has the same key from the server's `EXAM_SHELL_KEY`.
- [ ] Opening the exam URL in Edge/Chrome without the key returns the
      `exam_shell_required` error.
- [ ] Rotating the key is planned: change the server value, then re-run
      `--setup` on every PC, in that order. Old shells fail closed until updated.
- [ ] The key is treated like a password: stored in the server's secret manager,
      not in source control or the repo.
- [ ] Understand the limit: a local administrator can read the app's config and
      extract the key. For high-stakes exams, use OS kiosk mode and managed
      devices as the real boundary.

## 8. Upgrades and rollback

- [ ] The app loads the hosted web app, so paper content updates without
      reinstalling. Shell changes need a new installer.
- [ ] Keep the previous signed installer to roll back a bad release.
- [ ] Test an upgrade over the existing install on one PC; confirm the server
      URL, exam key and kiosk policy survive.
- [ ] Uninstalling keeps `%APPDATA%\eduos-exam-shell` by design (`deleteAppDataOnUninstall`
      is false). Clear it deliberately on a decommissioned PC.
- [ ] There is no mandatory-version gate yet. If the server needs a minimum
      shell version, add and test one before relying on it.

## 9. Exam-day checks

- [ ] Installer hash and signature verified on each PC.
- [ ] Server health check green; exam is active and the entry password is known.
- [ ] Time and timezone correct on every PC (the shell signature has a
      five-minute clock window).
- [ ] Invigilator board open and receiving native events (`shortcut`,
      `nav_attempt`, `new_tab`, `forced_exit`, source `shell`).
- [ ] On a webcam PC, confirm the camera monitor starts with the paper, and the
      invigilator can see a `camera_phone` test alert and its still image.
- [ ] Recovery administrator credentials and rollback scripts available.
- [ ] A spare PC imaged and tested, not assembled on the day.
