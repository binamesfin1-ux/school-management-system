import { useMemo, useState } from 'react';
import Modal from '../ui/Modal';
import Icon from '../Icon';
import StarRating from './StarRating';
import { humanize, itemSubtitle, formatDate, ratingLabel } from '../../pages/student/ratingsUtils';

const REVIEW_LIMIT = 1000;

function scoreMap(myCriteria = []) {
  const map = {};
  myCriteria.forEach((criterion) => { map[criterion.name] = Number(criterion.score) || 0; });
  return map;
}

/**
 * Rating workspace. The star clicks only change local state; nothing is sent
 * until the member explicitly submits. A failed request leaves every selection
 * and the comment in place so retrying does not lose work.
 */
export default function RatingWorkspace({
  open,
  item,
  targetType,
  onClose,
  onSubmit,
  submitting = false,
  serverError = ''
}) {
  const criteria = useMemo(() => (item?.criteria || []), [item]);
  const initialScores = useMemo(() => scoreMap(item?.myCriteria || []), [item]);
  const initialReview = item?.review || '';
  const [scores, setScores] = useState(initialScores);
  const [review, setReview] = useState(initialReview);
  const [validationError, setValidationError] = useState('');

  if (!open || !item) return null;

  const isEdit = (item.myCriteria || []).length > 0;
  const selected = criteria.filter((name) => (scores[name] || 0) > 0);
  const selectedCount = selected.length;
  const changed = criteria.some((name) => (scores[name] || 0) !== (initialScores[name] || 0))
    || review !== initialReview;
  const remaining = REVIEW_LIMIT - review.length;
  // A first rating keeps the button enabled so pressing it can explain the
  // missing selection. An existing rating is disabled until something changes.
  const canSubmit = !submitting && review.length <= REVIEW_LIMIT && (!isEdit || changed);
  const errorText = validationError || serverError;

  const submit = () => {
    if (submitting) return;
    if (!selectedCount) {
      setValidationError('Choose a star rating for at least one criterion before submitting.');
      return;
    }
    if (review.length > REVIEW_LIMIT) {
      setValidationError(`Keep your comment to ${REVIEW_LIMIT} characters or fewer.`);
      return;
    }
    setValidationError('');
    onSubmit(
      selected.map((name) => ({ name, score: scores[name] })),
      review.trim()
    );
  };

  return (
    <Modal
      open={open}
      onClose={() => { if (!submitting) onClose(); }}
      title={isEdit ? 'Edit your feedback' : 'Share your feedback'}
      maxWidth={680}
      label={`${isEdit ? 'Edit feedback for' : 'Rate'} ${item.name}`}
      footer={(
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={submit}
            disabled={!canSubmit}
          >
            {submitting && <span className="spinner spinner-sm" aria-hidden="true" />}
            {submitting ? 'Submitting…' : isEdit ? 'Update rating' : 'Submit rating'}
          </button>
        </>
      )}
    >
      <div className="fr-workspace">
        <div className="fr-workspace-context">
          <span className={`fr-workspace-icon fr-workspace-icon--${targetType}`} aria-hidden="true">
            <Icon name={targetType === 'teacher' ? 'user' : targetType === 'subject' ? 'bookOpen' : targetType === 'exam' ? 'fileText' : 'briefcase'} size={20} />
          </span>
          <div className="fr-workspace-heading">
            <span className="fr-workspace-kicker">{humanize(targetType)}</span>
            <h2>{item.name}</h2>
            <p>{itemSubtitle(item, targetType)}</p>
          </div>
          {isEdit && item.submittedAt && (
            <span className="fr-workspace-date">Submitted {formatDate(item.submittedAt)}</span>
          )}
        </div>

        <div className="fr-privacy-note">
          <Icon name="lock" size={16} />
          <div>
            <strong>Your feedback is anonymous in reports.</strong>
            <span>
              Your name is not shown with this feedback. A private record prevents duplicate ratings;
              staff see anonymous comments and aggregate results. Please avoid including identifying
              details in your comment.
            </span>
          </div>
        </div>

        <div className="fr-scale" aria-hidden="true">
          <span>1 · Needs improvement</span>
          <span>5 · Excellent</span>
        </div>

        <div className="fr-criteria">
          {criteria.length === 0 ? (
            <div className="fr-workspace-message">
              No rating criteria are configured for {humanize(targetType).toLowerCase()} feedback yet.
              Ask a school administrator to publish them before you rate this item.
            </div>
          ) : criteria.map((name, index) => {
            const value = scores[name] || 0;
            const hintId = `rating-hint-${index}`;
            return (
              <div className="fr-criterion" key={name}>
                <div className="fr-criterion-head">
                  <label>{name}</label>
                  <span className={`fr-criterion-value${value ? ' is-selected' : ''}`}>
                    {value ? `${value} · ${ratingLabel(value)}` : 'Not selected'}
                  </span>
                </div>
                <StarRating
                  value={value}
                  onChange={(next) => {
                    setScores((prev) => ({ ...prev, [name]: next }));
                    setValidationError('');
                  }}
                  size="lg"
                  label={name}
                  describedBy={hintId}
                />
                <span id={hintId} className="fr-visually-hidden">
                  1 is needs improvement and 5 is excellent. Use the arrow keys to change the rating.
                </span>
              </div>
            );
          })}
        </div>

        <div className="fr-comment">
          <div className="fr-comment-head">
            <label htmlFor="rating-comment">Written feedback <span>Optional</span></label>
            <span className={`fr-counter${remaining < 0 ? ' is-over' : ''}`}>{review.length}/{REVIEW_LIMIT}</span>
          </div>
          <textarea
            id="rating-comment"
            rows={4}
            maxLength={REVIEW_LIMIT}
            value={review}
            onChange={(event) => {
              setReview(event.target.value);
              setValidationError('');
            }}
            placeholder="What went well, and what could be improved?"
            aria-describedby="rating-comment-hint"
          />
          <div id="rating-comment-hint" className="fr-comment-hint">
            Share constructive, specific feedback. Do not include your name or another person's private details.
          </div>
        </div>

        <div className="fr-workspace-requirements">
          <Icon name="checkCircle" size={15} />
          <span>
            {selectedCount
              ? `${selectedCount} of ${criteria.length} criteria rated. You can rate as many as you wish.`
              : 'Rate at least one criterion. You do not have to rate every criterion.'}
          </span>
        </div>

        {errorText && (
          <div className="fr-alert fr-alert--error" role="alert">
            <Icon name="alertCircle" size={16} />
            <span>{errorText}</span>
          </div>
        )}
      </div>
    </Modal>
  );
}
