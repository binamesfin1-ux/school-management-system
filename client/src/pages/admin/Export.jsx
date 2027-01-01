import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import { EmptyState, ErrorState, Spinner } from '../../components/ui/States';
import { useRoleFlags } from '../../utils/portal';
import {
  exportErrorMessage, filenameFromHeaders, formatNumber, formatWhen, saveBlob
} from '../../utils/exportUtils';
import ExportWizard from './ExportWizard';
import '../pages.css';
import './exportCenter.css';

const HISTORY_LIMITS = [10, 25, 50];

function scrollBehavior() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  } catch {
    return 'auto';
  }
}

export default function Export() {
  const { isDirector } = useRoleFlags();
  const [catalog, setCatalog] = useState(null);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState('');
  const [notice, setNotice] = useState(null);
  const [quickBusy, setQuickBusy] = useState('');
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardDataset, setWizardDataset] = useState('');
  const [history, setHistory] = useState(null);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyLimit, setHistoryLimit] = useState(10);
  const historyRef = useRef(null);
  const historyTicket = useRef(0);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError('');
    try {
      const response = await api.get('/admin/export/catalog');
      setCatalog(response.data);
    } catch (error) {
      setCatalogError(await exportErrorMessage(error, 'The export catalogue could not be loaded.'));
    } finally {
      setCatalogLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async (page, limit) => {
    const ticket = historyTicket.current + 1;
    historyTicket.current = ticket;
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const response = await api.get('/admin/export/history', { params: { page, limit } });
      if (ticket === historyTicket.current) setHistory(response.data);
    } catch (error) {
      if (ticket === historyTicket.current) {
        setHistoryError(await exportErrorMessage(error, 'Export history could not be loaded.'));
        setHistory(null);
      }
    } finally {
      if (ticket === historyTicket.current) setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isDirector) return;
    loadCatalog();
  }, [isDirector, loadCatalog]);

  useEffect(() => {
    if (!isDirector) return;
    loadHistory(historyPage, historyLimit);
  }, [isDirector, historyPage, historyLimit, loadHistory]);

  const datasetsByKey = useMemo(
    () => new Map(((catalog && catalog.datasets) || []).map((entry) => [entry.key, entry])),
    [catalog]
  );

  const quickExports = useMemo(() => (catalog && catalog.quickExports) || [], [catalog]);

  const openWizard = (datasetKey = '') => {
    setWizardDataset(datasetKey);
    setWizardOpen(true);
  };

  const jumpToHistory = () => {
    if (historyRef.current) {
      historyRef.current.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
    }
  };

  const downloadQuick = async (item) => {
    if (quickBusy) return;
    const dataset = datasetsByKey.get(item.dataset);
    setQuickBusy(item.key);
    setNotice(null);
    try {
      const response = await api.get(item.url, { responseType: 'blob' });
      const blob = response.data;
      if (!blob || !blob.size) {
        throw new Error('The server returned an empty file. Please try again.');
      }
      if ((blob.type || '').includes('application/json')) {
        const text = await blob.text();
        let message = 'The export could not be generated. Please try again.';
        try {
          const parsed = JSON.parse(text);
          if (parsed && parsed.error) message = parsed.error;
        } catch {
          /* keep the generic message */
        }
        throw new Error(message);
      }
      const filename = filenameFromHeaders(response.headers, `${item.dataset}_all-years.csv`);
      saveBlob(blob, filename);
      setNotice({
        kind: 'success',
        title: `${item.label} downloaded`,
        text: (dataset && dataset.importNote) || 'The file was generated from this school\'s records.'
      });
      loadHistory(historyPage, historyLimit);
    } catch (error) {
      setNotice({
        kind: 'error',
        title: `${item.label} could not be generated`,
        text: await exportErrorMessage(error, 'Check the server connection and try again.')
      });
    } finally {
      setQuickBusy('');
    }
  };

  const refreshAfterExport = () => {
    if (historyPage === 1) loadHistory(1, historyLimit);
    else setHistoryPage(1);
  };

  if (!isDirector) {
    return (
      <div className="page fade-in">
        <div className="glass panel">
          <EmptyState
            icon="lock"
            title="Director access only"
            hint="School data exports are restricted to the director account. Ask your school director if you need a file."
          />
        </div>
      </div>
    );
  }

  if (catalogLoading && !catalog) {
    return (
      <div className="page fade-in">
        <div className="glass panel">
          <Spinner label="Loading the export catalogue…" />
        </div>
      </div>
    );
  }

  if (catalogError && !catalog) {
    return (
      <div className="page fade-in">
        <div className="glass panel">
          <ErrorState
            title="The export center could not load"
            message={catalogError}
            onRetry={loadCatalog}
          />
        </div>
      </div>
    );
  }

  const categories = (catalog && catalog.categories) || [];
  const formats = (catalog && catalog.formats) || [];
  const datasetCount = (catalog && catalog.datasets && catalog.datasets.length) || 0;

  return (
    <div className="page fade-in ec-page">
      <header className="glass ec-hero">
        <div className="ec-hero-main">
          <span className="ec-hero-icon" aria-hidden="true"><Icon name="export" size={26} /></span>
          <div className="ec-hero-copy">
            <div className="ec-eyebrow">Director workspace · Data management</div>
            <h1 className="ec-title">School Data Export Center</h1>
            <p className="ec-subtitle">
              Export, organize, and securely download your school's academic and administrative data.
            </p>
            <p className="ec-scope">
              <Icon name="lock" size={13} /> Generated from this school's authorized records only.
            </p>
            <div className="ec-meta">
              <span>{formatNumber(datasetCount)} datasets</span>
              <span>{formatNumber(categories.length)} categories</span>
              <span>{formats.map((format) => format.label).join(' · ')}</span>
            </div>
          </div>
        </div>
        <div className="ec-hero-actions">
          <button type="button" className="btn btn-primary" onClick={() => openWizard('')}>
            <Icon name="plus" size={15} /> Create export
          </button>
          <button type="button" className="btn btn-outline" onClick={jumpToHistory}>
            <Icon name="history" size={15} /> Export history
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => openWizard('')}>
            <Icon name="fileText" size={15} /> Saved configurations
          </button>
        </div>
      </header>

      {notice && (
        <div
          className={`ec-alert ${notice.kind === 'error' ? 'ec-alert-error' : 'ec-alert-ok'}`}
          role={notice.kind === 'error' ? 'alert' : 'status'}
        >
          <Icon name={notice.kind === 'error' ? 'alertTriangle' : 'checkCircle'} size={17} />
          <div className="ec-alert-copy">
            <strong>{notice.title}</strong>
            <span>{notice.text}</span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNotice(null)} aria-label="Dismiss message">
            ×
          </button>
        </div>
      )}

      {catalogError && catalog && (
        <div className="ec-alert ec-alert-warn" role="alert">
          <Icon name="alertTriangle" size={16} />
          <div className="ec-alert-copy">
            <strong>The catalogue could not be refreshed.</strong>
            <span>{catalogError}</span>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={loadCatalog}>Retry</button>
        </div>
      )}

      {quickExports.length > 0 && (
        <section className="ec-section" aria-labelledby="ec-quick-title">
          <div className="ec-section-head">
            <div>
              <h2 id="ec-quick-title">Quick exports</h2>
              <p>One click, the existing file format, and an import path that already works.</p>
            </div>
            <span className="tag tag-green"><Icon name="checkCircle" size={12} /> Imports back</span>
          </div>
          <div className="ec-quick-grid">
            {quickExports.map((item) => {
              const dataset = datasetsByKey.get(item.dataset);
              return (
                <article className="glass ec-quick-card" key={item.key}>
                  <div className="ec-quick-top">
                    <span className="ec-quick-icon" aria-hidden="true">
                      <Icon name={(dataset && dataset.icon) || 'download'} size={20} />
                    </span>
                    <div>
                      <h3>{item.label}</h3>
                      <p>{dataset ? dataset.description : 'Download the standard CSV file.'}</p>
                    </div>
                  </div>
                  <div className="ec-quick-foot">
                    <span className="ec-quick-meta">
                      CSV · all records · {dataset && dataset.importCompatible ? 'import-compatible' : 'reporting file'}
                    </span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => downloadQuick(item)}
                      disabled={!!quickBusy}
                      aria-busy={quickBusy === item.key}
                    >
                      {quickBusy === item.key
                        ? <><span className="spinner spinner-sm" aria-hidden="true" /> Downloading…</>
                        : <><Icon name="download" size={14} /> Download CSV</>}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      <section className="ec-section" aria-labelledby="ec-library-title">
        <div className="ec-section-head">
          <div>
            <h2 id="ec-library-title">Export library</h2>
            <p>Choose a dataset to set the academic year, scope, columns and file format.</p>
          </div>
          <button type="button" className="btn btn-outline btn-sm" onClick={() => openWizard('')}>
            <Icon name="filter" size={13} /> Advanced export
          </button>
        </div>
        <div className="ec-categories">
          {categories.map((category) => (
            <article className="glass ec-category" key={category.key}>
              <header className="ec-category-head">
                <span className="ec-category-icon" aria-hidden="true">
                  <Icon name={category.icon} size={18} />
                </span>
                <div>
                  <h3>{category.label}</h3>
                  <p>{category.description}</p>
                </div>
              </header>
              <ul className="ec-dataset-list">
                {category.datasets.map((key) => {
                  const dataset = datasetsByKey.get(key);
                  if (!dataset) return null;
                  return (
                    <li key={key}>
                      <button
                        type="button"
                        className="ec-dataset"
                        onClick={() => openWizard(key)}
                        aria-label={`Configure the ${dataset.label} export`}
                      >
                        <span className="ec-dataset-main">
                          <span className="ec-dataset-name">{dataset.label}</span>
                          <span className="ec-dataset-desc">{dataset.description}</span>
                          <span className="ec-dataset-tags">
                            <span className={`tag ${dataset.importCompatible ? 'tag-green' : 'tag-gray'}`}>
                              {dataset.importCompatible ? 'Import-compatible' : 'Reporting export'}
                            </span>
                            <span className="ec-formats">{dataset.formats.map((entry) => entry.toUpperCase()).join(' · ')}</span>
                          </span>
                        </span>
                        <span className="ec-dataset-go" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section className="ec-explainer glass" aria-label="How exports differ">
        <div className="ec-explainer-item">
          <span className="ec-explainer-icon" aria-hidden="true"><Icon name="checkCircle" size={18} /></span>
          <div>
            <h3>Import-compatible CSV</h3>
            <p>
              Student records keep the exact headers the Students page reads, and marks keep the
              headers Marks Entry reads. Both can be imported straight back.
            </p>
          </div>
        </div>
        <div className="ec-explainer-item">
          <span className="ec-explainer-icon" aria-hidden="true"><Icon name="fileText" size={18} /></span>
          <div>
            <h3>Reporting exports</h3>
            <p>
              Other datasets and every Excel or JSON file are reports for analysis. They are not
              complete school backups, and they are not import files.
            </p>
          </div>
        </div>
        <div className="ec-explainer-item">
          <span className="ec-explainer-icon" aria-hidden="true"><Icon name="shield" size={18} /></span>
          <div>
            <h3>Audited and school-scoped</h3>
            <p>
              Each generation is written to the Activity Log. Files are produced on demand and
              are never stored on the server.
            </p>
          </div>
        </div>
      </section>

      <section className="ec-section ec-history" id="export-history" ref={historyRef} aria-labelledby="ec-history-title">
        <div className="ec-section-head">
          <div>
            <h2 id="ec-history-title">Export history</h2>
            <p>Requests recorded in this school's activity log. No generated file is retained here.</p>
          </div>
          <div className="ec-history-controls">
            <label className="ec-inline-field" htmlFor="ec-history-limit">
              Rows
              <select
                id="ec-history-limit"
                value={historyLimit}
                onChange={(event) => {
                  setHistoryLimit(Number(event.target.value));
                  setHistoryPage(1);
                }}
              >
                {HISTORY_LIMITS.map((limit) => <option key={limit} value={limit}>{limit}</option>)}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => loadHistory(historyPage, historyLimit)}
              disabled={historyLoading}
              aria-busy={historyLoading}
            >
              <Icon name="refresh" size={13} /> Refresh
            </button>
          </div>
        </div>

        {historyLoading && !history && <Spinner label="Loading export history…" />}

        {!historyLoading && historyError && (
          <div className="ec-alert ec-alert-error" role="alert">
            <Icon name="alertTriangle" size={16} />
            <div className="ec-alert-copy">
              <strong>History could not be loaded.</strong>
              <span>{historyError}</span>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => loadHistory(historyPage, historyLimit)}>
              Try again
            </button>
          </div>
        )}

        {!historyError && history && (!history.entries || history.entries.length === 0) && (
          <EmptyState
            icon="history"
            title="No exports recorded yet"
            hint="Download a quick export or generate a configured one; the request will appear here."
          />
        )}

        {!historyError && history && history.entries && history.entries.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="ec-history-table">
                <thead>
                  <tr>
                    <th scope="col">Dataset</th>
                    <th scope="col">Format</th>
                    <th scope="col">Records</th>
                    <th scope="col">Status</th>
                    <th scope="col">Requested by</th>
                    <th scope="col">When</th>
                    <th scope="col">File</th>
                  </tr>
                </thead>
                <tbody>
                  {history.entries.map((entry) => (
                    <tr key={entry.id}>
                      <td>
                        <span className="ec-history-dataset">{entry.datasetLabel}</span>
                        <span className="tag tag-gray">{entry.mode === 'quick' ? 'Quick' : 'Configured'}</span>
                      </td>
                      <td>{entry.format || '—'}</td>
                      <td className="ec-num">{entry.status === 'Failed' ? '—' : formatNumber(entry.records)}</td>
                      <td>
                        <span className={`tag ${entry.status === 'Failed' ? 'tag-red' : 'tag-green'}`}>
                          {entry.status}
                        </span>
                      </td>
                      <td>
                        <span className="ec-history-actor">{entry.actor}</span>
                        {entry.actorRole && <span className="ec-history-role">{entry.actorRole}</span>}
                      </td>
                      <td>{formatWhen(entry.createdAt)}</td>
                      <td>{entry.filename ? <code className="ec-filename">{entry.filename}</code> : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="ec-pager">
              <span>
                Page {history.page} of {history.pages} · {formatNumber(history.total)} request{history.total === 1 ? '' : 's'}
              </span>
              <div className="ec-pager-actions">
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}
                  disabled={historyLoading || history.page <= 1}
                >
                  <Icon name="chevronLeft" size={13} /> Previous
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setHistoryPage((page) => Math.min(history.pages, page + 1))}
                  disabled={historyLoading || history.page >= history.pages}
                >
                  Next <Icon name="chevronRight" size={13} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      <ExportWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        catalog={catalog}
        initialDataset={wizardDataset}
        onExported={refreshAfterExport}
      />
    </div>
  );
}
