import Icon from '../Icon';
import RowMenu from '../ui/RowMenu';
import { EmptyState, ErrorState } from '../ui/States';
import TransferStatusBadge from './TransferStatusBadge';
import {
  directionOf, formatDate, initialsOf, nextActionText, placementOf, relativeTime
} from './transferUtils';

function SortHeader({ label, field, sort, sortDir, onSort, className = '' }) {
  const active = sort === field;
  return (
    <th className={className} aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className={`tf-sort${active ? ' tf-sort-active' : ''}`} onClick={() => onSort(field)}>
        <span>{label}</span>
        <Icon name={active && sortDir === 'asc' ? 'chevronDown' : 'chevronDown'} size={12} className={`tf-sort-icon${active ? ` tf-sort-${sortDir}` : ''}`} />
      </button>
    </th>
  );
}

function SchoolRoute({ transfer, schoolId, schools }) {
  const outgoing = directionOf(transfer, schoolId) === 'outgoing';
  const origin = transfer.sourceSchoolName
    || schools.find((s) => String(s._id) === String(transfer.sourceSchoolId))?.name || '—';
  const destination = transfer.destinationSchoolName
    || schools.find((s) => String(s._id) === String(transfer.destinationSchoolId))?.name || '—';
  return (
    <div className="tf-route">
      <span className={`tf-direction tf-direction-${outgoing ? 'outgoing' : 'incoming'}`}>
        {outgoing ? 'Outgoing' : 'Incoming'}
      </span>
      <span className="tf-route-schools">
        <span>{origin}</span>
        <Icon name="chevronRight" size={12} />
        <strong>{destination}</strong>
      </span>
    </div>
  );
}

function rowActions(transfer, { schoolId, isDirector, isRegistrar, adminId, onOpen, onAction }) {
  const outgoing = String(transfer.sourceSchoolId) === String(schoolId);
  const items = [{ label: 'View details', icon: 'eye', onClick: () => onOpen(transfer) }];
  if (transfer.processing) return items;
  if (isDirector && outgoing && transfer.status === 'pending' && String(transfer.requestedBy) !== String(adminId)) {
    items.push({ label: 'Release student', icon: 'send', onClick: () => onAction('release', transfer) });
    items.push({ label: 'Reject request', icon: 'x', danger: true, onClick: () => onAction('reject', transfer) });
  }
  if (isRegistrar && !outgoing && transfer.status === 'released') {
    items.push({ label: 'Accept transfer', icon: 'checkCircle', onClick: () => onAction('accept', transfer) });
    items.push({ label: 'Request information', icon: 'helpCircle', onClick: () => onAction('requestInfo', transfer) });
    items.push({ label: 'Decline transfer', icon: 'x', danger: true, onClick: () => onAction('decline', transfer) });
  } else if (isRegistrar && !outgoing && transfer.status === 'info_requested') {
    items.push({ label: 'Decline transfer', icon: 'x', danger: true, onClick: () => onAction('decline', transfer) });
  }
  if ((isRegistrar || isDirector) && outgoing && transfer.status === 'info_requested') {
    items.push({ label: 'Provide information', icon: 'comment', onClick: () => onAction('respondInfo', transfer) });
  }
  if (isRegistrar && !outgoing && transfer.status === 'failed') {
    items.push({ label: 'Retry enrollment', icon: 'refresh', onClick: () => onAction('retry', transfer) });
  }
  if (outgoing && (isDirector || (isRegistrar && transfer.status === 'pending'))
    && ['pending', 'released', 'info_requested'].includes(transfer.status)) {
    items.push({ label: 'Cancel transfer', icon: 'trash', danger: true, onClick: () => onAction('cancel', transfer) });
  }
  return items;
}

