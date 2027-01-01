import Icon from '../Icon';
import ExamActionButton from '../ExamActionButton';
import {
  examStatusMeta, examMonogram, examSubjectLabel, examAvailability,
  formatDuration, formatDateTime
} from './examUtils';

// One available/upcoming/completed paper. The action is always delegated to the
// shared ExamActionButton so the card can never offer a button the dashboard
// would not.
export default function ExamCard({ item, now }) {
  const exam = item.exam || {};
  const session = item.session;
  const status = examStatusMeta(item);
  const subject = examSubjectLabel(item);
  const duration = formatDuration(exam.durationMinutes);
  const submitted = session?.status === 'submitted';
  const released = item.resultsReleased;
  const hasScore = submitted && released && session.score != null;
  const availability = examAvailability(item, now);

  return (
    <article className={`exam-card ${status.tone}`}>
      <div className="exam-card-top">
        <span className="exam-mono" aria-hidden="true">{examMonogram(exam)}</span>
        <div className="exam-card-heading">
          <h3 className="exam-card-title">{exam.title}</h3>
          <div className="exam-card-subject">{subject}</div>
        </div>
        <span className="exam-status-tag">{status.label}</span>
      </div>

      <div className="exam-card-meta">
        {duration && (
          <span><Icon name="clock" size={13} />{duration}</span>
        )}
        {exam.questionCount > 0 && (
          <span><Icon name="clipboardList" size={13} />{exam.questionCount} questions</span>
        )}
        {exam.semester && (
          <span>
            <Icon name="calendar" size={13} />
            Sem {exam.semester}{exam.academicYear ? ` · ${exam.academicYear}` : ''}
          </span>
        )}
      </div>

      <div className="text-muted" style={{ fontSize: 12 }}>{availability}</div>

      {submitted && (
        <div className="exam-card-result">
          {hasScore ? (
            <>
              <strong className="exam-stat-accent">{session.score}%</strong>
              <span>scored on this paper</span>
            </>
          ) : released ? (
            <>
              <strong className="exam-stat-accent">—</strong>
              <span>graded, no score recorded</span>
            </>
          ) : (
            <>
              <Icon name="lock" size={14} />
              <span>
                Result hidden{item.resultsReleasedAt ? ` until ${formatDateTime(item.resultsReleasedAt)}` : ' until released'}
              </span>
            </>
          )}
        </div>
      )}

      <div className="exam-card-foot">
        <ExamActionButton item={item} now={now} />
      </div>
    </article>
  );
}
