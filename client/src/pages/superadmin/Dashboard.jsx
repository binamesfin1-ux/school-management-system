import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import AreaTrend from '../../components/superadmin/AreaTrend';
import {
  PageHead, Alert, Modal, StatusTag, useFlash, Empty, fmt, fmtDate, fmtDateTime
} from '../../components/superadmin/ownerKit';
import { usePlatformStatus } from '../../components/superadmin/platformStatus';
import '../pages.css';
import './superadminPages.css';
import './dashboard.css';

// Every metric on this page comes from GET /superadmin/dashboard. Nothing here
// is estimated: an absent number renders as an em dash, and every panel has a
// real empty state instead of a flattering placeholder.

const CSV_STATUS = {
  active: 'Active',
  unmanaged: 'No director',
  trial: 'Trial',
  suspended: 'Suspended',
  archived: 'Archived'
};

const ACTIVITY_LABEL = {
  school_create: 'School created',
  school_update: 'School details updated',
  school_archived: 'School archived',
  school_unarchived: 'School restored',
  school_suspended: 'School suspended',
  school_reactivated: 'School reactivated',
  school_delete: 'School deleted',
  director_assign: 'Director assigned',
  director_remove: 'Director removed',
  director_create: 'Director account created',
  school_request_approved: 'Access request approved',
  school_request_rejected: 'Access request dismissed',
  platform_settings_update: 'Platform settings updated',
  platform_account_create: 'Owner account created',
  platform_account_update: 'Owner account updated',
  platform_account_delete: 'Owner account removed',
  platform_account_reset: 'Owner password reset',
  incident_create: 'Incident opened',
  incident_update: 'Incident updated',
  incident_delete: 'Incident deleted',
  announcement_create: 'Announcement created',
  announcement_update: 'Announcement updated',
  announcement_delete: 'Announcement deleted'
};

const DOT_CLASS = {
  operational: 'is-operational',
  degraded: 'is-degraded',
  unavailable: 'is-unavailable',
  not_configured: 'is-not_configured',
  unknown: 'is-unknown'
};

