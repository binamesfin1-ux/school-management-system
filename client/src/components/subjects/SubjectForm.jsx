import { useId } from 'react';
import Icon from '../Icon';
import { GENERAL_STREAM_LABEL, gradeOptions, usageOf } from './subjectUtils';

const STREAM_OPTIONS = [
  { value: '', label: GENERAL_STREAM_LABEL },
  { value: 'Natural Science', label: 'Natural Science' },
  { value: 'Social Science', label: 'Social Science' }
];

function FieldError({ id, message }) {
  if (!message) return null;
  return <div id={id} className="subjects-field-error" role="alert">{message}</div>;
}

export default function SubjectForm({
  value,
  onChange,
  onSubmit,
  onCancel,
  error,
  fieldErrors = {},
  submitLabel = 'Save subject',
  mode = 'create',
  facets,
  current,
  dependencies,
  busy = false
}) {
  const id = useId();
  const nameId = `${id}-name`;
  const gradeId = `${id}-grade`;
  const streamId = `${id}-stream`;
  const eesId = `${id}-ees`;
  const usage = usageOf({ usage: dependencies });
  const gradeNumber = Number(value.gradeLevel);
  const lowerGrade = value.gradeLevel !== ''
    && Number.isInteger(gradeNumber)
    && gradeNumber >= 0
    && gradeNumber <= 10;
  // Keep the picker inside the API's supported range, but still show an
  // existing legacy grade so an edit can preserve or correct it.
  const gradeChoices = gradeOptions(facets).filter((grade) => grade >= 0 && grade <= 13);
  if (value.gradeLevel !== '' && Number.isInteger(gradeNumber) && !gradeChoices.includes(gradeNumber)) {
    gradeChoices.push(gradeNumber);
    gradeChoices.sort((a, b) => a - b);
  }
  const legacyStream = value.stream
    && !STREAM_OPTIONS.some((stream) => stream.value === value.stream)
    ? value.stream
    : '';
  const placementChanged = mode === 'edit' && current
    && (String(value.gradeLevel) !== String(current.gradeLevel)
      || String(value.stream || '') !== String(current.stream || ''));

  return (
    <form className="subjects-form" onSubmit={onSubmit} noValidate>
      <div className="subjects-form-grid">
        <div className="subjects-form-field is-wide">
          <label htmlFor={nameId}>Subject name <span aria-hidden="true">*</span></label>
          <input
            id={nameId}
            value={value.name}
            onChange={(event) => onChange({ ...value, name: event.target.value })}
            placeholder="e.g. Mathematics"
            autoComplete="off"
            maxLength={120}
            aria-invalid={!!fieldErrors.name}
            aria-describedby={fieldErrors.name ? `${nameId}-error` : undefined}
            autoFocus
          />
          <FieldError id={`${nameId}-error`} message={fieldErrors.name} />
        </div>

        <div className="subjects-form-field">
          <label htmlFor={gradeId}>Grade <span aria-hidden="true">*</span></label>
          <select
            id={gradeId}
            value={value.gradeLevel}
            onChange={(event) => {
              const grade = event.target.value;
              onChange({
                ...value,
                gradeLevel: grade,
                // Streams are only meaningful above Grade 10. Clearing the
                // stream here prevents a stale value from being saved after a
                // grade change.
                stream: Number(grade) <= 10 ? '' : value.stream
              });
            }}
            aria-invalid={!!fieldErrors.gradeLevel}
            aria-describedby={fieldErrors.gradeLevel ? `${gradeId}-error` : undefined}
          >
            <option value="">Select a grade</option>
            {gradeChoices.map((grade) => (
              <option key={grade} value={grade}>Grade {grade}</option>
            ))}
          </select>
          <FieldError id={`${gradeId}-error`} message={fieldErrors.gradeLevel} />
        </div>

        <div className="subjects-form-field">
          <label htmlFor={streamId}>Stream</label>
          <select
            id={streamId}
            value={value.stream}
            onChange={(event) => onChange({ ...value, stream: event.target.value })}
            aria-invalid={!!fieldErrors.stream}
            aria-describedby={`${streamId}-help${fieldErrors.stream ? ` ${streamId}-error` : ''}`}
          >
            {STREAM_OPTIONS.map((stream) => (
              <option key={stream.value} value={stream.value}>{stream.label}</option>
            ))}
            {legacyStream && (
              <option value={legacyStream}>{legacyStream} (legacy value)</option>
            )}
          </select>
          <div id={`${streamId}-help`} className="subjects-field-help">
            {lowerGrade
              ? 'Grades 10 and below use general subjects; streams apply to Grade 11 and above.'
              : 'Leave this as General / No stream when the subject applies to every stream.'}
          </div>
          <FieldError id={`${streamId}-error`} message={fieldErrors.stream} />
        </div>

        <div className="subjects-form-field is-wide">
          <div className="subjects-ees-toggle">
            <input
              id={eesId}
              type="checkbox"
              checked={!!value.isEes}
              onChange={(event) => onChange({ ...value, isEes: event.target.checked })}
              aria-invalid={!!fieldErrors.isEes}
              aria-describedby={`${eesId}-help${fieldErrors.isEes ? ` ${eesId}-error` : ''}`}
            />
            <div>
              <label htmlFor={eesId}>Decisive subject</label>
              <p id={`${eesId}-help`}>
                Decisive designation determines whether this subject participates in the school&apos;s
                decisive pass/fail calculation. It applies to this grade/stream configuration.
              </p>
              <FieldError id={`${eesId}-error`} message={fieldErrors.isEes} />
            </div>
          </div>
        </div>
      </div>

      {mode === 'edit' && usage.total > 0 && (
        <div className="subjects-form-warning">
          <Icon name="alertTriangle" size={16} />
          <div>
            <strong>This configuration is already in use.</strong>
            <span>
              {usage.total} linked record{usage.total === 1 ? '' : 's'} reference it. Changing this designation
              affects future decisive calculations; historical results are not recalculated automatically.
              {placementChanged && ' Moving it to another grade or stream is blocked while it is in use.'}
            </span>
          </div>
        </div>
      )}

      {error && (
        <div className="alert alert-error subjects-form-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="subjects-form-actions">
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </button>
        <button className="btn btn-ghost" type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}
