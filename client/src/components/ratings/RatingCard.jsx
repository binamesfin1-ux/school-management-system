import Icon from '../Icon';
import StarRating from './StarRating';
import {
  CATEGORY_BY_TYPE,
  examStatus,
  formatDate,
  humanize,
  initials,
  itemSubtitle,
  serviceIcon,
  statusOf
} from '../../pages/student/ratingsUtils';

function ownAverage(myCriteria = []) {
  if (!myCriteria.length) return 0;
  return myCriteria.reduce((sum, criterion) => sum + (Number(criterion.score) || 0), 0) / myCriteria.length;
}

/**
 * One discoverable feedback target. The card keeps a fixed action/status footer
 * so a rating changing from "Not rated" to "Submitted" never makes the grid jump.
 */
export default function RatingCard({ item, targetType, onOpen }) {
  const category = CATEGORY_BY_TYPE[targetType];
  const status = statusOf(item);
  const own = ownAverage(item.myCriteria || []);
  const hasOwn = (item.myCriteria || []).length > 0;
  const aggregateCount = Number(item.ratingCount || item.count || 0);
  const aggregate = Number(item.overall || item.avg || 0);
  const exam = targetType === 'exam' ? examStatus(item) : null;
  const headingId = `rating-${targetType}-${item.targetId}`;
  const icon = targetType === 'teacher'
    ? 'user'
    : targetType === 'subject'
      ? 'bookOpen'
      : targetType === 'exam'
        ? 'fileText'
        : serviceIcon(item.serviceId);

  return (
    <article className={`fr-card fr-card--${targetType}`} aria-labelledby={headingId}>
      <div className="fr-card-top">
        <span className={`fr-card-avatar fr-card-avatar--${targetType}`} aria-hidden="true">
          {targetType === 'teacher' ? initials(item.name) : <Icon name={icon} size={20} />}
        </span>
        <div className="fr-card-identity">
          <h3 id={headingId}>{item.name}</h3>
          <p>{itemSubtitle(item, targetType)}</p>
          {targetType === 'teacher' && (item.subjects || []).length > 0 && (
            <div className="fr-card-chips" aria-label="Subjects taught">
              {item.subjects.slice(0, 3).map((subject) => (
                <span key={subject} className="fr-chip">{subject}</span>
              ))}
              {item.subjects.length > 3 && <span className="fr-chip">+{item.subjects.length - 3}</span>}
            </div>
          )}
          {targetType === 'exam' && exam && (
            <span className={`fr-exam-state fr-exam-state--${exam.tone}`}>{exam.label}</span>
          )}
        </div>
        <span className={`fr-status fr-status--${status.tone}`}>
          <span className="fr-status-dot" aria-hidden="true" />
          {status.label}
        </span>
      </div>

      <div className="fr-card-body">
        {hasOwn ? (
          <div className="fr-own-rating">
            <div className="fr-own-rating-head">
              <span>Your rating</span>
              <span className="fr-own-date">{formatDate(item.submittedAt)}</span>
            </div>
            <div className="fr-own-rating-score">
              <StarRating value={own} readOnly size="sm" />
              <strong>{own.toFixed(1)}</strong>
              <span>{item.myCriteria.length} of {(item.criteria || []).length} criteria</span>
            </div>
            {item.review && <p className="fr-review-preview">“{item.review}”</p>}
          </div>
        ) : (
          <div className="fr-card-empty">
            <Icon name={status.key === 'closed' ? 'lock' : status.key === 'unavailable' ? 'alertCircle' : 'star'} size={17} />
            <div>
              <strong>
                {status.key === 'closed'
                  ? 'Feedback is closed for your class'
                  : status.key === 'unavailable'
                    ? 'Feedback is not open yet'
                    : 'Not rated by you yet'}
              </strong>
              <span>
                {status.key === 'closed'
                  ? 'Your class cannot submit feedback in this category right now.'
                  : status.key === 'unavailable'
                    ? 'A school administrator has not published rating criteria for this category.'
                    : 'Your rating is private and can be updated later.'}
              </span>
            </div>
          </div>
        )}

        {targetType === 'teacher' ? (
          <div className="fr-private-note">
            <Icon name="lock" size={14} />
            <span>Teacher averages are private to students.</span>
          </div>
        ) : (
          <div className="fr-aggregate">
            <span className="fr-aggregate-label">Student average</span>
            {aggregateCount > 0 ? (
              <>
                <StarRating value={aggregate} readOnly size="sm" />
                <strong>{aggregate.toFixed(1)}</strong>
                <span className="fr-aggregate-count">({aggregateCount})</span>
              </>
            ) : (
              <span className="fr-aggregate-count">No ratings yet</span>
            )}
          </div>
        )}
      </div>

      <div className="fr-card-foot">
        <span className="fr-card-foot-meta">
          {category?.label}
          {targetType === 'exam' && item.semester ? ` • Semester ${item.semester}` : ''}
        </span>
        {status.canRate ? (
          <button
            type="button"
            className="fr-rate-btn"
            onClick={() => onOpen(item, targetType)}
            aria-label={`${hasOwn ? 'Edit' : 'Rate'} ${item.name}`}
          >
            {hasOwn ? 'Edit rating' : `Rate ${category?.singular || humanize(targetType).toLowerCase()}`}
            <Icon name="chevronRight" size={15} />
          </button>
        ) : (
          <button type="button" className="fr-rate-btn" disabled>
            {status.key === 'closed' ? 'Closed' : 'Unavailable'}
          </button>
        )}
      </div>
    </article>
  );
}
