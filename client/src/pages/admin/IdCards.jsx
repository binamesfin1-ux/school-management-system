import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { P } from '../../auth/permissions';
import { useRoleFlags } from '../../utils/portal';
import { sanitizeHtml } from '../../utils/sanitizeHtml';
import './IdCards.css';

const GRADES = Array.from({ length: 13 }, (_, i) => i + 1).filter((g) => g <= 12);
const CARD_STATUSES = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'no-card', label: 'No card' },
  { value: 'revoked', label: 'Revoked' },
  { value: 'expired', label: 'Expired' }
];

// Serves the printable HTML in a hidden iframe so a single click produces a
// clean sheet without navigating away from the app.
function printHtml(html) {
  const frame = document.createElement('iframe');
  frame.style.position = 'fixed';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  document.body.appendChild(frame);

  const doc = frame.contentDocument;
  doc.open();
  doc.write(html);
  doc.close();

  // Give the inlined SVGs a tick to lay out before asking to print.
  setTimeout(() => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => document.body.removeChild(frame), 1000);
  }, 300);
}

function sheetHtml(cards, schoolName) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  // .qr holds a <svg> element rendered by the server, so it is inserted as-is.
  const photo = (r) => (r.photo
    ? `<img src="${esc(r.photo)}" alt="" />`
    : `<div class="ph">${esc((r.firstName || '?')[0])}${esc((r.lastName || '')[0])}</div>`);
  const code = (r) => esc(r.studentId || '');

  const rows = cards.map((r) => `
    <div class="card">
      <div class="band"></div>
      <div class="top">
        <div class="ph-wrap">${photo(r)}</div>
        <div class="meta">
          <div class="school">${esc(schoolName || 'School ID Card')}</div>
          <div class="name">${esc(r.name)}</div>
          <div class="sub">Grade ${esc(r.grade)}${r.section ? ` &middot; ${esc(r.section)}` : ''}</div>
          <div class="sid">${esc(r.studentId)}</div>
        </div>
      </div>
      <div class="foot">
        <div class="qr">${r.qr || ''}</div>
        <div class="code">${code(r)}</div>
      </div>
    </div>`).join('');

  return `<!doctype html><html><head><meta charset="utf-8" /><title>ID Cards</title>
<style>
  @page { size: A4; margin: 10mm; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .sheet { display: flex; flex-wrap: wrap; gap: 5mm; }
  .card {
    width: 85mm; height: 54mm; border-radius: 4mm; overflow: hidden;
    background: #fff; color: #111827; border: 0.4mm solid #e5e7eb;
    display: flex; flex-direction: column; position: relative;
    page-break-inside: avoid;
  }
  .band { height: 4mm; background: linear-gradient(90deg, #2563eb, #6366f1); }
  .top { display: flex; gap: 3mm; padding: 3mm 4mm 0; flex: 1; }
  .ph-wrap, .ph, .top img { width: 18mm; height: 24mm; border-radius: 2mm; object-fit: cover; background: #e5e7eb; }
  .ph { display: flex; align-items: center; justify-content: center; font-weight: 700; font-size: 6mm; color: #6b7280; }
  .meta { min-width: 0; }
  .school { font-size: 2.2mm; text-transform: uppercase; letter-spacing: .4mm; color: #6b7280; }
  .name { font-size: 4.4mm; font-weight: 700; margin-top: .8mm; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sub { font-size: 3mm; color: #374151; }
  .sid { font-size: 2.8mm; color: #6b7280; margin-top: .6mm; }
  .foot { display: flex; align-items: center; gap: 3mm; padding: 0 4mm 3mm; }
  .qr { width: 16mm; height: 16mm; }
  .qr svg { width: 100%; height: 100%; display: block; }
  .code { font-family: ui-monospace, Menlo, monospace; font-size: 3.4mm; letter-spacing: .5mm; color: #111827; }
</style></head><body><div class="sheet">${rows}</div></body></html>`;
}

