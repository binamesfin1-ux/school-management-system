# Windows kiosk deployment for Exam Center

The shell blocks app switching inside its own window, but only Windows can stop
`Alt+Tab`, the Windows key, Task Manager and a second desktop. This guide turns
a normal lab PC into an exam-only machine around the app.

> Test every step on one spare PC first. Shell Launcher and policy changes can
> leave an account unable to sign in normally, so keep a local administrator
> account for recovery.

## 1. Choose the lock

| Windows edition | Recommended control | What it gives you |
|---|---|---|
| Enterprise / Education / IoT Enterprise | **Shell Launcher v2** | The exam app replaces Explorer as the account's shell. `Alt+Tab`, Win, Task Manager and the desktop are outside the account. |
| Pro | **Assigned Access** with the packaged/Edge kiosk, or policy-only hardening | Policy hardening plus the app-level block. A true Win32 shell replacement is not supported on Pro. |
| Home | Policy hardening only | Best-effort; use managed hardware or a different edition for high-stakes exams. |

Shell Launcher is configured per user account. Create a dedicated local account
for exams, for example `examcenter`, with **no administrator rights**.

```powershell
# Run in an elevated PowerShell on the lab PC.
$examUser = 'examcenter'
$examExe  = 'C:\Program Files\Exam Center\Exam Center.exe'

New-LocalUser -Name $examUser -NoPassword -AccountNeverExpires
Add-LocalGroupMember -Group 'Users' -Member $examUser
```

Then install the shell per machine:

```powershell
cd desktop\deployment
.\shell-launcher.ps1 -User $examUser -Executable $examExe
```

`shell-launcher.ps1` resolves the account SID, enables Shell Launcher, and sets
the app as that account's shell. Windows restarts the shell if the process
exits. To undo it during roll-out, run `.\shell-launcher.ps1 -Remove -User
$examUser`.

Microsoft's WMI class behind the script is `WESL_UserSetting` in
`root/standardcimv2/embedded`. It is available on the editions in the table
above; on Pro/Home the call fails and you should use Assigned Access or the
policy script instead.

## 2. Harden the exam account with policy

Run the policy script while the exam account is the one being configured:

```powershell
cd desktop\deployment
.\kiosk-policy.ps1 -User $examUser
```

It disables the everyday escape hatches for that account:

- Task Manager (`DisableTaskMgr`)
- lock, change-password and sign-out commands
- Windows-key hotkeys (`NoWinKeys`)
- Run, Search, Control Panel, Explorer context menus and tray menus
- Sticky Keys / Filter Keys / Toggle Keys shortcuts
- Fast user switching
- screensaver and sleep while a paper is open (set by the school's power plan)

It deliberately does **not** try to block `Ctrl+Alt+Del`: Windows reserves that
combination for the secure attention sequence. With Task Manager and the
lock/sign-out options disabled, it no longer offers a way out of the exam.

The script writes machine policy under `HKLM` and current-user policy under
`HKCU` for the account you run it as. For a shared lab image, apply it in the
image's audit mode or through Group Policy / Intune so it survives re-imaging.

## 3. Put the app in front of the account

1. Install `ExamCenter-<version>-setup.exe` per machine.
2. Sign in as the exam account.
3. Run `"C:\Program Files\Exam Center\Exam Center.exe" --setup`, enter the
   school server address and, if IT provided one, the exam key. If IT provided
   a protected configuration, also run `--config` (or click **Admin
   configuration** on the login screen) to apply/import it and keep the admin
   password in the school's password manager.
4. Confirm the app opens the exam list and a practice paper under the intended
   kiosk, shortcut, clipboard and camera policy.
5. Reboot and confirm the account lands in the app, not Explorer.

If you use Shell Launcher plus the setup screen, the account can still reach the
setup window. Complete setup before enabling Shell Launcher, then re-enable it.

## 4. Server-side "shell required" gate

Policy can be bypassed by a student who starts a normal browser on another
machine and opens the exam URL. To make the server refuse that, enable the gate:

```env
EXAM_SHELL_REQUIRED=1
EXAM_SHELL_KEY=<a long random value, at least 8 characters>
```

Enter the same key on each shell's setup screen (or set `EXAM_SHELL_KEY` in the
app's environment). The shell adds a signed header to every request to the
school's origin; the server checks the HMAC, a five-minute clock window and a
one-use nonce. A browser without the key gets:

```json
{ "error": "This exam can only be taken in the Exam Center app...", "code": "exam_shell_required" }
```

The key is stored on the lab PC, so this stops the ordinary bypass, not a
student with local administrator rights. For cryptographic device attestation,
move to per-device certificates or mTLS in a later phase.

The replay cache is held in the API process. If the school runs several API
instances behind a load balancer, enable sticky sessions for the exam endpoints
or replace the cache with a shared store; otherwise a replayed request could
land on an instance that has not seen its nonce.

## 5. Verify before an exam

- Sign in as a student, open a paper, then press `Alt+Tab`, `Win+D`, `Alt+F4`
  and `Ctrl+Shift+Esc`. The window must stay in front and the invigilator board
  must show the blocked attempts.
- Open Task Manager from `Ctrl+Alt+Del`: it must not open.
- End the app with Task Manager, reopen it, and confirm the invigilator board
  records a `forced_exit` once (the shell retries the marker until confirmed).
- Reboot during a paper: the shutdown path flushes answers, the next launch
  reports the forced exit and reopens that student's paper directly. While the
  paper is in progress, BnexusAI must answer with `exam_in_progress` even from a
  normal browser.
- Open the exam URL in Edge/Chrome on a machine without the key and confirm the
  gate refuses it.
- Unplug the network during a paper, answer a few questions, reconnect and
  confirm the five-second sync catches up.
- Test on every monitor arrangement used in the lab. The window is kiosk on the
  primary display; if a second display should not be usable, disable it with the
  school's display policy rather than relying on the window.

## 6. Recovery

- Keep a local administrator account with Shell Launcher **not** applied.
- To remove the policy quickly: `.\kiosk-policy.ps1 -User examcenter -Remove`
  and `.\shell-launcher.ps1 -Remove -User examcenter`.
- If the app will not start, sign in as the administrator, run
  `"Exam Center.exe" --setup`, and check `%APPDATA%\eduos-exam-shell\shell-config.json`.
  If the protected configuration is locked or rejected, run
  `"Exam Center.exe" --config` and enter the admin password; if it is lost, an
  OS administrator must delete `%APPDATA%\eduos-exam-shell\exam-center.examconfig`
  and recreate or re-import the configuration.
- Forced-exit markers live in `%APPDATA%\eduos-exam-shell\active-sitting.json`. The
  shell deletes one only after the server confirms it; a permanent marker means
  the server/network rejected the report and should be investigated, not
  deleted by hand.
