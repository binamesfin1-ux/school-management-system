import { useEffect, useMemo, useState } from 'react';
import api from '../../api';
import { CriteriaSummary } from '../../components/Rating';
import Icon from '../../components/Icon';
import ConfirmDialog from './settings/ConfirmDialog';
import './settings/settings.css';

const TARGET_TYPES = [
  { value: 'teacher', label: 'Teachers', icon: 'grad', blurb: 'Teaching quality and classroom support' },
  { value: 'subject', label: 'Subjects', icon: 'book', blurb: 'Difficulty, relevance and syllabus fit' },
  { value: 'exam', label: 'Exams', icon: 'fileText', blurb: 'Question quality, fairness and time' },
  { value: 'service', label: 'Services', icon: 'building', blurb: 'Library, cafeteria, transport and labs' },
  { value: 'learningResource', label: 'Resources', icon: 'layers', blurb: 'Learning materials and accessibility' }
];

const SUMMARY_TABS = [
  { key: 'teacher', label: 'Teachers' },
  { key: 'subject', label: 'Subjects' },
  { key: 'exam', label: 'Exams' },
  { key: 'service', label: 'Services' },
  { key: 'learningResource', label: 'Resources' }
];

const TABS = [
  { key: 'criteria', label: 'Criteria', icon: 'star' },
  { key: 'restrictions', label: 'Restrict classes', icon: 'lock' },
  { key: 'summary', label: 'All ratings summary', icon: 'trend' }
];

const GRADES = Array.from({ length: 12 }, (_, index) => index + 1);

const EMPTY_SUMMARY = {
  teachers: [],
  subjects: [],
  exams: [],
  services: [],
  resources: [],
  stats: null,
  range: null
};

function categoryLabel(value) {
  return TARGET_TYPES.find((entry) => entry.value === value)?.label || value;
}

