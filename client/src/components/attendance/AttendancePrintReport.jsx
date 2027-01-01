import {
  STATUS_ORDER, formatDateTime, formatLongDate, formatRange, statusMeta
} from './attendanceUtils';

function pct(part, total) {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/**
 * A print-only document. It is rendered on screen but hidden by CSS, and the
 * print stylesheet switches every other element off, so "Print report" produces
 * a clean paper copy of exactly the period and figures currently on screen.
 */
export default function AttendancePrintReport({ meta, summary, previous, records, range }) {
  const counts = summary || {};
  const total = counts.total || 0;
  const rate = counts.attendanceRate;
  const rows = [...records].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const student = meta?.student;
  const context = [
    meta?.academicYear?.name && `Academic year: ${meta.academicYear.name}`,
    meta?.term?.name && `Term: ${meta.term.name}`,
    meta?.semester?.name && `Semester: ${meta.semester.name}`
  ].filter(Boolean);

  return (
    <div className="att-print" aria-hidden="true">
      <header className="att-print-head">
        <div>
          <div className="att-print-school">{meta?.school?.name || 'School'}</div>
          <h1>Student attendance report</h1>
          <p>{formatRange(range.from, range.to)}</p>
        </div>
        <div className="att-print-generated">
          <span>Generated</span>
          <strong>{formatDateTime(meta?.generatedAt) || formatLongDate(range.to)}</strong>
        </div>
      </header>

      <section className="att-print-student">
        <div>
          <span>Student</span>
          <strong>{student?.name || '—'}</strong>
        </div>
        <div>
          <span>Student ID</span>
          <strong>{student?.studentId || '—'}</strong>
        </div>
        <div>
          <span>Class</span>
          <strong>
            {[student?.grade, student?.section].filter(Boolean).join(' ') || '—'}
            {student?.stream ? ` · ${student.stream}` : ''}
          </strong>
        </div>
        {context.map(line => (
          <div key={line}><span>Context</span><strong>{line}</strong></div>
        ))}
      </section>

      <section className="att-print-stats">
        <div>
          <span>Attendance rate</span>
          <strong>{rate != null ? `${rate}%` : '—'}</strong>
        </div>
        <div>
          <span>Recorded sessions</span>
          <strong>{total}</strong>
        </div>
        <div>
          <span>Attended</span>
          <strong>{counts.attended ?? 0}</strong>
        </div>
        <div>
          <span>Absent</span>
          <strong>{counts.absent ?? 0}</strong>
        </div>
      </section>

      <section className="att-print-section">
        <h2>Status breakdown</h2>
        <table className="att-print-table">
          <thead>
            <tr><th>Status</th><th>Recorded</th><th>Share of period</th></tr>
          </thead>
          <tbody>
            {STATUS_ORDER.map((status) => (
              <tr key={status}>
                <td>{statusMeta(status).label}</td>
                <td>{counts[status] ?? 0}</td>
                <td>{pct(counts[status] ?? 0, total)}%</td>
              </tr>
            ))}
            <tr className="is-total">
              <td>Total recorded</td>
              <td>{total}</td>
              <td>100%</td>
            </tr>
          </tbody>
        </table>
        <p className="att-print-method">
          Attendance rate = attended ÷ total recorded sessions. Attended combines present,
          late, excused, granted leave and approved absence, matching the official student
          dashboard. Unrecorded days are not counted as absences.
        </p>
        {previous?.attendanceRate != null && total > 0 && (
          <p className="att-print-method">
            Previous comparable period ({formatRange(previous.from, previous.to)}):{' '}
            {previous.attendanceRate}% across {previous.total} recorded session{previous.total === 1 ? '' : 's'}.
          </p>
        )}
      </section>

      <section className="att-print-section">
        <h2>Recorded days</h2>
        {rows.length === 0 ? (
          <p>No attendance was recorded in this period.</p>
        ) : (
          <table className="att-print-table att-print-days">
            <thead>
              <tr><th>Date</th><th>Status</th><th>Note</th></tr>
            </thead>
            <tbody>
              {rows.map((record, i) => (
                <tr key={record._id || `${record.date}-${i}`}>
                  <td>{formatLongDate(record.date)}</td>
                  <td>{statusMeta(record.status).label}</td>
                  <td>{record.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {meta?.truncated && (
          <p className="att-print-method">
            The day list is limited to the most recent records in this range. Summary figures use
            every record in the period.
          </p>
        )}
      </section>

      <footer className="att-print-foot">
        <span>Official school attendance record · {meta?.school?.name || ''}</span>
        <span>{meta?.student?.studentId ? `Student ${meta.student.studentId}` : ''}</span>
      </footer>
    </div>
  );
}
