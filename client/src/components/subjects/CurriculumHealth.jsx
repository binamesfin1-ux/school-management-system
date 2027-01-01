import Icon from '../Icon';
import { EmptyState } from '../ui/States';
import { severityClass, severityLabel } from './subjectUtils';

function issueScope(issue) {
  const parts = [];
  if (issue.gradeLevel !== undefined && issue.gradeLevel !== null && issue.gradeLevel !== '') {
    parts.push(`Grade ${issue.gradeLevel}`);
  }
  if (issue.stream) parts.push(issue.stream);
  if (issue.subjectName) parts.push(issue.subjectName);
  return parts.join(' · ');
}

export default function CurriculumHealth({ diagnostics = [], truncated = false, onOpenSubject }) {
  const errors = diagnostics.filter((issue) => issue.severity === 'error').length;
  const warnings = diagnostics.filter((issue) => issue.severity === 'warning').length;
  const info = diagnostics.filter((issue) => issue.severity === 'info').length;

  if (!diagnostics.length) {
    return (
      <div className="subjects-health-empty">
        <EmptyState
          icon="checkCircle"
          title="No configuration issues detected"
          hint="Grades, streams, decisive subject settings and the dependencies we can verify from existing records look consistent."
        />
      </div>
    );
  }

  return (
    <div className="subjects-health">
      <div className="subjects-health-summary">
        <div className="subjects-health-count is-error">
          <span>Critical</span>
          <strong>{errors}</strong>
        </div>
        <div className="subjects-health-count is-warning">
          <span>Needs attention</span>
          <strong>{warnings}</strong>
        </div>
        <div className="subjects-health-count is-info">
          <span>Information</span>
          <strong>{info}</strong>
        </div>
        <div className="subjects-health-message">
          <Icon name="shield" size={18} />
          <p>
            These checks use existing subject, student, timetable, exam, marks and teacher-assignment
            records. Nothing is labelled invalid merely because an optional field is empty.
          </p>
        </div>
      </div>

      <div className="subjects-health-list" role="list">
        {diagnostics.map((issue) => {
          const scope = issueScope(issue);
          return (
            <article key={issue.id} className={`subjects-health-issue ${severityClass(issue.severity)}`} role="listitem">
              <div className="subjects-health-icon" aria-hidden="true">
                <Icon name={issue.severity === 'error' ? 'alertCircle' : issue.severity === 'warning' ? 'alertTriangle' : 'info'} size={18} />
              </div>
              <div className="subjects-health-main">
                <div className="subjects-health-title-row">
                  <h3>{issue.title}</h3>
                  <span className={`subjects-severity ${severityClass(issue.severity)}`}>
                    {severityLabel(issue.severity)}
                  </span>
                </div>
                {scope && <div className="subjects-health-scope">{scope}</div>}
                <p>{issue.detail}</p>
                {issue.action && (
                  <div className="subjects-health-action">
                    <span>Recommended action:</span> {issue.action}
                  </div>
                )}
              </div>
              {issue.subjectId && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm subjects-health-open"
                  onClick={() => onOpenSubject?.(issue.subjectId)}
                >
                  Open subject <Icon name="chevronRight" size={14} />
                </button>
              )}
            </article>
          );
        })}
      </div>

      {truncated && (
        <div className="subjects-health-truncated">
          Showing the first {diagnostics.length} issues. Use the grade and stream matrix to inspect a
          specific grade or stream, or open a subject to see the issues attached to it.
        </div>
      )}
    </div>
  );
}