function formatWhen(value) {
  if (!value) return 'Legacy criterion';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Legacy criterion';
  return `Updated ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

function sortedGrades(list) {
  return [...new Set((list || []).map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
}

function sameGrades(a, b) {
  const left = sortedGrades(a);
  const right = sortedGrades(b);
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function summaryItems(summary) {
  return {
    teacher: summary.teachers || [],
    subject: summary.subjects || [],
    exam: summary.exams || [],
    service: summary.services || [],
    learningResource: summary.resources || []
  };
}

export default function RatingCriteria({ embedded = false, initialTab = 'criteria', tabRequest = null, onChanged }) {
  const [criteria, setCriteria] = useState([]);
  const [usage, setUsage] = useState({});
  const [restrictions, setRestrictions] = useState({});
  const [restrictionDraft, setRestrictionDraft] = useState({});
  const [summary, setSummary] = useState(EMPTY_SUMMARY);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState({});
  const [tab, setTab] = useState(TABS.some((entry) => entry.key === initialTab) ? initialTab : 'criteria');

  const [activeCategory, setActiveCategory] = useState('teacher');
  const [form, setForm] = useState({ targetType: 'teacher', name: '', order: '', active: true });
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  const [actionError, setActionError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(null);

  const [restrictTarget, setRestrictTarget] = useState('teacher');
  const [confirmRestriction, setConfirmRestriction] = useState(false);

  const [summaryCategory, setSummaryCategory] = useState('teacher');
  const [summarySearch, setSummarySearch] = useState('');
  const [rangeDraft, setRangeDraft] = useState({ from: '', to: '' });
  const [appliedRange, setAppliedRange] = useState({ from: '', to: '' });
  const [summaryLoading, setSummaryLoading] = useState(false);

  useEffect(() => {
    if (TABS.some((entry) => entry.key === initialTab)) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (tabRequest?.tab && TABS.some((entry) => entry.key === tabRequest.tab)) {
      setTab(tabRequest.tab);
    }
  }, [tabRequest]);

  useEffect(() => {
    loadAll();
  }, []);

  async function loadAll() {
    setLoading(true);
    const [criteriaResult, restrictionsResult, summaryResult] = await Promise.allSettled([
      api.get('/ratings/criteria'),
      api.get('/ratings/restrictions'),
      api.get('/ratings/admin-summary')
    ]);
    const nextErrors = {};
    if (criteriaResult.status === 'fulfilled') {
      setCriteria(criteriaResult.value.data.criteria || []);
    } else {
      nextErrors.criteria = criteriaResult.reason?.response?.data?.error || 'The criteria list could not be loaded.';
    }
    if (restrictionsResult.status === 'fulfilled') {
      const data = restrictionsResult.value.data.restrictions || {};
      setRestrictions(data);
      setRestrictionDraft(data);
    } else {
      nextErrors.restrictions = restrictionsResult.reason?.response?.data?.error || 'Class restrictions could not be loaded.';
    }
    if (summaryResult.status === 'fulfilled') {
      setSummary({ ...EMPTY_SUMMARY, ...summaryResult.value.data });
    } else {
      nextErrors.summary = summaryResult.reason?.response?.data?.error || 'The ratings summary could not be loaded.';
    }
    setErrors(nextErrors);
    setLoading(false);
    // Usage counts are an enhancement used to protect historical ratings. A
    // failure here must not hide the criteria list itself.
    try {
      const usageResult = await api.get('/ratings/criteria-usage');
      setUsage(usageResult.data.usage || {});
    } catch {
      setUsage({});
    }
  }

  async function loadCriteria() {
    try {
      const [list, counts] = await Promise.all([
        api.get('/ratings/criteria'),
        api.get('/ratings/criteria-usage')
      ]);
      setCriteria(list.data.criteria || []);
      setUsage(counts.data.usage || {});
      setErrors((previous) => ({ ...previous, criteria: '' }));
    } catch (error) {
      setErrors((previous) => ({
        ...previous,
        criteria: error.response?.data?.error || 'The criteria list could not be refreshed.'
      }));
    }
  }

  async function loadRestrictions() {
    try {
      const result = await api.get('/ratings/restrictions');
      const data = result.data.restrictions || {};
      setRestrictions(data);
      setRestrictionDraft(data);
      setErrors((previous) => ({ ...previous, restrictions: '' }));
    } catch (error) {
      setErrors((previous) => ({
        ...previous,
        restrictions: error.response?.data?.error || 'Class restrictions could not be refreshed.'
      }));
    }
  }

  async function loadSummary(range = appliedRange) {
    setSummaryLoading(true);
    try {
      const params = new URLSearchParams();
      if (range.from) params.set('from', range.from);
      if (range.to) params.set('to', range.to);
      const suffix = params.toString() ? `?${params.toString()}` : '';
      const result = await api.get(`/ratings/admin-summary${suffix}`);
      setSummary({ ...EMPTY_SUMMARY, ...result.data });
      setErrors((previous) => ({ ...previous, summary: '' }));
    } catch (error) {
      setErrors((previous) => ({
        ...previous,
        summary: error.response?.data?.error || 'The ratings summary could not be refreshed.'
      }));
    } finally {
      setSummaryLoading(false);
    }
  }

  const itemsByCategory = useMemo(() => {
    const map = {};
    for (const category of TARGET_TYPES) {
      map[category.value] = criteria
        .filter((criterion) => criterion.targetType === category.value)
        .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0)
          || new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    }
    return map;
  }, [criteria]);

  const categoryItems = itemsByCategory[activeCategory] || [];
  const summaryData = useMemo(() => summaryItems(summary), [summary]);
  const activeSummary = summaryData[summaryCategory] || [];

  const summaryFiltered = useMemo(() => {
    const needle = summarySearch.trim().toLowerCase();
    if (!needle) return activeSummary;
    return activeSummary.filter((item) => {
      const haystack = [item.name, item.role, item.gradeLevel, item.subject]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [activeSummary, summarySearch]);

  const stats = useMemo(() => {
    if (summary.stats) return summary.stats;
    const computed = { totalRatings: 0, categories: {} };
    for (const [key, rows] of Object.entries(summaryData)) {
      const ratings = rows.reduce((sum, row) => sum + Number(row.ratingCount || 0), 0);
      const weighted = rows.reduce((sum, row) => sum + Number(row.overall || 0) * Number(row.ratingCount || 0), 0);
      computed.totalRatings += ratings;
      computed.categories[key] = {
        targets: rows.length,
        ratedTargets: rows.filter((row) => Number(row.ratingCount || 0) > 0).length,
        ratings,
        average: ratings ? +(weighted / ratings).toFixed(2) : 0
      };
    }
    return computed;
  }, [summary.stats, summaryData]);

  const summaryCriteria = criteria.filter((criterion) => criterion.targetType === summaryCategory);
  const summaryActiveCriteria = summaryCriteria.filter((criterion) => criterion.active).length;

  const restrictionTargetDraft = sortedGrades(restrictionDraft[restrictTarget]);
  const restrictionTargetSaved = sortedGrades(restrictions[restrictTarget]);
  const restrictionDirty = !sameGrades(restrictionTargetDraft, restrictionTargetSaved);

  function showMessage(type, text) {
    setMessage({ type, text });
    setActionError('');
  }

  function showError(error, fallback) {
    setActionError(error.response?.data?.error || fallback);
    setMessage(null);
  }

  function selectTab(nextTab) {
    setTab(nextTab);
    setActionError('');
    setMessage(null);
  }

  function selectCategory(value) {
    setActiveCategory(value);
    setForm((previous) => ({ ...previous, targetType: value }));
    setEditing(null);
    setActionError('');
  }

  async function addCriterion(event) {
    event.preventDefault();
    setActionError('');
    setMessage(null);
    const name = form.name.trim();
    if (!name) {
      setActionError('Criterion name is required.');
      return;
    }
    let order;
    if (String(form.order).trim() !== '') {
      order = Number(form.order);
      if (!Number.isInteger(order) || order < 0 || order > 100000) {
        setActionError('Display order must be a whole number between 0 and 100000.');
        return;
      }
    }
    setBusy('add');
    try {
      await api.post('/ratings/criteria', {
        targetType: form.targetType,
        name,
        active: form.active,
        ...(order === undefined ? {} : { order })
      });
      setForm((previous) => ({ ...previous, name: '', order: '', active: true }));
      setActiveCategory(form.targetType);
      showMessage('success', `“${name}” was added to ${categoryLabel(form.targetType)} criteria.`);
      await loadCriteria();
      onChanged?.();
    } catch (error) {
      showError(error, 'The criterion could not be added.');
    } finally {
      setBusy('');
    }
  }

  function startEdit(criterion) {
    setEditing({
      id: criterion._id,
      name: criterion.name,
      order: String(criterion.order ?? 0),
      active: criterion.active !== false,
      updatedAt: criterion.updatedAt || null
    });
    setActionError('');
    setMessage(null);
  }

  async function saveEdit() {
    if (!editing) return;
    const name = editing.name.trim();
    if (!name) {
      setActionError('Criterion name is required.');
      return;
    }
    const order = Number(editing.order);
    if (!Number.isInteger(order) || order < 0 || order > 100000) {
      setActionError('Display order must be a whole number between 0 and 100000.');
      return;
    }
    setBusy(editing.id);
    try {
      await api.put(`/ratings/criteria/${editing.id}`, {
        name,
        order,
        active: editing.active,
        expectedUpdatedAt: editing.updatedAt
      });
      showMessage('success', 'Criterion updated.');
      setEditing(null);
      await loadCriteria();
      onChanged?.();
    } catch (error) {
      showError(error, 'The criterion could not be updated.');
      if (error.response?.status === 409) {
        setEditing(null);
        await loadCriteria();
      }
    } finally {
      setBusy('');
    }
  }

  async function toggleActive(criterion) {
    setBusy(criterion._id);
    setActionError('');
    try {
      await api.put(`/ratings/criteria/${criterion._id}`, {
        active: criterion.active === false,
        expectedUpdatedAt: criterion.updatedAt || null
      });
      showMessage('success', criterion.active === false ? 'Criterion activated.' : 'Criterion deactivated. Historical ratings are preserved.');
      await loadCriteria();
      onChanged?.();
    } catch (error) {
      showError(error, 'The criterion could not be changed.');
      if (error.response?.status === 409) await loadCriteria();
    } finally {
      setBusy('');
    }
  }

  async function deleteCriterion(criterion) {
    const used = Number(usage[criterion._id] || 0);
    if (used > 0) {
      setActionError(`“${criterion.name}” is used by ${used} submitted rating${used === 1 ? '' : 's'}. Deactivate it instead to preserve the historical results.`);
      return;
    }
    setConfirmDelete(criterion);
  }

  async function confirmDeleteCriterion() {
    if (!confirmDelete) return;
    setBusy(confirmDelete._id);
    try {
      await api.delete(`/ratings/criteria/${confirmDelete._id}`);
      showMessage('success', `“${confirmDelete.name}” was deleted.`);
      setConfirmDelete(null);
      await loadCriteria();
      onChanged?.();
    } catch (error) {
      showError(error, 'The criterion could not be deleted.');
      setConfirmDelete(null);
    } finally {
      setBusy('');
    }
  }

  async function moveCriterion(criterion, direction) {
    const items = itemsByCategory[activeCategory] || [];
    const index = items.findIndex((item) => item._id === criterion._id);
    const targetIndex = index + (direction === 'up' ? -1 : 1);
    if (index < 0 || targetIndex < 0 || targetIndex >= items.length) return;
    const reordered = [...items];
    [reordered[index], reordered[targetIndex]] = [reordered[targetIndex], reordered[index]];
    const expectedOrders = Object.fromEntries(items.map((item) => [item._id, item.order]));
    setBusy(criterion._id);
    setActionError('');
    try {
      const result = await api.post('/ratings/criteria/reorder', {
        targetType: activeCategory,
        orderedIds: reordered.map((item) => item._id),
        expectedOrders
      });
      setCriteria((previous) => [
        ...previous.filter((item) => item.targetType !== activeCategory),
        ...(result.data.criteria || [])
      ]);
      showMessage('success', 'Display order saved for everyone.');
      onChanged?.();
    } catch (error) {
      showError(error, 'The order could not be saved.');
      if (error.response?.status === 409) await loadCriteria();
    } finally {
      setBusy('');
    }
  }

  function toggleRestrictionGrade(grade) {
    const current = sortedGrades(restrictionDraft[restrictTarget]);
    const next = current.includes(grade)
      ? current.filter((value) => value !== grade)
      : [...current, grade].sort((a, b) => a - b);
    setRestrictionDraft((previous) => ({ ...previous, [restrictTarget]: next }));
    setActionError('');
    setMessage(null);
  }

  function setAllRestrictionGrades(selected) {
    setRestrictionDraft((previous) => ({
      ...previous,
      [restrictTarget]: selected ? GRADES : []
    }));
    setActionError('');
    setMessage(null);
  }

  function resetRestrictions() {
    setRestrictionDraft((previous) => ({
      ...previous,
      [restrictTarget]: sortedGrades(restrictions[restrictTarget])
    }));
    setActionError('');
    setMessage(null);
  }

  async function saveRestrictions() {
    const grades = sortedGrades(restrictionDraft[restrictTarget]);
    setBusy('restrictions');
    setActionError('');
    try {
      const result = await api.post('/ratings/restrictions', {
        targetType: restrictTarget,
        excludedGrades: grades
      });
      setRestrictions((previous) => ({
        ...previous,
        [restrictTarget]: result.data.excludedGrades || []
      }));
      setRestrictionDraft((previous) => ({
        ...previous,
        [restrictTarget]: result.data.excludedGrades || []
      }));
      setConfirmRestriction(false);
      showMessage('success', grades.length
        ? `Grades ${grades.join(', ')} can no longer rate ${categoryLabel(restrictTarget).toLowerCase()}.`
        : `All grades can rate ${categoryLabel(restrictTarget).toLowerCase()} again.`);
      onChanged?.();
    } catch (error) {
      showError(error, 'Class restrictions could not be saved.');
      setConfirmRestriction(false);
    } finally {
      setBusy('');
    }
  }

  function requestSaveRestrictions() {
    if (sortedGrades(restrictionDraft[restrictTarget]).length === 12) {
      setConfirmRestriction(true);
      return;
    }
    saveRestrictions();
  }

  function applySummaryRange() {
    const next = { from: rangeDraft.from, to: rangeDraft.to };
    setAppliedRange(next);
    loadSummary(next);
  }

  function clearSummaryRange() {
    const next = { from: '', to: '' };
    setRangeDraft(next);
    setAppliedRange(next);
    loadSummary(next);
  }

  if (loading) {
    return (
      <div className={embedded ? 'set-embedded' : 'page fade-in'}>
        <div className="set-rating-loading">
          <span className="spinner" />
          <p>Loading rating configuration…</p>
        </div>
      </div>
    );
  }

  const rootClass = embedded ? 'set-embedded' : 'page fade-in';
  const blockedCount = (value) => sortedGrades(restrictions[value]).length;

  return (
    <div className={rootClass}>
      {!embedded && (
        <div className="set-standalone-head">
          <h2 className="page-title">Ratings Configuration</h2>
          <p>Manage what students can rate, which classes may rate it, and the school-wide results.</p>
        </div>
      )}

      <div className="set-tabbar" role="tablist" aria-label="Ratings configuration sections">
        {TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            role="tab"
            aria-selected={tab === entry.key}
            className={`set-tab${tab === entry.key ? ' is-active' : ''}`}
            onClick={() => selectTab(entry.key)}
          >
            <Icon name={entry.icon} size={15} />
            {entry.label}
          </button>
        ))}
      </div>

      {message && (
        <div className={`set-banner ${message.type}`} role="status">
          <Icon name={message.type === 'error' ? 'alert' : 'checkCircle'} size={16} />
          <span>{message.text}</span>
        </div>
      )}
      {actionError && (
        <div className="set-banner error" role="alert">
          <Icon name="alert" size={16} />
          <span>{actionError}</span>
        </div>
      )}

      {tab === 'criteria' && (
        <div className="set-rating-panel">
          {errors.criteria && (
            <div className="set-banner error" role="alert">
              <Icon name="alert" size={16} />
              <span>{errors.criteria}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={loadCriteria}>Retry</button>
            </div>
          )}

          <div className="set-rating-cat-grid">
            {TARGET_TYPES.map((category) => {
              const items = itemsByCategory[category.value] || [];
              const active = items.filter((criterion) => criterion.active !== false).length;
              return (
                <button
                  key={category.value}
                  type="button"
                  className={`set-rating-cat${activeCategory === category.value ? ' is-active' : ''}`}
                  aria-pressed={activeCategory === category.value}
                  onClick={() => selectCategory(category.value)}
                >
                  <span className="set-rating-cat-icon"><Icon name={category.icon} size={17} /></span>
                  <span className="set-rating-cat-body">
                    <strong>{category.label}</strong>
                    <small>{active} active · {items.length - active} inactive</small>
                  </span>
                  <span className="set-rating-cat-count">{items.length}</span>
                </button>
              );
            })}
          </div>

          <form className="set-card set-criterion-form" onSubmit={addCriterion}>
            <div className="set-card-head">
              <div>
                <h3>Add new criterion</h3>
                <p>New criteria start in the category you choose and appear on the student rating form when active.</p>
              </div>
            </div>
            <div className="set-form-grid">
              <label>
                <span>Category</span>
                <select
                  value={form.targetType}
                  onChange={(event) => setForm((previous) => ({ ...previous, targetType: event.target.value }))}
                >
                  {TARGET_TYPES.map((category) => (
                    <option key={category.value} value={category.value}>{category.label}</option>
                  ))}
                </select>
              </label>
              <label className="set-form-grow">
                <span>Criterion name</span>
                <input
                  value={form.name}
                  maxLength={80}
                  placeholder={`e.g. ${form.targetType === 'teacher' ? 'Clarity of explanation' : 'Relevance to syllabus'}`}
                  onChange={(event) => setForm((previous) => ({ ...previous, name: event.target.value }))}
                />
              </label>
              <label>
                <span>Display order <small>(optional)</small></span>
                <input
                  type="number"
                  min={0}
                  max={100000}
                  step={1}
                  value={form.order}
                  placeholder="Auto"
                  onChange={(event) => setForm((previous) => ({ ...previous, order: event.target.value }))}
                />
              </label>
              <label className="set-checkbox-label">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(event) => setForm((previous) => ({ ...previous, active: event.target.checked }))}
                />
                Active
              </label>
              <button type="submit" className="btn btn-primary btn-sm" disabled={busy === 'add'}>
                {busy === 'add' ? 'Adding…' : 'Add criterion'}
              </button>
            </div>
          </form>

          <div className="set-card">
            <div className="set-card-head">
              <div>
                <h3>{categoryLabel(activeCategory)} criteria</h3>
                <p>{TARGET_TYPES.find((entry) => entry.value === activeCategory)?.blurb}</p>
              </div>
              <span className="set-pill set-pill-neutral">{categoryItems.length} total</span>
            </div>

            {categoryItems.length === 0 ? (
              <div className="set-empty-state">
                <Icon name="star" size={20} />
                <p>No criteria in this category yet. Add the first one above.</p>
              </div>
            ) : (
              <ul className="set-criterion-list">
                {categoryItems.map((criterion, index) => {
                  const used = Number(usage[criterion._id] || 0);
                  const isEditing = editing?.id === criterion._id;
                  return (
                    <li key={criterion._id} className={`set-criterion${isEditing ? ' is-editing' : ''}`}>
                      {isEditing ? (
                        <div className="set-criterion-edit">
                          <input
                            value={editing.name}
                            maxLength={80}
                            aria-label="Criterion name"
                            onChange={(event) => setEditing((previous) => ({ ...previous, name: event.target.value }))}
                          />
                          <input
                            type="number"
                            min={0}
                            max={100000}
                            step={1}
                            value={editing.order}
                            aria-label="Display order"
                            onChange={(event) => setEditing((previous) => ({ ...previous, order: event.target.value }))}
                          />
                          <label className="set-checkbox-label">
                            <input
                              type="checkbox"
                              checked={editing.active}
                              onChange={(event) => setEditing((previous) => ({ ...previous, active: event.target.checked }))}
                            />
                            Active
                          </label>
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy === criterion._id} onClick={saveEdit}>
                            {busy === criterion._id ? 'Saving…' : 'Save'}
                          </button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                        </div>
                      ) : (
                        <>
                          <div className="set-criterion-main">
                            <div className="set-criterion-title">
                              <strong>{criterion.name}</strong>
                              <span className={`set-pill ${criterion.active !== false ? 'set-pill-success' : 'set-pill-neutral'}`}>
                                {criterion.active !== false ? 'Active' : 'Inactive'}
                              </span>
                              {used > 0 && <span className="set-pill set-pill-neutral">Used in {used} rating{used === 1 ? '' : 's'}</span>}
                            </div>
                            <div className="set-criterion-meta">
                              <span>Display order {criterion.order ?? 0}</span>
                              <span>·</span>
                              <span>{formatWhen(criterion.updatedAt)}</span>
                            </div>
                          </div>
                          <div className="set-criterion-actions">
                            <button
                              type="button"
                              className="set-icon-btn"
                              title="Move up"
                              aria-label={`Move ${criterion.name} up`}
                              disabled={index === 0 || busy === criterion._id}
                              onClick={() => moveCriterion(criterion, 'up')}
                            >
                              <span aria-hidden="true">↑</span>
                            </button>
                            <button
                              type="button"
                              className="set-icon-btn"
                              title="Move down"
                              aria-label={`Move ${criterion.name} down`}
                              disabled={index === categoryItems.length - 1 || busy === criterion._id}
                              onClick={() => moveCriterion(criterion, 'down')}
                            >
                              <span aria-hidden="true">↓</span>
                            </button>
                            <button
                              type="button"
                              className="set-icon-btn"
                              title="Edit criterion"
                              aria-label={`Edit ${criterion.name}`}
                              disabled={busy === criterion._id}
                              onClick={() => startEdit(criterion)}
                            >
                              <Icon name="edit" size={15} />
                            </button>
                            <button
                              type="button"
                              className="set-icon-btn"
                              title={criterion.active !== false ? 'Deactivate criterion' : 'Activate criterion'}
                              aria-label={criterion.active !== false ? `Deactivate ${criterion.name}` : `Activate ${criterion.name}`}
                              disabled={busy === criterion._id}
                              onClick={() => toggleActive(criterion)}
                            >
                              <Icon name={criterion.active !== false ? 'eye' : 'checkCircle'} size={15} />
                            </button>
                            <button
                              type="button"
                              className="set-icon-btn set-icon-danger"
                              title={used > 0 ? 'Used criteria can be deactivated, not deleted' : 'Delete criterion'}
                              aria-label={`Delete ${criterion.name}`}
                              disabled={busy === criterion._id}
                              onClick={() => deleteCriterion(criterion)}
                            >
                              <Icon name="trash" size={15} />
                            </button>
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="set-card-foot">
              <p className="set-muted set-foot-note">
                Deleting is only offered for criteria that have never been used. Used criteria can be
                deactivated so historical rating summaries keep their original meaning.
              </p>
            </div>
          </div>
        </div>
      )}

      {tab === 'restrictions' && (
        <div className="set-rating-panel">
          {errors.restrictions && (
            <div className="set-banner error" role="alert">
              <Icon name="alert" size={16} />
              <span>{errors.restrictions}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={loadRestrictions}>Retry</button>
            </div>
          )}

          <div className="set-rating-cat-grid">
            {TARGET_TYPES.map((category) => (
              <button
                key={category.value}
                type="button"
                className={`set-rating-cat${restrictTarget === category.value ? ' is-active' : ''}`}
                aria-pressed={restrictTarget === category.value}
                onClick={() => setRestrictTarget(category.value)}
              >
                <span className="set-rating-cat-icon"><Icon name={category.icon} size={17} /></span>
                <span className="set-rating-cat-body">
                  <strong>{category.label}</strong>
                  <small>{blockedCount(category.value) === 0 ? 'All grades allowed' : `${blockedCount(category.value)} grades blocked`}</small>
                </span>
                <span className={`set-rating-cat-count${blockedCount(category.value) ? ' is-blocked' : ''}`}>
                  {blockedCount(category.value)}
                </span>
              </button>
            ))}
          </div>

          <div className="set-card">
            <div className="set-card-head">
              <div>
                <h3>Restrict classes from rating {categoryLabel(restrictTarget).toLowerCase()}</h3>
                <p>Selected grades are blocked when students open this category and when they submit a rating.</p>
              </div>
              {restrictionDirty
                ? <span className="set-pill set-pill-amber">Unsaved</span>
                : <span className="set-pill set-pill-success">Saved</span>}
            </div>

            <div className="set-callout info">
              <Icon name="lock" size={16} />
              <p>
                This is the existing rating restriction, enforced by the API rather than only hidden in the
                interface. Grades that are not selected keep their normal access.
              </p>
            </div>

            <div className="set-grade-chips" role="group" aria-label={`Grades blocked from rating ${categoryLabel(restrictTarget).toLowerCase()}`}>
              {GRADES.map((grade) => {
                const selected = restrictionTargetDraft.includes(grade);
                return (
                  <button
                    key={grade}
                    type="button"
                    className={`set-grade-chip${selected ? ' is-selected' : ''}`}
                    aria-pressed={selected}
                    onClick={() => toggleRestrictionGrade(grade)}
                  >
                    Grade {grade}
                  </button>
                );
              })}
            </div>

            <div className="set-restriction-current">
              <strong>Current saved configuration:</strong>{' '}
              {restrictionTargetSaved.length === 0
                ? `All grades can rate ${categoryLabel(restrictTarget).toLowerCase()}.`
                : `Grades ${restrictionTargetSaved.join(', ')} cannot rate ${categoryLabel(restrictTarget).toLowerCase()}.`}
            </div>

            <div className="set-card-foot">
              <div className="set-foot-note">
                {restrictionTargetDraft.length === 12 && (
                  <span className="set-inline-warning">Every grade will be blocked from this category.</span>
                )}
              </div>
              <div className="set-action-row">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAllRestrictionGrades(true)}>Select all</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAllRestrictionGrades(false)}>Clear selection</button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={!restrictionDirty || busy === 'restrictions'}
                  onClick={resetRestrictions}
                >
                  Reset
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!restrictionDirty || busy === 'restrictions'}
                  onClick={requestSaveRestrictions}
                >
                  {busy === 'restrictions' ? 'Saving…' : 'Save restrictions'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'summary' && (
        <div className="set-rating-panel">
          {errors.summary && (
            <div className="set-banner error" role="alert">
              <Icon name="alert" size={16} />
              <span>{errors.summary}</span>
              <button type="button" className="btn btn-outline btn-sm" onClick={() => loadSummary()}>Retry</button>
            </div>
          )}

          <div className="set-summary-stats">
            <div className="set-stat-card">
              <span className="set-stat-label">Total ratings</span>
              <strong>{stats.totalRatings || 0}</strong>
              <small>{appliedRange.from || appliedRange.to ? 'In the selected period' : 'All time'}</small>
            </div>
            {TARGET_TYPES.map((category) => {
              const stat = stats.categories?.[category.value] || {};
              return (
                <div className="set-stat-card" key={category.value}>
                  <span className="set-stat-label">{category.label}</span>
                  <strong>{Number(stat.ratings || 0)}</strong>
                  <small>
                    {Number(stat.average || 0).toFixed(1)} avg · {stat.ratedTargets || 0} of {stat.targets || 0} rated
                  </small>
                </div>
              );
            })}
          </div>

          <div className="set-card set-summary-filters">
            <div className="set-filter-row">
              <label>
                <span>From</span>
                <input
                  type="date"
                  value={rangeDraft.from}
                  onChange={(event) => setRangeDraft((previous) => ({ ...previous, from: event.target.value }))}
                />
              </label>
              <label>
                <span>To</span>
                <input
                  type="date"
                  value={rangeDraft.to}
                  onChange={(event) => setRangeDraft((previous) => ({ ...previous, to: event.target.value }))}
                />
              </label>
              <button type="button" className="btn btn-primary btn-sm" disabled={summaryLoading} onClick={applySummaryRange}>
                {summaryLoading ? 'Loading…' : 'Apply range'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={clearSummaryRange}>All time</button>
              <div className="set-search-inline set-summary-search">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  value={summarySearch}
                  placeholder="Search rated items…"
                  aria-label="Search rated items"
                  onChange={(event) => setSummarySearch(event.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="set-tabbar set-summary-tabs" role="tablist" aria-label="Ratings summary categories">
            {SUMMARY_TABS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                aria-selected={summaryCategory === entry.key}
                className={`set-tab${summaryCategory === entry.key ? ' is-active' : ''}`}
                onClick={() => setSummaryCategory(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </div>

          <div className="set-summary-meta">
            <span>{summaryActiveCriteria} active criteria · {summaryCriteria.length - summaryActiveCriteria} inactive</span>
            <span>Teacher averages are private to the director and the rated teacher; students never see them.</span>
          </div>

          {summaryLoading ? (
            <div className="set-rating-loading"><span className="spinner" /><p>Loading summary…</p></div>
          ) : activeSummary.length === 0 ? (
            <div className="set-empty-state">
              <Icon name="trend" size={20} />
              <p>No ratings yet in this category{appliedRange.from || appliedRange.to ? ' for the selected period' : ''}.</p>
            </div>
          ) : summaryFiltered.length === 0 ? (
            <div className="set-empty-state">
              <Icon name="search" size={20} />
              <p>No rated items match “{summarySearch}”.</p>
            </div>
          ) : (
            <div className="set-summary-grid">
              {summaryFiltered.map((item) => (
                <article key={`${item.targetType}-${item.targetId}`} className="set-card set-summary-card">
                  <header>
                    <div>
                      <h4>{item.name}</h4>
                      <p>
                        {item.role ? item.role.replace(/_/g, ' ') : null}
                        {item.role && item.gradeLevel ? ' · ' : null}
                        {item.gradeLevel ? `Grade ${item.gradeLevel}` : null}
                        {!item.role && !item.gradeLevel && item.subject ? item.subject : null}
                      </p>
                    </div>
                    <span className={`set-pill ${Number(item.ratingCount || 0) ? 'set-pill-success' : 'set-pill-neutral'}`}>
                      {Number(item.ratingCount || 0)} rating{Number(item.ratingCount || 0) === 1 ? '' : 's'}
                    </span>
                  </header>
                  <CriteriaSummary
                    criteria={item.criteria || []}
                    overall={item.overall || 0}
                    count={item.ratingCount || 0}
                    showAggregate
                    showReviews
                    reviews={item.reviews || []}
                  />
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title="Delete this criterion?"
        confirmLabel="Delete criterion"
        tone="danger"
        busy={busy === confirmDelete?._id}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={confirmDeleteCriterion}
      >
        <p>
          <strong>{confirmDelete?.name}</strong> has never been used in a submitted rating, so deleting it
          will not remove any existing feedback. It will disappear from future rating forms.
        </p>
      </ConfirmDialog>

      <ConfirmDialog
        open={confirmRestriction}
        title="Block every grade?"
        confirmLabel="Block all grades"
        tone="danger"
        busy={busy === 'restrictions'}
        onCancel={() => setConfirmRestriction(false)}
        onConfirm={saveRestrictions}
      >
        <p>
          Every grade will be blocked from rating {categoryLabel(restrictTarget).toLowerCase()}. Students
          will still be able to rate the other categories unless those are restricted separately.
        </p>
      </ConfirmDialog>
    </div>
  );
}