export default function TransferRegister({
  transfers = [], schools = [], loading, error, total = 0, page = 1, pages = 1, limit = 15,
  sort = 'recent', sortDir = 'desc', onSort, onPage, onPageSize, onOpen, onNew, onRetry,
  canCreate, schoolId, isDirector, isRegistrar, adminId, onAction,
  filtersActive, onClearFilters, directionFilter = ''
}) {
  const from = total === 0 ? 0 : (page - 1) * limit + 1;
  const to = Math.min(total, page * limit);

  const empty = () => {
    if (filtersActive) {
      return (
        <EmptyState
          icon="search"
          title="No transfers match your filters."
          hint="Adjust the filters or clear them to see the full register."
          action={<button type="button" className="btn btn-outline btn-sm" onClick={onClearFilters}>Clear Filters</button>}
        />
      );
    }
    if (directionFilter === 'incoming') {
      return (
        <EmptyState
          icon="inbox"
          title="No incoming transfers"
          hint="Incoming transfers appear here when another school releases a student to you. Nothing needs your review right now."
        />
      );
    }
    return (
      <EmptyState
        icon="history"
        title="No transfer requests yet"
        hint="Transfer requests will appear here when a Director or Registrar initiates a transfer."
        action={canCreate
          ? <button type="button" className="btn btn-primary btn-sm" onClick={onNew}><Icon name="plus" size={14} /> New Transfer</button>
          : null}
      />
    );
  };

  return (
    <section className="tf-register" aria-labelledby="tf-register-title">
      <div className="tf-register-head">
        <div>
          <div className="tf-register-title-row">
            <h2 id="tf-register-title">Transfer Register</h2>
            {!loading && !error && (
              <span className="tf-register-count">{total} record{total === 1 ? '' : 's'}</span>
            )}
          </div>
          <p>Track requests, review pending decisions and inspect completed transfers. Open New Transfer to submit one or several students at once.</p>
        </div>
        {canCreate && (
          <button type="button" className="btn btn-primary btn-sm tf-register-new" onClick={onNew}>
            <Icon name="plus" size={15} /> New Transfer
          </button>
        )}
      </div>

      {error ? (
        <ErrorState title="The transfer register could not be loaded" message={error} onRetry={onRetry} />
      ) : loading ? (
        <div className="tf-register-loading" aria-busy="true" aria-label="Loading transfer register">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="tf-register-skeleton">
              <span className="tf-skel tf-skel-line" />
              <span className="tf-skel tf-skel-line" />
              <span className="tf-skel tf-skel-line" />
            </div>
          ))}
        </div>
      ) : transfers.length === 0 ? (
        empty()
      ) : (
        <>
          <div className="tf-table-wrap">
            <table className="tf-table">
              <thead>
                <tr>
                  <SortHeader label="Reference" field="reference" sort={sort} sortDir={sortDir} onSort={onSort} />
                  <SortHeader label="Student" field="student" sort={sort} sortDir={sortDir} onSort={onSort} />
                  <SortHeader label="Origin → Destination" field="destination" sort={sort} sortDir={sortDir} onSort={onSort} className="tf-col-route" />
                  <SortHeader label="Requested" field="recent" sort={sort} sortDir={sortDir} onSort={onSort} className="tf-col-date" />
                  <SortHeader label="Effective" field="effective" sort={sort} sortDir={sortDir} onSort={onSort} className="tf-col-date" />
                  <th className="tf-col-initiated">Initiated by</th>
                  <SortHeader label="Current stage" field="status" sort={sort} sortDir={sortDir} onSort={onSort} />
                  <SortHeader label="Updated" field="updated" sort={sort} sortDir={sortDir} onSort={onSort} className="tf-col-date" />
                  <th className="tf-actions-head"><span className="tf-sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {transfers.map((transfer) => {
                  const outgoing = directionOf(transfer, schoolId) === 'outgoing';
                  return (
                    <tr key={transfer._id} onDoubleClick={() => onOpen(transfer)}>
                      <td>
                        <button type="button" className="tf-ref" onClick={() => onOpen(transfer)}>
                          {transfer.reference || 'Reference pending'}
                        </button>
                        {transfer.documentCount > 0 && (
                          <span className="tf-doc-count" title={`${transfer.documentCount} document(s)`}>
                            <Icon name="fileText" size={11} /> {transfer.documentCount}
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="tf-student-cell">
                          <span className="tf-avatar-sm">{initialsOf(transfer.studentName)}</span>
                          <span>
                            <strong>{transfer.studentName || '—'}</strong>
                            <span className="tf-muted">
                              {transfer.studentId} · {placementOf(transfer)}
                            </span>
                          </span>
                        </div>
                      </td>
                      <td className="tf-col-route">
                        <SchoolRoute transfer={transfer} schoolId={schoolId} schools={schools} />
                      </td>
                      <td className="tf-col-date">
                        <span className="tf-date">{formatDate(transfer.createdAt)}</span>
                        <span className="tf-muted">{relativeTime(transfer.createdAt)}</span>
                      </td>
                      <td className="tf-col-date">{formatDate(transfer.effectiveDate)}</td>
                      <td className="tf-col-initiated">
                        <span>{transfer.requestedByName || '—'}</span>
                        <span className="tf-muted tf-capitalize">{transfer.requestedByRole || (outgoing ? 'registrar' : '—')}</span>
                      </td>
                      <td>
                        <TransferStatusBadge status={transfer.status} size="sm" />
                        <span className="tf-stage-hint">
                          {nextActionText(transfer, { isDirector, isRegistrar, schoolId })}
                        </span>
                      </td>
                      <td className="tf-col-date">{relativeTime(transfer.updatedAt || transfer.createdAt)}</td>
                      <td className="tf-actions-cell">
                        <RowMenu
                          items={rowActions(transfer, { schoolId, isDirector, isRegistrar, adminId, onOpen, onAction })}
                          label={`Actions for ${transfer.studentName || transfer.reference || 'transfer'}`}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="tf-mobile-cards">
            {transfers.map((transfer) => (
              <article key={transfer._id} className="tf-mobile-card">
                <div className="tf-mobile-card-top">
                  <button type="button" className="tf-ref" onClick={() => onOpen(transfer)}>
                    {transfer.reference || 'Reference pending'}
                  </button>
                  <TransferStatusBadge status={transfer.status} size="sm" />
                </div>
                <div className="tf-student-cell">
                  <span className="tf-avatar-sm">{initialsOf(transfer.studentName)}</span>
                  <span>
                    <strong>{transfer.studentName}</strong>
                    <span className="tf-muted">{transfer.studentId} · {placementOf(transfer)}</span>
                  </span>
                </div>
                <SchoolRoute transfer={transfer} schoolId={schoolId} schools={schools} />
                <div className="tf-mobile-meta">
                  <span>Requested {formatDate(transfer.createdAt)}</span>
                  <span>Effective {formatDate(transfer.effectiveDate)}</span>
                </div>
                <p className="tf-mobile-next">{nextActionText(transfer, { isDirector, isRegistrar, schoolId })}</p>
                <div className="tf-mobile-card-actions">
                  <button type="button" className="btn btn-outline btn-sm" onClick={() => onOpen(transfer)}>
                    View details
                  </button>
                  <RowMenu
                    items={rowActions(transfer, { schoolId, isDirector, isRegistrar, adminId, onOpen, onAction })}
                    label={`Actions for ${transfer.studentName || transfer.reference || 'transfer'}`}
                  />
                </div>
              </article>
            ))}
          </div>

          <div className="tf-pagination">
            <span className="tf-pagination-summary">
              Showing {from}–{to} of {total} transfer{total === 1 ? '' : 's'}
            </span>
            <div className="tf-pagination-controls">
              <label className="tf-page-size">
                <span>Rows</span>
                <select value={limit} onChange={(event) => onPageSize(Number(event.target.value))} aria-label="Rows per page">
                  <option value={10}>10</option>
                  <option value={15}>15</option>
                  <option value={25}>25</option>
                  <option value={50}>50</option>
                </select>
              </label>
              <button type="button" className="tf-page-btn" onClick={() => onPage(1)} disabled={page <= 1} aria-label="First page">
                <Icon name="chevronsLeft" size={15} />
              </button>
              <button type="button" className="tf-page-btn" onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
                <Icon name="chevronLeft" size={15} />
              </button>
              <span className="tf-page-status">Page {page} of {pages}</span>
              <button type="button" className="tf-page-btn" onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page">
                <Icon name="chevronRight" size={15} />
              </button>
              <button type="button" className="tf-page-btn" onClick={() => onPage(pages)} disabled={page >= pages} aria-label="Last page">
                <Icon name="chevronsRight" size={15} />
              </button>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
