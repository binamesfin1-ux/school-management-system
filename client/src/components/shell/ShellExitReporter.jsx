import { useEffect, useRef } from 'react';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import {
  isExamShell, examShellPlatform, examShellVersion,
  readPendingExitReport, clearPendingExitReport
} from '../../utils/examShell';

// Fallback path for a forced app exit.
//
// The desktop main process normally reports the marker before login, using the
// token it encrypted with the OS keyring. When that is unavailable (older OS,
// no DPAPI, dev run) the marker survives on disk and is reported here as soon
// as the student who owns the sitting signs in. The report is deliberately
// one-way: it never blocks the page, and a failed send leaves the marker for
// the next launch.
export default function ShellExitReporter() {
  const { session } = useAuth();
  const reportedRef = useRef('');

  useEffect(() => {
    if (!isExamShell || !session || session.portal !== 'student') return undefined;
    let cancelled = false;

    (async () => {
      const pending = await readPendingExitReport();
      if (cancelled || !pending) return;
      // A shared lab PC may now be signed in as a different student. Only the
      // owner can attach the report to their sitting; leave it for the main
      // process (which has the token) or for the owner's next sign-in.
      if (pending.studentId && session.student_id && pending.studentId !== session.student_id) return;
      if (reportedRef.current === pending.reportId) return;
      reportedRef.current = pending.reportId;

      try {
        await api.post('/exams/shell/exit-report', {
          reportId: pending.reportId,
          sessionId: pending.sessionId,
          examId: pending.examId,
          reason: pending.exitHint || 'app-terminated',
          at: pending.exitAt || pending.lastAliveAt || pending.startedAt,
          startedAt: pending.startedAt,
          lastAliveAt: pending.lastAliveAt,
          appVersion: pending.appVersion || examShellVersion,
          platform: examShellPlatform || 'desktop'
        });
        clearPendingExitReport(pending.reportId);
      } catch {
        // Keep the marker: the main process or the next launch retries.
        reportedRef.current = '';
      }
    })();

    return () => { cancelled = true; };
  }, [session]);

  return null;
}