function actionLabel(action) {
  return ACTIVITY_LABEL[action]
    || String(action || '').split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

// The registry completes the picture, so the dashboard pulls every page for the
// two jobs that genuinely need the whole list (CSV export and the director
// picker). Capped so a runaway total cannot lock the browser.
async function fetchAllSchools() {
  const all = [];
  let page = 1;
  let pages = 1;
  do {
    const res = await api.get('/superadmin/schools', { params: { page, pageSize: 200, sort: 'createdAt', order: 'desc' } });
    all.push(...(res.data.schools || []));
    pages = res.data.pages || 1;
    page += 1;
  } while (page <= pages && page <= 25);
  return all;
}

export default function SuperAdminDashboard() {
  const navigate = useNavigate();
  const { flash, node: flashNode } = useFlash();
  const { data, loading, error, reload } = usePlatformStatus({ revalidate: true });

  const [modal, setModal] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [blocker, setBlocker] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [exporting, setExporting] = useState(false);

  const stats = data?.stats;
  const requests = useMemo(() => data?.requests || [], [data]);
  const schools = useMemo(() => data?.schools || [], [data]);
  const alerts = useMemo(() => data?.alerts || [], [data]);
  const pending = useMemo(() => requests.filter((r) => r.status === 'pending'), [requests]);

  const review = async (id, action) => {
    setBusyId(id);
    try {
      await api.post(`/superadmin/school-requests/${id}/${action}`);
      flash('info', `Request ${action === 'approve' ? 'approved — school and director created' : 'dismissed'}.`);
      await reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not update that request.');
    } finally {
      setBusyId(null);
    }
  };

  const deleteSchool = async (force = false) => {
    const target = force ? blocker : confirmDelete;
    const id = target?._id || target?.schoolId;
    if (!id) return;
    try {
      const res = await api.delete(`/superadmin/school/${id}`, force ? { data: { confirm: true } } : {});
      const dependents = res?.data?.dependents;
      setConfirmDelete(null);
      setBlocker(null);
      flash('info', force
        ? 'School and all of its records permanently deleted.'
        : 'School deleted.');
      await reload();
      if (dependents) {
        flash('info', 'Removed records: ' + Object.entries(dependents)
          .filter(([, n]) => n)
          .map(([k, n]) => `${n} ${k}`)
          .join(', ') + '.');
      }
    } catch (err) {
      if (err.response?.status === 409) {
        const d = err.response.data;
        const row = confirmDelete;
        setConfirmDelete(null);
        setBlocker({ name: row?.name, schoolId: row?._id, _id: row?._id, dependents: d.dependents || {}, hint: d.hint });
        return;
      }
      setConfirmDelete(null);
      flash('error', err.response?.data?.error || 'Could not delete that school.');
    }
  };

  const suspendInstead = async () => {
    const id = blocker?.schoolId;
    if (!id) return;
    try {
      await api.post(`/superadmin/schools/${id}/suspend`, { reason: 'Decommissioned from the platform' });
      flash('success', 'School suspended. Its records are untouched and can be reactivated.');
      setBlocker(null);
      await reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not suspend that school.');
    }
  };

  // Exporting the whole register: the dashboard itself only carries the recent
  // slice, so the file is built from every page the registry serves.
  const exportCsv = useCallback(async () => {
    setExporting(true);
    try {
      const all = await fetchAllSchools();
      const escape = (v) => {
        const s = v === null || v === undefined ? '' : String(v);
        // Prefix formula-leading characters so a school named "=cmd()" cannot be
        // executed when the file is opened in a spreadsheet.
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return `"${safe.replace(/"/g, '""')}"`;
      };
      const header = ['School', 'Code', 'Status', 'Region', 'Director', 'Students', 'Staff', 'Joined'];
      const lines = [header.map(escape).join(',')];
      for (const s of all) {
        lines.push([
          s.name,
          s.code || '',
          CSV_STATUS[s.status] || s.status || '',
          s.region || '',
          s.director ? s.director.fullName : '',
          s.students ?? 0,
          s.staff ?? 0,
          s.createdAt ? new Date(s.createdAt).toISOString().slice(0, 10) : ''
        ].map(escape).join(','));
      }
      // BOM so Excel detects UTF-8 and renders non-ASCII school names correctly.
      const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `schools-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      flash('success', `Exported ${all.length} school${all.length === 1 ? '' : 's'}.`);
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not export the school register.');
    } finally {
      setExporting(false);
    }
  }, [flash]);

  const openInRegistry = (id) => navigate(`/superadmin/schools?id=${id}`);
  const openAssign = (id) => navigate(`/superadmin/directors?school=${id}`);

  return (
    <>
      <PageHead
        title="Owner Console"
        subtitle="Everything on the platform, and everything waiting on you, in one place."
      >
        <button className="btn btn-outline btn-sm" onClick={reload} disabled={loading}>
          <Icon name="refresh" size={14} /> {loading ? 'Refreshing…' : 'Refresh'}
        </button>
        <button className="btn btn-outline btn-sm" onClick={exportCsv} disabled={exporting}>
          <Icon name="export" size={14} /> {exporting ? 'Exporting…' : 'Export CSV'}
        </button>
        <button className="btn btn-primary btn-sm" onClick={() => setModal('school')}>
          <Icon name="plus" size={14} /> Add school
        </button>
      </PageHead>

      {data && (
        <p className="dash-meta">
          Updated {fmtDateTime(data.generatedAt)}
          <span className="tag tag-gray">{data.environment}</span>
        </p>
      )}

      {flashNode}
      {error && (
        <Alert tone="error" onRetry={reload}>
          {error}{data ? ' Showing the last reading.' : ''}
        </Alert>
      )}

      {loading && !data ? (
        <DashboardSkeleton />
      ) : data && (
        <>
          <section className="sa-stats">
            <Stat
              icon="building"
              label="Schools"
              value={fmt(stats.schools)}
              hint={`${fmt(stats.active)} active · ${fmt(stats.suspended)} suspended`}
            />
            <Stat
              icon="grad"
              label="Students"
              value={fmt(stats.students)}
              hint={`${fmt(stats.staff)} staff accounts`}
              accent="green"
            />
            <Stat
              icon="award"
              label="Directed schools"
              value={`${fmt(data.director.summary.assigned)}/${fmt(data.director.summary.total)}`}
              hint={data.director.summary.unassigned > 0
                ? `${fmt(data.director.summary.unassigned)} still unassigned`
                : 'Every active school has a director'}
              accent={data.director.summary.unassigned > 0 ? 'amber' : ''}
            />
            <Stat
              icon="inbox"
              label="Pending requests"
              value={fmt(stats.pendingRequests)}
              hint={stats.pendingRequests ? 'Waiting for review' : 'All caught up'}
              accent={stats.pendingRequests ? 'amber' : ''}
            />
          </section>

          <div className="dash-grid">
            <div className="dash-col">
              <AlertsPanel alerts={alerts} generatedAt={data.generatedAt} loading={loading} onOpen={navigate} />
              <HealthPanel health={data.health} onOpen={() => navigate('/superadmin/health')} />
              <ActivityPanel activity={data.activity} onOpen={() => navigate('/superadmin/activity')} />
            </div>

            <div className="dash-col">
              <DirectorPanel director={data.director} onOpen={() => navigate('/superadmin/directors')} onAssign={openAssign} />
              <IncidentsPanel incidents={data.incidents} onOpen={() => navigate('/superadmin/incidents')} />
              <RecentSchoolsPanel
                schools={schools}
                total={stats.schools}
                onOpen={openInRegistry}
                onAssign={openAssign}
                onDelete={setConfirmDelete}
                onAdd={() => setModal('school')}
                onViewAll={() => navigate('/superadmin/schools')}
              />
              <QuickActionsPanel
                pending={pending.length}
                exporting={exporting}
                onAddSchool={() => setModal('school')}
                onAddDirector={() => setModal('director')}
                onExport={exportCsv}
                onHealth={() => navigate('/superadmin/health')}
                onSettings={() => navigate('/superadmin/settings')}
                onSchools={() => navigate('/superadmin/schools')}
              />
            </div>
          </div>

          <section className="glass panel">
            <div className="panel-title dash-title">
              New schools over the last 6 months
              <span className="text-muted" style={{ fontWeight: 500, fontSize: 12.5 }}>
                {fmt(stats.newSchools30d)} joined in the last 30 days
              </span>
            </div>
            <AreaTrend points={data.trend} ariaLabel="New schools registered per month" />
          </section>

          <section className="glass panel">
            <div className="panel-title dash-title">
              Access requests
              {pending.length > 0 && <span className="tag tag-amber">{pending.length} pending</span>}
            </div>
            {requests.length === 0 ? (
              <Empty icon="inbox">No schools have requested access yet.</Empty>
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>School</th><th>Contact</th><th>Requested admin</th><th>Region</th><th>Status</th><th />
                    </tr>
                  </thead>
                  <tbody>
                    {requests.slice(0, 8).map((r) => (
                      <tr key={r._id}>
                        <td style={{ fontWeight: 600 }}>{r.schoolName}</td>
                        <td className="text-muted" style={{ fontSize: 13 }}>
                          {r.contactName || '—'}
                          {r.contactEmail ? <><br />{r.contactEmail}</> : null}
                        </td>
                        <td className="text-muted" style={{ fontSize: 13 }}>
                          {r.adminFullName}
                          {r.adminUsername ? <><br />@{r.adminUsername}</> : null}
                        </td>
                        <td className="text-muted">{r.region || '—'}</td>
                        <td>
                          <span className={`tag ${r.status === 'approved' ? 'tag-green' : r.status === 'rejected' ? 'tag-red' : 'tag-amber'}`}>
                            {r.status}
                          </span>
                        </td>
                        <td>
                          {r.status === 'pending' ? (
                            <RowMenu items={[
                              { label: 'Accept', disabled: busyId === r._id, onClick: () => review(r._id, 'approve') },
                              { label: 'Dismiss', disabled: busyId === r._id, onClick: () => review(r._id, 'reject') }
                            ]} />
                          ) : (
                            <span className="text-muted" style={{ fontSize: 12 }}>{fmtDate(r.reviewedAt || r.createdAt)}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {pending.length > 0 && (
              <p className="text-muted" style={{ fontSize: 12, marginTop: 12 }}>
                Accepting a request creates the school together with a director account using the password the school supplied.
              </p>
            )}
          </section>
        </>
      )}

      {modal === 'school' && (
        <CreateSchoolModal
          onClose={() => setModal(null)}
          onDone={async (name) => { setModal(null); flash('info', `${name} created.`); await reload(); }}
          onError={(msg) => flash('error', msg)}
        />
      )}
      {modal === 'director' && (
        <CreateDirectorModal
          onClose={() => setModal(null)}
          onDone={async (name) => { setModal(null); flash('info', `${name} can now sign in.`); await reload(); }}
          onError={(msg) => flash('error', msg)}
        />
      )}

      {confirmDelete && (
        <Modal title={`Delete ${confirmDelete.name}?`} onClose={() => setConfirmDelete(null)}>
          <p className="text-muted" style={{ fontSize: 13.5 }}>
            {confirmDelete.students > 0 || confirmDelete.staff > 0 ? (
              <>
                This school still holds {confirmDelete.students} student
                {confirmDelete.students === 1 ? '' : 's'} and {confirmDelete.staff} staff member
                {confirmDelete.staff === 1 ? '' : 's'}. Deleting will permanently destroy their
                records, so suspending is usually the safer option.
              </>
            ) : (
              <>This school has no students or staff yet, so it can be removed safely.</>
            )}
          </p>
          <div className="flex gap-2" style={{ marginTop: 18, justifyContent: 'flex-end' }}>
            <button className="btn btn-outline btn-sm" onClick={() => setConfirmDelete(null)}>Cancel</button>
            <button className="btn btn-danger btn-sm" onClick={() => deleteSchool(false)}>Delete school</button>
          </div>
        </Modal>
      )}

      {blocker && (
        <Modal title={`${blocker.name} still has records`} onClose={() => setBlocker(null)}>
          <p className="text-muted" style={{ fontSize: 13.5 }}>
            {Object.entries(blocker.dependents || {}).filter(([, n]) => n).map(([k, n]) => (
              <span key={k} style={{ marginRight: 14 }}><strong>{n}</strong> {k}</span>
            ))}
          </p>
          <p className="text-muted" style={{ fontSize: 13 }}>
            Suspending keeps every record and can be undone. Purging deletes students,
            staff and marks permanently.
          </p>
          <div className="flex gap-2" style={{ marginTop: 18, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
            <button className="btn btn-outline btn-sm" onClick={() => setBlocker(null)}>Keep it</button>
            <button className="btn btn-primary btn-sm" onClick={suspendInstead}>Suspend instead</button>
            <button className="btn btn-danger btn-sm" onClick={() => deleteSchool(true)}>Purge everything</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function Stat({ icon, label, value, hint, accent = '' }) {
  return (
    <div className="glass sa-stat">
      <span className={`sa-stat-accent ${accent}`} />
      <div className="sa-stat-label"><Icon name={icon} size={13} />{label}</div>
      <div className="sa-stat-value">{value}</div>
      <div className="sa-stat-hint">{hint}</div>
    </div>
  );
}

function PanelLink({ children, onClick }) {
  return (
    <button type="button" className="link-button dash-link" onClick={onClick}>
      {children} <Icon name="chevronRight" size={13} />
    </button>
  );
}

function AlertsPanel({ alerts, generatedAt, loading, onOpen }) {
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">
        Alerts
        {alerts.length > 0 && <span className="tag tag-amber">{alerts.length}</span>}
      </div>
      {loading && alerts.length === 0 ? (
        <p className="text-muted" style={{ fontSize: 13 }}>Checking platform alerts…</p>
      ) : alerts.length === 0 ? (
        <div className="dash-clear">
          <Icon name="checkCircle" size={16} />
          <span>No open alerts. Last checked {fmtDateTime(generatedAt)}.</span>
        </div>
      ) : (
        <ul className="dash-alerts">
          {alerts.map((a) => (
            <li key={a.key} className={`dash-alert is-${a.severity}`}>
              <StatusTag status={a.severity} />
              <div className="dash-alert-body">
                <strong>{a.message}</strong>
                {a.detail && <span className="text-muted">{a.detail}</span>}
                <span className="text-muted dash-alert-meta">
                  {a.resource}{a.detectedAt ? ` · detected ${fmtDateTime(a.detectedAt)}` : ''}
                </span>
              </div>
              <PanelLink onClick={() => onOpen(a.to)}>Open</PanelLink>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function HealthPanel({ health, onOpen }) {
  const components = health?.components || [];
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">
        Platform health
        {health && <StatusTag status={health.overall} />}
      </div>
      {components.length === 0 ? (
        <Empty icon="activity">No health reading yet.</Empty>
      ) : (
        <ul className="dash-health">
          {components.map((c) => (
            <li key={c.key} className="dash-health-row">
              <span className={`ot-dot ${DOT_CLASS[c.status] || 'is-unknown'}`} aria-hidden="true" />
              <span className="dash-health-label">{c.label}</span>
              <span className="text-muted dash-health-msg" title={c.message}>{c.message}</span>
              <StatusTag status={c.status} />
            </li>
          ))}
        </ul>
      )}
      <PanelLink onClick={onOpen}>Open system health</PanelLink>
    </section>
  );
}

function ActivityPanel({ activity, onOpen }) {
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">Recent platform activity</div>
      {activity.length === 0 ? (
        <Empty icon="clipboardList">No platform activity recorded yet.</Empty>
      ) : (
        <ul className="dash-activity">
          {activity.map((e) => (
            <li key={e._id}>
              <span className="tag tag-superadmin">{e.actorType || 'owner'}</span>
              <div className="dash-activity-body">
                <span>
                  {actionLabel(e.action)}
                  {e.schoolName ? <span className="text-muted"> · {e.schoolName}</span> : null}
                </span>
                <span className="text-muted" style={{ fontSize: 11.5 }}>{fmtDateTime(e.createdAt)}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <PanelLink onClick={onOpen}>Open activity log</PanelLink>
    </section>
  );
}

function DirectorPanel({ director, onOpen, onAssign }) {
  const { summary, recent } = director;
  const coverage = summary.total ? Math.round((summary.assigned / summary.total) * 100) : 0;
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">Director coverage</div>
      <div className="dash-coverage">
        <div className="dash-coverage-bar" role="img" aria-label={`${summary.assigned} of ${summary.total} active schools have a director`}>
          <span style={{ width: `${coverage}%` }} />
        </div>
        <div className="dash-coverage-legend">
          <span><strong>{fmt(summary.assigned)}</strong> directed</span>
          <span><strong>{fmt(summary.unassigned)}</strong> unassigned</span>
          <span><strong>{coverage}%</strong> coverage</span>
        </div>
      </div>
      {recent.length === 0 ? (
        <p className="text-muted" style={{ fontSize: 13 }}>No director has been assigned yet.</p>
      ) : (
        <ul className="dash-list">
          {recent.map((r) => (
            <li key={r.schoolId}>
              <div>
                <strong>{r.school}</strong>
                <span className="text-muted"> · {r.director ? r.director.fullName : 'no director'}</span>
              </div>
              <button type="button" className="link-button" onClick={() => onAssign(r.schoolId)}>Manage</button>
            </li>
          ))}
        </ul>
      )}
      <PanelLink onClick={onOpen}>Open director assignment</PanelLink>
    </section>
  );
}

function IncidentsPanel({ incidents, onOpen }) {
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">
        Open incidents
        {incidents.length > 0 && <span className="tag tag-red">{incidents.length}</span>}
      </div>
      {incidents.length === 0 ? (
        <div className="dash-clear">
          <Icon name="checkCircle" size={16} />
          <span>No unresolved incidents.</span>
        </div>
      ) : (
        <ul className="dash-list">
          {incidents.map((i) => (
            <li key={i._id}>
              <div>
                <strong>{i.title}</strong>
                <div className="text-muted" style={{ fontSize: 12 }}>
                  {i.component || 'platform'} · {fmtDateTime(i.createdAt)}
                </div>
              </div>
              <div className="flex gap-2">
                <StatusTag status={i.severity} />
                <StatusTag status={i.status} />
              </div>
            </li>
          ))}
        </ul>
      )}
      <PanelLink onClick={onOpen}>Open incidents</PanelLink>
    </section>
  );
}

function RecentSchoolsPanel({ schools, total, onOpen, onAssign, onDelete, onAdd, onViewAll }) {
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">
        Recent registrations
        <span className="text-muted" style={{ fontWeight: 500, fontSize: 12.5 }}>
          {fmt(schools.length)} of {fmt(total)}
        </span>
      </div>
      {schools.length === 0 ? (
        <Empty icon="building">
          <span>No schools yet. Add the first one to get started.</span>
          <button className="btn btn-primary btn-sm" onClick={onAdd}>Add school</button>
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr><th>School</th><th>Status</th><th>Students</th><th>Joined</th><th /></tr>
            </thead>
            <tbody>
              {schools.map((s) => (
                <tr key={s._id}>
                  <td>
                    <button className="link-button" style={{ fontWeight: 600 }} onClick={() => onOpen(s._id)}>{s.name}</button>
                    {s.code && <div className="text-muted" style={{ fontSize: 11.5 }}>{s.code}</div>}
                  </td>
                  <td><StatusTag status={s.status} /></td>
                  <td>{fmt(s.students)}</td>
                  <td className="text-muted">{fmtDate(s.createdAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <RowMenu items={[
                      { label: 'View in registry', onClick: () => onOpen(s._id) },
                      { label: 'Assign director', onClick: () => onAssign(s._id) },
                      { label: 'Delete school', onClick: () => onDelete(s) }
                    ]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <PanelLink onClick={onViewAll}>View all schools</PanelLink>
    </section>
  );
}

function QuickActionsPanel({ pending, exporting, onAddSchool, onAddDirector, onExport, onHealth, onSettings, onSchools }) {
  const actions = [
    { icon: 'plus', label: 'Add a school', onClick: onAddSchool },
    { icon: 'award', label: 'Create a director account', onClick: onAddDirector },
    { icon: 'export', label: exporting ? 'Exporting…' : 'Export school register', onClick: onExport, disabled: exporting },
    { icon: 'activity', label: 'Review system health', onClick: onHealth },
    { icon: 'building', label: 'Open school registry', onClick: onSchools },
    { icon: 'settings', label: 'Platform settings', onClick: onSettings }
  ];
  return (
    <section className="glass panel">
      <div className="panel-title dash-title">
        Quick actions
        {pending > 0 && <span className="tag tag-amber">{pending} request{pending === 1 ? '' : 's'} pending</span>}
      </div>
      <div className="dash-actions">
        {actions.map((a) => (
          <button key={a.label} type="button" className="dash-action" onClick={a.onClick} disabled={a.disabled}>
            <Icon name={a.icon} size={16} />
            <span>{a.label}</span>
            <Icon name="chevronRight" size={14} />
          </button>
        ))}
      </div>
    </section>
  );
}

function DashboardSkeleton() {
  return (
    <div className="dash-skeleton" aria-busy="true" aria-label="Loading the owner console">
      <section className="sa-stats">
        {[0, 1, 2, 3].map((i) => (
          <div className="glass sk-card" key={i}>
            <span className="sk sk-line sk-w40" />
            <span className="sk sk-line sk-w60 sk-lg" />
            <span className="sk sk-line sk-w70" />
          </div>
        ))}
      </section>
      <div className="dash-grid">
        {[0, 1].map((col) => (
          <div className="dash-col" key={col}>
            {[0, 1].map((i) => (
              <div className="glass panel sk-panel" key={i}>
                <span className="sk sk-line sk-w30" />
                <span className="sk sk-line" />
                <span className="sk sk-line" />
                <span className="sk sk-line sk-w80" />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

function CreateSchoolModal({ onClose, onDone, onError }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await api.post('/superadmin/school', { name: name.trim() });
      await onDone(name.trim());
    } catch (err) {
      onError(err.response?.data?.error || 'Could not create that school.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add a school" onClose={onClose}>
      <form className="sa-form-row" onSubmit={submit}>
        <div>
          <label className="lb" htmlFor="sa-new-school">School name</label>
          <input id="sa-new-school" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bluebell Academy" required autoFocus />
        </div>
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Creating…' : 'Create school'}</button>
        </div>
      </form>
    </Modal>
  );
}

// The dashboard only carries the recent slice, so the picker fetches the full
// list itself rather than offering an incomplete set of schools.
function CreateDirectorModal({ onClose, onDone, onError }) {
  const [form, setForm] = useState({ schoolId: '', fullName: '', username: '', email: '', password: '' });
  const [schools, setSchools] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchAllSchools()
      .then((all) => setSchools(all.filter((s) => !s.archived)))
      .catch(() => setSchools([]));
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (form.password.length < 8) { onError('Director password must be at least 8 characters.'); return; }
    setBusy(true);
    try {
      await api.post('/superadmin/director', {
        schoolId: form.schoolId,
        username: form.username.trim(),
        fullName: form.fullName.trim(),
        email: form.email.trim(),
        password: form.password
      });
      await onDone(form.fullName.trim());
    } catch (err) {
      onError(err.response?.data?.error || 'Could not create that director.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Create a director account" onClose={onClose} width={520}>
      <form className="sa-form-row" onSubmit={submit}>
        <div>
          <label className="lb" htmlFor="sa-dir-school">School</label>
          <select
            id="sa-dir-school"
            value={form.schoolId}
            onChange={(e) => setForm({ ...form, schoolId: e.target.value })}
            required
            autoFocus
            disabled={schools === null}
          >
            <option value="">{schools === null ? 'Loading schools…' : 'Select a school'}</option>
            {(schools || []).map((s) => (
              <option key={s._id} value={s._id}>{s.name}</option>
            ))}
          </select>
          {schools && schools.length === 0 && (
            <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
              No schools to attach a director to yet. Add a school first.
            </div>
          )}
        </div>
        <div>
          <label className="lb" htmlFor="sa-dir-name">Full name</label>
          <input id="sa-dir-name" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} required />
        </div>
        <div>
          <label className="lb" htmlFor="sa-dir-user">Username</label>
          <input id="sa-dir-user" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} required autoComplete="off" />
        </div>
        <div>
          <label className="lb" htmlFor="sa-dir-email">Email (optional)</label>
          <input id="sa-dir-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} autoComplete="off" />
          <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>If set, the login details are emailed to the director.</div>
        </div>
        <div>
          <label className="lb" htmlFor="sa-dir-pass">Temporary password</label>
          <input id="sa-dir-pass" type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required autoComplete="new-password" />
          <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>At least 8 characters. They will be asked to change it on first sign-in.</div>
        </div>
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !schools || schools.length === 0}>
            {busy ? 'Creating…' : 'Create director'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