const fmtDate = (d) => (d ? new Date(d).toLocaleDateString() : '—');

function kindLabel(kind) {
  return { original: 'Originally issued', renewal: 'Renewal', replacement: 'Replacement' }[kind] || kind;
}

export default function IdCards() {
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [withStatus, setWithStatus] = useState('all');
  const [rows, setRows] = useState([]);
  const [schoolName, setSchoolName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [dialog, setDialog] = useState(null); // { mode, student }
  const [reason, setReason] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyResult, setVerifyResult] = useState(null);
  const { can } = useRoleFlags();

  const canIssue = can(P.CARDS_ISSUE);
  const canRenew = can(P.CARDS_RENEW);
  const canRevoke = can(P.CARDS_REVOKE);
  const canView = can(P.CARDS_VIEW);

  const sections = useMemo(
    () => [...new Set(rows.map((r) => r.section).filter(Boolean))].sort(),
    [rows]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    setVerifyResult(null);
    try {
      const params = new URLSearchParams();
      if (grade) params.set('grade', grade);
      if (section) params.set('section', section);
      if (withStatus !== 'all') params.set('withStatus', withStatus);
      params.set('limit', '500');
      const res = await api.get(`/cards/roster?${params.toString()}`);
      setRows(res.data.cards || []);
      setSchoolName(res.data.schoolName || '');
      setSelected(new Set((res.data.cards || []).filter((r) => r.card).map((r) => r.studentId)));
    } catch (err) {
      setError(err.response?.data?.error || 'Could not load cards.');
    } finally {
      setLoading(false);
    }
  }, [grade, section, withStatus]);

  useEffect(() => { load(); }, [load]);

  const toggle = (studentId) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) next.delete(studentId); else next.add(studentId);
      return next;
    });
  };

  const chosen = rows.filter((r) => selected.has(r.studentId) && r.card);

  const doPrint = () => {
    if (!chosen.length) return;
    printHtml(sheetHtml(chosen, schoolName));
  };

  const openDialog = (mode, student) => {
    setReason('');
    setExpiresAt('');
    setDialog({ mode, student });
  };

  const doAction = async () => {
    const { mode, student } = dialog;
    const studentId = student.studentId;
    const cardId = student.card && student.card._id;
    setBusy(true);
    setError('');
    try {
      const payload = { reason: reason.trim() || undefined, expiresAt: expiresAt || undefined };
      if (mode === 'issue') {
        await api.post(`/cards/students/${studentId}/issue`, payload);
      } else if (mode === 'renew') {
        await api.post(`/cards/students/${studentId}/renew`, payload);
      } else if (mode === 'replace') {
        await api.post(`/cards/cards/${cardId}/replace`, { reason: reason.trim() });
      } else if (mode === 'revoke') {
        await api.post(`/cards/cards/${cardId}/revoke`, { reason: reason.trim() });
      }
      setNotice(`Card ${mode} completed for ${studentId}.`);
      setTimeout(() => setNotice(''), 4000);
      setDialog(null);
      load();
    } catch (err) {
      setError(err.response?.data?.error || `Could not ${mode} this card.`);
    } finally {
      setBusy(false);
    }
  };

  const verify = async () => {
    setVerifyResult(null);
    if (!verifyCode.trim()) return;
    try {
      const res = await api.post('/cards/verify', { code: verifyCode.trim() });
      setVerifyResult(res.data && res.data.valid
        ? { ok: true, text: `Valid: ${res.data.student.name} (${res.data.student.studentId}) · expires ${fmtDate(res.data.card.expiresAt)}` }
        : { ok: false, text: `Invalid — ${res.data.reason}.` });
    } catch (err) {
      setVerifyResult({ ok: false, text: err.response?.data?.error || 'Could not verify this code.' });
    }
  };

  const modalTitle = {
    issue: `Issue ID card — ${dialog ? dialog.student.name : ''}`,
    renew: `Renew card — ${dialog ? dialog.student.name : ''}`,
    replace: `Replace card — ${dialog ? dialog.student.name : ''}`,
    revoke: `Revoke card — ${dialog ? dialog.student.name : ''}`,
    history: `Card history — ${dialog ? dialog.student.studentId : ''}`
  }[dialog?.mode];

  const needReason = dialog && (dialog.mode === 'replace' || dialog.mode === 'revoke');
  const confirmDisabled = busy || (needReason && !reason.trim());
  const confirmLabel = {
    issue: 'Issue card', renew: 'Renew card',
    replace: 'Replace card', revoke: 'Revoke card', history: 'Close'
  }[dialog?.mode];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>ID Cards</h1>
          <p className="text-muted">
            Issue, renew, replace and revoke wallet cards. The QR holds the
            student's ID number, so a single scan at the meal station or gate
            resolves the student.
          </p>
        </div>
        <div className="flex gap-2">
          <button className="btn btn-primary btn-sm" onClick={doPrint} disabled={!chosen.length}>
            <Icon name="printer" /> Print {chosen.length} card{chosen.length === 1 ? '' : 's'}
          </button>
        </div>
      </div>

      <div className="toolbar">
        <select value={grade} onChange={(e) => setGrade(e.target.value)} aria-label="Filter by grade">
          <option value="">All grades</option>
          {GRADES.map((g) => <option key={g} value={g}>Grade {g}</option>)}
        </select>
        <select value={section} onChange={(e) => setSection(e.target.value)} aria-label="Filter by section">
          <option value="">All sections</option>
          {sections.map((s) => <option key={s} value={s}>Section {s}</option>)}
        </select>
        <select
          value={withStatus}
          onChange={(e) => setWithStatus(e.target.value)}
          aria-label="Filter by card status"
        >
          {CARD_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
        <button className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set(chosen.map((r) => r.studentId)))}>
          Select all
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>Clear</button>
        <span className="text-muted" style={{ fontSize: 12, marginLeft: 'auto' }}>
          {loading ? 'Loading…' : `${chosen.length} printable of ${rows.length}`}
        </span>
      </div>

      {canView && (
        <div className="ic-verify">
          <input
            type="text"
            value={verifyCode}
            onChange={(e) => setVerifyCode(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') verify(); }}
            placeholder="Scan or paste a card code to check it"
            aria-label="Card code to verify"
          />
          <button className="btn btn-ghost btn-sm" onClick={verify}>
            <Icon name="eye" /> Verify
          </button>
          {verifyResult && (
            <span className={verifyResult.ok ? 'text-muted' : 'text-danger'}>
              {verifyResult.text}
            </span>
          )}
        </div>
      )}

      {notice && <div className="alert alert-info">{notice}</div>}
      {error && <div className="alert alert-error">{error}</div>}

      {rows.length === 0 && !loading ? (
        <div className="empty-state">No students match this filter.</div>
      ) : (
        <div className="ic-grid">
          {rows.map((r) => {
            const card = r.card;
            const status = card ? card.status : 'none';
            return (
              <label key={r.studentId} className={`ic-card ${selected.has(r.studentId) ? 'on' : ''}`}>
                <input
                  type="checkbox"
                  checked={selected.has(r.studentId)}
                  disabled={!card}
                  onChange={() => toggle(r.studentId)}
                />
                <div className="ic-band" />
                <div className="ic-top">
                  {r.photo ? (
                    <img src={r.photo} alt="" />
                  ) : (
                    <div className="ic-photo">
                      {(r.firstName || '?')[0]}{(r.lastName || '')[0]}
                    </div>
                  )}
                  <div className="ic-meta">
                    <small>{schoolName}</small>
                    <strong>{r.name}</strong>
                    <span>Grade {r.grade}{r.section ? ` · ${r.section}` : ''}</span>
                    <em>{r.studentId}</em>
                  </div>
                </div>
                <div className="ic-status">
                  <span className={`ic-badge ${status}`}>
                    {status === 'active' ? `Active · expires ${fmtDate(card.expiresAt)}`
                      : status === 'none' ? 'No card'
                        : status}
                  </span>
                </div>
                <div className="ic-foot">
                  {card ? (
                    <>
                      {/* Server-rendered SVG, injected as markup. */}
                      <div className="ic-qr" dangerouslySetInnerHTML={{ __html: sanitizeHtml(r.qr) }} />
                      <code>{r.studentId}</code>
                    </>
                  ) : (
                    <span className="text-muted" style={{ fontSize: 11, padding: '6px 0' }}>
                      No card issued for this student yet.
                    </span>
                  )}
                </div>
                <div className="ic-actions" onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
                  <RowMenu
                    title="Card actions"
                    items={[
                      !card && canIssue && { label: 'Issue card', key: 'issue', onClick: () => openDialog('issue', r) },
                      card && (status === 'active' || status === 'expired') && canRenew && { label: 'Renew', key: 'renew', onClick: () => openDialog('renew', r) },
                      card && (status === 'active' || status === 'expired') && canRenew && { label: 'Replace', key: 'replace', onClick: () => openDialog('replace', r) },
                      card && status === 'active' && canRevoke && { label: 'Revoke', key: 'revoke', danger: true, onClick: () => openDialog('revoke', r) },
                      card && status === 'revoked' && canIssue && { label: 'Issue card', key: 'issue2', onClick: () => openDialog('issue', r) },
                      canView && { label: 'History', key: 'history', onClick: () => openDialog('history', r) }
                    ]}
                  />
                </div>
              </label>
            );
          })}
        </div>
      )}

      <Modal
        open={!!dialog}
        onClose={() => setDialog(null)}
        title={modalTitle}
        label={modalTitle}
      >
        {dialog && dialog.mode === 'history' ? (
          <div className="ic-history">
            {(dialog.student.cards || []).map((c) => (
              <div key={c._id} className="ic-history-card">
                <strong>{kindLabel(c.kind)}</strong>
                <span className={`ic-badge ${c.status}`}>{c.status}</span>
                <div className="text-muted" style={{ fontSize: 12 }}>
                  Issued {fmtDate(c.issuedAt)} · expires {fmtDate(c.expiresAt)} · by {c.issuedBy || '—'}
                  {c.reason ? ` · ${c.reason}` : ''}
                </div>
                <ul>
                  {(c.history || []).map((h, i) => (
                    <li key={i}>
                      <span className="ic-badge ghost">{h.event}</span>
                      {fmtDate(h.at)} · by {h.by || '—'}{h.reason ? ` · ${h.reason}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {!dialog.student.cards || dialog.student.cards.length === 0 ? (
              <div className="empty-state">No cards in this student's history.</div>
            ) : null}
          </div>
        ) : (
          <div className="form-grid">
            <label>
              Reason
              {['replace', 'revoke'].includes(dialog?.mode)
                ? <span className="text-danger"> *</span> : null}
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={dialog?.mode === 'issue' ? 'e.g. First issue' : 'e.g. Card lost, water damage, graduation…'}
              />
            </label>
            {dialog && (dialog.mode === 'issue' || dialog.mode === 'renew') && (
              <label>
                Valid until
                <input
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                />
                <small className="text-muted">Blank = ~10 months from now.</small>
              </label>
            )}
            {dialog && dialog.mode === 'revoke' && (
              <p className="text-muted" style={{ fontSize: 12.5 }}>
                Revoking stops this card permanently — useful for a graduating or
                withdrawn student. For a lost or damaged card use Replace.
              </p>
            )}
          </div>
        )}
        <div className="flex gap-2" style={{ marginTop: 14, justifyContent: 'flex-end' }}>
          <button className="btn btn-outline btn-sm" onClick={() => setDialog(null)}>Cancel</button>
          {dialog && dialog.mode !== 'history' && (
            <button className="btn btn-primary btn-sm" onClick={doAction} disabled={confirmDisabled}>
              {busy ? 'Saving…' : confirmLabel}
            </button>
          )}
        </div>
      </Modal>
    </div>
  );
}