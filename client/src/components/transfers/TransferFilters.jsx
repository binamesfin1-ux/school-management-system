import Icon from '../Icon';
import { STATUS_META } from './transferUtils';

const STATUS_LABEL = Object.fromEntries(
  Object.entries(STATUS_META).map(([value, meta]) => [value, meta.label])
);

// A compact, fully-labelled filter grid. `chips` is built by the page from the
// same filter object, so what is shown above the table always matches what was
// sent to the API.
export default function TransferFilters({
  open, onToggle, filters, meta = {}, onChange, onReset, chips = [], onRemoveChip
}) {
  const reasonOptions = meta.reasons || [];
  const destinations = meta.destinations || [];
  const grades = [...(meta.grades || [])].filter((g) => g != null).sort((a, b) => a - b);
  const sections = [...new Set((meta.sections || []).filter(Boolean))].sort();
  const years = meta.years || [];
  const set = (key, value) => onChange(key, value);

  return (
    <div className="tf-filters-wrap">
      <div className="tf-filter-bar">
        <button
          type="button"
          className={`btn btn-outline btn-sm tf-filter-toggle${open ? ' tf-filter-toggle-open' : ''}`}
          onClick={onToggle}
          aria-expanded={open}
          aria-controls="tf-filter-grid"
        >
          <Icon name="filter" size={14} /> Filters
          {chips.length > 0 && <span className="tf-filter-count">{chips.length}</span>}
        </button>
        {chips.length > 0 && (
          <button type="button" className="tf-link-btn" onClick={onReset}>
            Clear all
          </button>
        )}
      </div>

      {open && (
        <div id="tf-filter-grid" className="tf-filter-grid">
          <div className="tf-field">
            <label htmlFor="tf-filter-status">Status</label>
            <select id="tf-filter-status" value={filters.status || ''} onChange={(e) => set('status', e.target.value)}>
              <option value="">All statuses</option>
              <option value="released,info_requested,failed">Awaiting receiving school (all)</option>
              {Object.entries(STATUS_LABEL).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-direction">Direction</label>
            <select id="tf-filter-direction" value={filters.direction || ''} onChange={(e) => set('direction', e.target.value)}>
              <option value="">All directions</option>
              <option value="outgoing">Outgoing</option>
              <option value="incoming">Incoming</option>
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-destination">Destination school</label>
            <select id="tf-filter-destination" value={filters.destinationSchoolId || ''} onChange={(e) => set('destinationSchoolId', e.target.value)}>
              <option value="">Any destination</option>
              {destinations.map((school) => (
                <option key={school._id} value={school._id}>{school.name}</option>
              ))}
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-grade">Grade</label>
            <select id="tf-filter-grade" value={filters.grade || ''} onChange={(e) => set('grade', e.target.value)}>
              <option value="">All grades</option>
              {grades.map((grade) => <option key={grade} value={grade}>Grade {grade}</option>)}
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-section">Section</label>
            <select id="tf-filter-section" value={filters.section || ''} onChange={(e) => set('section', e.target.value)}>
              <option value="">All sections</option>
              {sections.map((section) => <option key={section} value={section}>Section {section}</option>)}
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-reason">Reason</label>
            <select id="tf-filter-reason" value={filters.reason || ''} onChange={(e) => set('reason', e.target.value)}>
              <option value="">All reasons</option>
              {reasonOptions.map((reason) => <option key={reason.value} value={reason.value}>{reason.label}</option>)}
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-initiator">Initiated by</label>
            <select id="tf-filter-initiator" value={filters.initiatedBy || ''} onChange={(e) => set('initiatedBy', e.target.value)}>
              <option value="">Anyone</option>
              <option value="registrar">Registrar</option>
              <option value="director">Director</option>
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-year">Request year</label>
            <select id="tf-filter-year" value={filters.year || ''} onChange={(e) => set('year', e.target.value)}>
              <option value="">Any year</option>
              {years.map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-from">Requested from</label>
            <input id="tf-filter-from" type="date" value={filters.from || ''} onChange={(e) => set('from', e.target.value)} />
          </div>
          <div className="tf-field">
            <label htmlFor="tf-filter-to">Requested to</label>
            <input id="tf-filter-to" type="date" value={filters.to || ''} onChange={(e) => set('to', e.target.value)} />
          </div>
        </div>
      )}

      {chips.length > 0 && (
        <div className="tf-chips" aria-label="Active filters">
          {chips.map((chip) => (
            <span key={chip.key} className="tf-chip">
              <span>{chip.label}</span>
              <button type="button" onClick={() => onRemoveChip(chip.key)} aria-label={`Remove filter ${chip.label}`}>
                <Icon name="x" size={12} />
              </button>
            </span>
          ))}
          <button type="button" className="tf-link-btn" onClick={onReset}>Reset</button>
        </div>
      )}
    </div>
  );
}
