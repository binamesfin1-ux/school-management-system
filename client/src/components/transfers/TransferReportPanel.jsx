import { useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { ErrorState } from '../ui/States';
import { formatDate } from './transferUtils';

function Bars({ title, rows, labelKey, valueKey = 'count', empty = 'No data for this period.' }) {
  const max = Math.max(1, ...rows.map((row) => Number(row[valueKey]) || 0));
  return (
    <div className="tf-report-block">
      <h4>{title}</h4>
      {rows.length === 0 ? <p className="tf-muted">{empty}</p> : (
        <ul className="tf-report-bars">
          {rows.map((row, index) => (
            <li key={`${title}-${row[labelKey]}-${index}`}>
              <span className="tf-report-bar-label">{row[labelKey]}</span>
              <span className="tf-report-bar-track">
                <span className="tf-report-bar" style={{ width: `${Math.max(3, (Number(row[valueKey]) || 0) / max * 100)}%` }} />
              </span>
              <span className="tf-report-bar-value">{row[valueKey] ?? 0}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function TransferReportPanel({ open, onClose, onExport }) {
  const [direction, setDirection] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const requestSeq = useRef(0);

  const load = () => {
    if (from && to && from > to) {
      setError('The start date cannot be after the end date.');
      setLoading(false);
      return;
    }
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setError('');
    setLoading(true);
    api.get('/transfer/report', { params: { direction, from, to } })
      .then((response) => {
        if (requestSeq.current !== seq) return;
        setReport(response.data || null);
      })
      .catch((err) => {
        if (requestSeq.current !== seq) return;
        setError(err.response?.data?.error || 'The transfer report could not be loaded.');
      })
      .finally(() => {
        if (requestSeq.current === seq) setLoading(false);
      });
  };

  useEffect(() => {
    if (!open) return;
    setReport(null);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, direction, from, to]);

  const statusRows = useMemo(
    () => (report?.byStatus || []).map((row) => ({ label: row.label, count: row.count })),
    [report]
  );
  const reasonRows = useMemo(
    () => (report?.byReason || []).map((row) => ({ label: row.label, count: row.count })),
    [report]
  );
  const destinationRows = useMemo(
    () => (report?.byDestination || []).map((row) => ({ label: row.name, count: row.count })),
    [report]
  );
  const gradeRows = useMemo(
    () => (report?.byGrade || []).map((row) => ({ label: `Grade ${row.grade}`, count: row.count })),
    [report]
  );
  const yearRows = useMemo(
    () => (report?.byYear || []).map((row) => ({ label: String(row.year), count: row.count })),
    [report]
  );

  const averageAvailable = report && report.averageProcessingDays != null && report.averageSampleSize > 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Transfer report"
      maxWidth={760}
      footer={(
        <div className="tf-dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => onExport?.({ direction, from, to })}
            disabled={Boolean(error)}
          >
            <Icon name="download" size={14} /> Export this view
          </button>
        </div>
      )}
      label="Transfer report"
    >
      <div className="tf-report">
        <div className="tf-report-filters">
          <div className="tf-field">
            <label htmlFor="tf-report-direction">Direction</label>
            <select id="tf-report-direction" value={direction} onChange={(e) => setDirection(e.target.value)}>
              <option value="">Outgoing and incoming</option>
              <option value="outgoing">Outgoing only</option>
              <option value="incoming">Incoming only</option>
            </select>
          </div>
          <div className="tf-field">
            <label htmlFor="tf-report-from">Requested from</label>
            <input id="tf-report-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="tf-field">
            <label htmlFor="tf-report-to">Requested to</label>
            <input id="tf-report-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>

        {loading && <div className="tf-report-skeleton" aria-busy="true"><span className="tf-skel tf-skel-block" /><span className="tf-skel tf-skel-block" /></div>}
        {!loading && error && <ErrorState title="Report unavailable" message={error} onRetry={load} />}
        {!loading && !error && report && (
          <>
            <div className="tf-report-summary">
              <div><span>Total records</span><strong>{report.total ?? 0}</strong></div>
              <div><span>Accepted</span><strong>{report.accepted ?? 0}</strong></div>
              <div><span>Rejected or declined</span><strong>{report.rejected ?? 0}</strong></div>
              <div><span>In progress / incomplete</span><strong>{report.pending ?? 0}</strong></div>
              <div>
                <span>Average processing time</span>
                <strong>{averageAvailable ? `${report.averageProcessingDays} days` : 'Not yet available'}</strong>
                <small>{averageAvailable ? `Based on ${report.averageSampleSize} completed transfers` : 'No completed transfers in this range'}</small>
              </div>
            </div>

            {report.total === 0 ? (
              <div className="tf-empty-inline">No transfer records match this period and direction.</div>
            ) : (
              <div className="tf-report-grid">
                <Bars title="By status" rows={statusRows} labelKey="label" />
                <Bars title="By reason" rows={reasonRows} labelKey="label" />
                <Bars title="By destination school" rows={destinationRows} labelKey="label" />
                <Bars title="By grade" rows={gradeRows} labelKey="label" />
                <Bars title="By request year" rows={yearRows} labelKey="label" />
              </div>
            )}

            <p className="tf-report-note">
              <Icon name="info" size={14} />
              Every number is calculated from stored transfer records. Processing time uses completed transfers only;
              transfers without a recorded completion are not counted as zero.
            </p>
            {report.generatedAt && <p className="tf-muted">Generated {formatDate(report.generatedAt)}</p>}
          </>
        )}
      </div>
    </Modal>
  );
}
