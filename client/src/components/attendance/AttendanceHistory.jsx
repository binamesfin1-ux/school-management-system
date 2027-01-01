import { useEffect, useMemo, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import DayDetails from './DayDetails';
import {
  STATUS_ORDER, formatDateTime, formatLongDate, formatShortDate,
  parseYmd, statusMeta
} from './attendanceUtils';

const PAGE_SIZE = 8;

function recordMatches(record, query) {
  if (!query) return true;
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const meta = statusMeta(record.status);
  const haystack = [
    record.date,
    formatLongDate(record.date),
    formatShortDate(record.date),
    meta.label,
    record.status,
    record.reason || ''
  ].join(' ').toLowerCase();
  return haystack.includes(needle);
}

function weekday(value) {
  const d = parseYmd(value);
  if (!d) return '';
  return d.toLocaleDateString(undefined, { weekday: 'short' });
}

export default function AttendanceHistory({
  records = [],
  summary,
  loading = false,
  error = '',
  onRetry,
  range,
  detailRecord,
  onOpenDetail,
  onCloseDetail
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [sort, setSort] = useState('desc');
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [query, status, sort, records]);

  const filtered = useMemo(() => {
    const rows = records.filter(record =>
      (status === 'all' || record.status === status) && recordMatches(record, query)
    );
    return rows.sort((a, b) => {
      const dateCmp = String(a.date).localeCompare(String(b.date));
      const timeCmp = String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      const cmp = dateCmp || timeCmp;
      return sort === 'asc' ? cmp : -cmp;
    });
  }, [records, status, query, sort]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const start = (safePage - 1) * PAGE_SIZE;
  const visible = filtered.slice(start, start + PAGE_SIZE);
  const hasFilters = query.trim() !== '' || status !== 'all';
  const detailRecords = detailRecord
    ? records.filter(record => record.date === detailRecord.date)
    : [];

  function clearFilters() {
    setQuery('');
    setStatus('all');
  }

  return (
    <section className="att-panel att-history" aria-labelledby="att-history-title">
      <header className="att-panel-head att-history-head">
        <div>
          <div className="att-panel-kicker"><Icon name="clipboardList" size={15} /> Every recorded day</div>
          <h2 id="att-history-title" className="att-panel-title">Attendance history</h2>
          <p className="att-panel-sub">
            {summary?.total
              ? `${summary.total} recorded session${summary.total === 1 ? '' : 's'} in this period.`
              : 'Search and filter the days recorded in this period.'}
          </p>
        </div>
        {range?.from && (
          <span className="att-history-count">
            <strong>{summary?.total ?? 0}</strong>
            <span>sessions</span>
          </span>
        )}
      </header>

      <div className="att-history-toolbar">
        <div className="att-search">
          <Icon name="search" size={15} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search a date, status or note…"
            aria-label="Search attendance history"
          />
          {query && (
            <button type="button" className="att-search-clear" onClick={() => setQuery('')} aria-label="Clear search">
              <Icon name="x" size={13} />
            </button>
          )}
        </div>

        <label className="att-select">
          <span className="sr-only">Filter by status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="all">All statuses</option>
            {STATUS_ORDER.map((value) => (
              <option key={value} value={value}>{statusMeta(value).label}</option>
            ))}
          </select>
          <Icon name="chevronDown" size={14} />
        </label>

        <button
          type="button"
          className="btn btn-ghost btn-sm att-sort"
          onClick={() => setSort(s => (s === 'desc' ? 'asc' : 'desc'))}
          aria-label={`Sort by date ${sort === 'desc' ? 'oldest first' : 'newest first'}`}
        >
          <Icon name="calendar" size={14} />
          {sort === 'desc' ? 'Newest first' : 'Oldest first'}
        </button>

        {hasFilters && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>
            Reset
          </button>
        )}
      </div>

      {summary?.truncated && (
        <div className="att-history-note">
          <Icon name="helpCircle" size={14} />
          The list is limited to the most recent {records.length.toLocaleString()} records in this range.
          The summary above is calculated from every record.
        </div>
      )}

      {error && (
        <div className="att-inline-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{error}</span>
          {onRetry && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>
              <Icon name="refresh" size={13} /> Retry
            </button>
          )}
        </div>
      )}

      {error && records.length === 0 ? null : loading && records.length === 0 ? (
        <div className="att-history-loading" role="status" aria-live="polite">
          {Array.from({ length: 5 }, (_, i) => (
            <div key={i} className="att-history-skeleton" />
          ))}
          <span className="sr-only">Loading attendance history</span>
        </div>
      ) : visible.length === 0 ? (
        <div className="att-history-empty">
          <span className="att-history-empty-icon"><Icon name="calendar" size={22} /></span>
          <h3>{hasFilters ? 'No records match your filters' : 'No attendance recorded in this period'}</h3>
          <p>
            {hasFilters
              ? 'Try a different status or search term, or reset the filters to see every recorded day.'
              : 'Unrecorded days are not counted as absences. Your history will appear once your school records a session.'}
          </p>
          {hasFilters ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Reset filters</button>
          ) : range?.from ? (
            <span className="att-history-empty-range">{range.from} – {range.to}</span>
          ) : null}
        </div>
      ) : (
        <>
          <div className="att-history-table" role="table" aria-label="Attendance history">
            <div className="att-history-row att-history-row-head" role="row">
              <span role="columnheader">Date</span>
              <span role="columnheader">Status</span>
              <span role="columnheader">Note</span>
              <span role="columnheader">Recorded</span>
              <span role="columnheader" className="sr-only">Details</span>
            </div>
            {visible.map((record) => {
              const meta = statusMeta(record.status);
              return (
                <div key={record._id || `${record.date}-${record.status}`} className="att-history-row" role="row">
                  <span role="cell" className="att-history-date">
                    <span className="att-history-day">{parseYmd(record.date)?.getDate() ?? '—'}</span>
                    <span>
                      <strong>{formatShortDate(record.date)}</strong>
                      <em>{weekday(record.date)}</em>
                    </span>
                  </span>
                  <span role="cell">
                    <span className={`att-status att-tone-${meta.tone}`}>
                      <Icon name={meta.icon} size={12} /> {meta.label}
                    </span>
                  </span>
                  <span role="cell" className={`att-history-reason${record.reason ? '' : ' is-empty'}`}>
                    {record.reason || 'No note'}
                  </span>
                  <span role="cell" className="att-history-recorded">
                    {formatDateTime(record.createdAt) || '—'}
                  </span>
                  <span role="cell" className="att-history-action">
                    <button
                      type="button"
                      className="att-icon-btn"
                      onClick={() => onOpenDetail(record)}
                      aria-label={`View details for ${formatLongDate(record.date)}`}
                    >
                      <Icon name="chevronRight" size={15} />
                    </button>
                  </span>
                </div>
              );
            })}
          </div>

          <div className="att-history-foot">
            <span>
              Showing {start + 1}–{Math.min(start + PAGE_SIZE, filtered.length)} of {filtered.length}
              {hasFilters ? ` filtered (${records.length} total)` : ''}
            </span>
            <div className="att-pager">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={safePage <= 1}
                onClick={() => setPage(p => Math.max(1, p - 1))}
              >
                <Icon name="chevronLeft" size={13} /> Prev
              </button>
              <span className="att-pager-label">{safePage} / {pageCount}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={safePage >= pageCount}
                onClick={() => setPage(p => Math.min(pageCount, p + 1))}
              >
                Next <Icon name="chevronRight" size={13} />
              </button>
            </div>
          </div>
        </>
      )}

      <Modal
        open={Boolean(detailRecord)}
        onClose={onCloseDetail}
        title={detailRecord ? formatLongDate(detailRecord.date) : 'Day details'}
        maxWidth={560}
      >
        {detailRecord && (
          <DayDetails date={detailRecord.date} records={detailRecords} />
        )}
      </Modal>
    </section>
  );
}
