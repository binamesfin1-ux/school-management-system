import { useEffect, useMemo, useRef, useState } from 'react';
import api, { assetUrl } from '../../api';
import { useAuth } from '../../context/AuthContext';
import { usePortalBase, useRoleFlags } from '../../utils/portal';
import Icon from '../../components/Icon';
import IdentityPanel from './settings/IdentityPanel';
import AcademicRulesPanel from './settings/AcademicRulesPanel';
import AdvancedPanel from './settings/AdvancedPanel';
import ConfirmDialog from './settings/ConfirmDialog';
import RatingCriteria from './RatingCriteria';
import './settings/settings.css';

const GRADES = Array.from({ length: 12 }, (_, index) => index + 1);

const SECTION_META = {
  identity: { label: 'School identity', description: 'Branding and workspace mark', icon: 'building' },
  academic: { label: 'Academic rules', description: 'Pass marks and pass/fail subjects', icon: 'book' },
  ratings: { label: 'Ratings & feedback', description: 'Criteria, class access and results', icon: 'star' },
  advanced: { label: 'Advanced', description: 'School record and configuration health', icon: 'settings' }
};

const SEARCH_ENTRIES = [
  {
    id: 'logo',
    section: 'identity',
    anchor: 'set-school-logo',
    label: 'School logo',
    description: 'Upload, replace or remove the logo used by every workspace.',
    keywords: 'branding image upload remove identity mark'
  },
  {
    id: 'pass-rules',
    section: 'academic',
    anchor: 'set-pass-rules',
    label: 'Pass rules by grade',
    description: 'Set the minimum pass mark for Grades 1–12.',
    keywords: 'pass mark percentage grade threshold report card'
  },
  ...GRADES.map((grade) => ({
    id: `grade-${grade}`,
    section: 'academic',
    grade,
    label: `Grade ${grade} pass mark`,
    description: `Jump to the Grade ${grade} pass rule.`,
    keywords: `grade ${grade} pass mark percentage`
  })),
  {
    id: 'subjects',
    section: 'academic',
    anchor: 'set-pass-fail-subjects',
    label: 'Failing / pass-fail subjects',
    description: 'Choose which subjects decide a student’s overall pass or fail.',
    keywords: 'ees failing subjects pass fail participation average only'
  },
  {
    id: 'criteria',
    section: 'ratings',
    ratingsTab: 'criteria',
    label: 'Rating criteria',
    description: 'Add, edit, reorder and deactivate rating criteria.',
    keywords: 'teacher subject exam service learning resource criteria'
  },
  {
    id: 'restrictions',
    section: 'ratings',
    ratingsTab: 'restrictions',
    label: 'Restrict classes',
    description: 'Block selected grades from rating a category.',
    keywords: 'restrict classes grades feedback block access'
  },
  {
    id: 'summary',
    section: 'ratings',
    ratingsTab: 'summary',
    label: 'All ratings summary',
    description: 'School-wide rating counts, averages and anonymous reviews.',
    keywords: 'ratings summary averages feedback reviews'
  },
  {
    id: 'health',
    section: 'advanced',
    label: 'Configuration health',
    description: 'Check duplicate subject configurations and school details.',
    keywords: 'health duplicate subjects school identifier record'
  },
  {
    id: 'ai-provider',
    section: 'advanced',
    anchor: 'set-ai-title',
    label: 'AI provider',
    description: 'Use the shared platform model or bring this school’s own API key.',
    keywords: 'ai provider api key openai anthropic gemini deepseek groq model bnexus'
  }
];

function setEquals(left, right) {
  if (left.size !== right.size) return false;
  for (const value of left) if (!right.has(value)) return false;
  return true;
}

function rulesEqual(left, right) {
  return GRADES.every((grade) => String(left[grade] ?? '') === String(right[grade] ?? ''));
}

function formatLastSaved(value) {
  if (!value) return 'No settings saved yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'No settings saved yet';
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  return sameDay
    ? `Today at ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
    : date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
}

function roleLabel(role) {
  if (role === 'admin' || role === 'director') return 'Director';
  if (role === 'academics') return 'Academic coordinator';
  if (role === 'registrar') return 'Registrar';
  return role ? role.replace(/_/g, ' ') : 'Staff';
}

function sectionLabel(id) {
  return SECTION_META[id]?.label || '';
}

export default function Settings() {
  const { session, setSession } = useAuth();
  const { isDirector, canEditCurriculum, workspaceScoped } = useRoleFlags();
  const base = usePortalBase();

  // Branding belongs to the director's own workspace. A director reviewing the
  // academic coordinator's workspace keeps that workspace's read-only boundary.
  const showIdentity = isDirector && !workspaceScoped;
  const showRatings = isDirector && !workspaceScoped;
  const canEditAcademic = canEditCurriculum;

  const defaultSection = showIdentity ? 'identity' : 'academic';
  const [activeSection, setActiveSection] = useState(defaultSection);
  const [ratingTab, setRatingTab] = useState('criteria');
  const [ratingRequest, setRatingRequest] = useState(null);
  const [highlightGrade, setHighlightGrade] = useState(null);

  const [school, setSchool] = useState(null);
  const [stats, setStats] = useState({});
  const [lastSaved, setLastSaved] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [subjects, setSubjects] = useState([]);
  const [subjectsLoading, setSubjectsLoading] = useState(true);
  const [subjectsError, setSubjectsError] = useState('');

  const [rules, setRules] = useState({});
  const [savedRules, setSavedRules] = useState({});
  const [ees, setEes] = useState(new Set());
  const [savedEes, setSavedEes] = useState(new Set());

  const [savingRules, setSavingRules] = useState(false);
  const [savingSubjects, setSavingSubjects] = useState(false);
  const [savingAll, setSavingAll] = useState(false);
  const [ruleMessage, setRuleMessage] = useState(null);
  const [subjectMessage, setSubjectMessage] = useState(null);
  const [headerMessage, setHeaderMessage] = useState(null);
  const [confirm, setConfirm] = useState(null);

  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef(null);

  const sections = useMemo(() => ([
    { id: 'identity', visible: showIdentity },
    { id: 'academic', visible: true },
    { id: 'ratings', visible: showRatings },
    { id: 'advanced', visible: true }
  ].filter((entry) => entry.visible)), [showIdentity, showRatings]);

  const effectiveSection = sections.some((entry) => entry.id === activeSection)
    ? activeSection
    : sections[0]?.id || 'academic';

  const ruleErrors = useMemo(() => {
    const errors = {};
    for (const grade of GRADES) {
      const raw = rules[grade];
      if (raw === undefined || raw === null || String(raw).trim() === '') {
        errors[grade] = 'Enter a pass mark.';
        continue;
      }
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        errors[grade] = 'Use a value from 0 to 100.';
      } else if (!Number.isInteger(value)) {
        errors[grade] = 'Use a whole number.';
      }
    }
    return errors;
  }, [rules]);

  const rulesDirty = useMemo(() => !rulesEqual(rules, savedRules), [rules, savedRules]);
  const eesDirty = useMemo(() => !setEquals(ees, savedEes), [ees, savedEes]);
  const hasDirty = rulesDirty || eesDirty;

  const searchResults = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return [];
    return SEARCH_ENTRIES
      .filter((entry) => sections.some((section) => section.id === entry.section))
      .filter((entry) => {
        const haystack = `${entry.label} ${entry.description} ${entry.keywords}`.toLowerCase();
        return haystack.includes(needle);
      })
      .slice(0, 8);
  }, [search, sections]);

  useEffect(() => {
    loadSettings();
  }, []);

  useEffect(() => {
    if (!hasDirty) return undefined;
    const guard = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [hasDirty]);

  useEffect(() => {
    const onPointerDown = (event) => {
      if (searchRef.current && !searchRef.current.contains(event.target)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  useEffect(() => {
    if (highlightGrade === null) return undefined;
    const timer = setTimeout(() => setHighlightGrade(null), 2400);
    return () => clearTimeout(timer);
  }, [highlightGrade]);

  useEffect(() => {
    if (headerMessage?.type !== 'success') return undefined;
    const timer = setTimeout(() => setHeaderMessage(null), 4200);
    return () => clearTimeout(timer);
  }, [headerMessage]);

  async function loadSettings() {
    setLoading(true);
    setLoadError('');
    setSubjectsLoading(true);
    setSubjectsError('');
    const [overviewResult, subjectsResult] = await Promise.allSettled([
      api.get('/admin/settings/overview'),
      api.get('/admin/subjects')
    ]);

    if (overviewResult.status === 'fulfilled') {
      const data = overviewResult.value.data || {};
      const defaults = data.defaults;
      if (!defaults || typeof defaults !== 'object') {
        setLoadError('The school settings response was incomplete. Reload the page to try again.');
      } else {
        const configured = Array.isArray(data.rules) ? data.rules : [];
        const nextRules = {};
        for (const grade of GRADES) {
          const found = configured.find((rule) => Number(rule.grade) === grade);
          const value = found ? found.passMark : defaults[grade];
          nextRules[grade] = value === undefined || value === null ? '' : String(value);
        }
        setSchool(data.school || null);
        setStats(data.stats || {});
        setLastSaved(data.lastSaved || null);
        setRules(nextRules);
        setSavedRules({ ...nextRules });
      }
    } else {
      setLoadError(
        overviewResult.reason?.response?.data?.error
        || 'The school settings could not be loaded. Check your connection and try again.'
      );
    }

    if (subjectsResult.status === 'fulfilled') {
      const list = Array.isArray(subjectsResult.value.data?.subjects)
        ? subjectsResult.value.data.subjects
        : [];
      setSubjects(list);
      const selected = new Set(list.filter((subject) => subject.isEes).map((subject) => subject._id));
      setEes(selected);
      setSavedEes(new Set(selected));
    } else {
      setSubjectsError(
        subjectsResult.reason?.response?.data?.error
        || 'The subject catalogue could not be loaded.'
      );
    }

    setSubjectsLoading(false);
    setLoading(false);
  }

  async function reloadSubjects() {
    setSubjectsLoading(true);
    setSubjectsError('');
    try {
      const result = await api.get('/admin/subjects');
      const list = Array.isArray(result.data?.subjects) ? result.data.subjects : [];
      setSubjects(list);
      const selected = new Set(list.filter((subject) => subject.isEes).map((subject) => subject._id));
      setEes(selected);
      setSavedEes(new Set(selected));
    } catch (error) {
      setSubjectsError(error.response?.data?.error || 'The subject catalogue could not be loaded.');
    } finally {
      setSubjectsLoading(false);
    }
  }

  function markSaved(section, at) {
    const when = at || new Date().toISOString();
    setLastSaved((previous) => ({
      at: when,
      section: section || previous?.section || '',
      actorType: session?.role || previous?.actorType || ''
    }));
    setSchool((previous) => (previous ? { ...previous, settingsUpdatedAt: when } : previous));
  }

  function changeRule(grade, value) {
    setRules((previous) => ({ ...previous, [grade]: value }));
    setRuleMessage(null);
    setHeaderMessage(null);
  }

  function toggleEes(subjectId) {
    setEes((previous) => {
      const next = new Set(previous);
      if (next.has(subjectId)) next.delete(subjectId);
      else next.add(subjectId);
      return next;
    });
    setSubjectMessage(null);
    setHeaderMessage(null);
  }

  function bulkEes(subjectIds, included) {
    setEes((previous) => {
      const next = new Set(previous);
      for (const id of subjectIds) {
        if (included) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    setSubjectMessage(null);
    setHeaderMessage(null);
  }

  function resetRules() {
    setRules({ ...savedRules });
    setRuleMessage(null);
    setHeaderMessage(null);
  }

  function resetSubjects() {
    setEes(new Set(savedEes));
    setSubjectMessage(null);
    setHeaderMessage(null);
  }

  async function saveRules() {
    if (!canEditAcademic) return { ok: false };
    if (Object.keys(ruleErrors).length > 0) {
      setRuleMessage({ type: 'error', text: 'Fix the highlighted pass marks before saving.' });
      return { ok: false };
    }
    setSavingRules(true);
    setRuleMessage(null);
    try {
      const payload = GRADES.map((grade) => ({ grade, passMark: Number(rules[grade]) }));
      const result = await api.post('/admin/settings/pass-rules', { rules: payload });
      const nextRules = {};
      for (const grade of GRADES) {
        const found = (result.data.rules || []).find((rule) => Number(rule.grade) === grade);
        nextRules[grade] = String(found ? found.passMark : rules[grade]);
      }
      setRules(nextRules);
      setSavedRules({ ...nextRules });
      setRuleMessage({ type: 'success', text: 'Pass rules saved. Future calculations use these values.' });
      markSaved('Academic rules', result.data.savedAt);
      return { ok: true };
    } catch (error) {
      setRuleMessage({
        type: 'error',
        text: error.response?.data?.error || 'The pass rules could not be saved. Your edits are still here.'
      });
      return { ok: false };
    } finally {
      setSavingRules(false);
    }
  }

  async function saveSubjects() {
    if (!canEditAcademic) return { ok: false };
    setSavingSubjects(true);
    setSubjectMessage(null);
    try {
      const result = await api.put('/admin/settings/pass-fail-subjects', {
        selectedIds: [...ees]
      });
      const next = new Set(result.data.selectedIds || []);
      setEes(next);
      setSavedEes(new Set(next));
      setSubjectMessage({
        type: 'success',
        text: next.size === 0
          ? 'Saved. With no subjects selected, all subjects decide pass/fail.'
          : `Saved. ${next.size} subject${next.size === 1 ? '' : 's'} now decide pass/fail.`
      });
      markSaved('Academic rules', result.data.savedAt);
      return { ok: true };
    } catch (error) {
      setSubjectMessage({
        type: 'error',
        text: error.response?.data?.error || 'The subject policy could not be applied. Your selection is still here.'
      });
      return { ok: false };
    } finally {
      setSavingSubjects(false);
    }
  }

  async function performSaveAll() {
    if (!canEditAcademic || !hasDirty) return;
    const jobs = [];
    if (rulesDirty) jobs.push(saveRules());
    if (eesDirty) jobs.push(saveSubjects());
    if (!jobs.length) return;
    setSavingAll(true);
    setHeaderMessage(null);
    const results = await Promise.all(jobs);
    setSavingAll(false);
    const failed = results.filter((result) => !result.ok);
    setHeaderMessage(failed.length
      ? { type: 'error', text: 'Some changes could not be saved. Check the section messages.' }
      : { type: 'success', text: 'All academic settings saved.' });
  }

  function requestSaveAll() {
    if (!hasDirty) return;
    if (eesDirty && ees.size === 0 && savedEes.size > 0) {
      setConfirm({
        title: 'Apply the all-subjects rule?',
        tone: 'danger',
        confirmLabel: 'Apply all-subjects rule',
        message: (
          <p>
            Clearing every selected subject restores the existing fallback: <strong>all subjects</strong> are
            considered when deciding pass or fail. This is a school-wide rule, not just a display change.
          </p>
        ),
        onConfirm: () => {
          setConfirm(null);
          performSaveAll();
        }
      });
      return;
    }
    performSaveAll();
  }

  function requestSaveSubjects() {
    if (ees.size === 0 && savedEes.size > 0) {
      setConfirm({
        title: 'Apply the all-subjects rule?',
        tone: 'danger',
        confirmLabel: 'Apply all-subjects rule',
        message: (
          <p>
            You have cleared every subject. Saving now restores the fallback where <strong>all subjects</strong>
            decide pass or fail. Unselected subjects will no longer be excluded from that decision.
          </p>
        ),
        onConfirm: () => {
          setConfirm(null);
          saveSubjects();
        }
      });
      return;
    }
    saveSubjects();
  }

  function discardChanges() {
    resetRules();
    resetSubjects();
    setHeaderMessage({ type: 'success', text: 'Unsaved changes were discarded.' });
  }

  function pickSearchResult(entry) {
    setSearch('');
    setSearchOpen(false);
    setActiveSection(entry.section);
    if (entry.ratingsTab) {
      // A nonce makes repeat searches work even when the last search already
      // targeted this tab; RatingCriteria keys its tab sync on the object.
      setRatingTab(entry.ratingsTab);
      setRatingRequest({ tab: entry.ratingsTab, id: `${Date.now()}-${entry.id}` });
    }
    if (entry.grade) setHighlightGrade(entry.grade);
    window.setTimeout(() => {
      const target = entry.grade
        ? document.getElementById(`set-grade-${entry.grade}`)
        : entry.anchor
          ? document.getElementById(entry.anchor)
          : null;
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        if (typeof target.focus === 'function') target.focus({ preventScroll: true });
      }
    }, 140);
  }

  const logoSrc = session?.school_logo || school?.logo || '';

  return (
    <div className="set-page fade-in">
      <header className="set-hero">
        <div className="set-hero-glow" aria-hidden="true" />
        <div className="set-hero-main">
          <div className="set-hero-copy">
            <span className="set-eyebrow"><Icon name="settings" size={14} /> School configuration</span>
            <h1>School settings</h1>
            <p>
              One place for the identity, academic rules and feedback policy that shape every workspace
              in this school.
            </p>
          </div>

          <div className="set-hero-meta">
            <div className="set-school-chip">
              <span className="set-school-mark">
                {logoSrc ? <img src={assetUrl(logoSrc)} alt="" /> : <Icon name="building" size={18} />}
              </span>
              <span className="set-school-copy">
                <strong>{school?.name || session?.school_name || 'School workspace'}</strong>
                <small>
                  {school?.code ? `Code ${school.code}` : 'School workspace'} · {roleLabel(session?.role)}
                </small>
              </span>
            </div>
            <div className="set-saved-line">
              <span className={`set-saved-dot${hasDirty ? ' is-dirty' : ''}`} />
              <span>
                {hasDirty ? 'Unsaved changes' : 'All changes saved'}
                {!hasDirty && lastSaved?.at && (
                  <> · {formatLastSaved(lastSaved.at)}{lastSaved.section ? ` · ${lastSaved.section}` : ''}</>
                )}
              </span>
            </div>
          </div>
        </div>

        <div className="set-hero-actions">
          <div className="set-search" ref={searchRef}>
            <Icon name="search" size={16} />
            <input
              type="search"
              value={search}
              placeholder="Search settings — logo, pass mark, Grade 11, ratings…"
              aria-label="Search settings"
              aria-expanded={searchOpen && Boolean(search.trim())}
              aria-controls="set-search-results"
              onFocus={() => setSearchOpen(true)}
              onChange={(event) => {
                setSearch(event.target.value);
                setSearchOpen(true);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setSearchOpen(false);
                  event.currentTarget.blur();
                }
                if (event.key === 'Enter' && searchResults[0]) {
                  event.preventDefault();
                  pickSearchResult(searchResults[0]);
                }
              }}
            />
            {search && (
              <button
                type="button"
                className="set-search-clear"
                aria-label="Clear search"
                onClick={() => { setSearch(''); setSearchOpen(false); }}
              >
                <Icon name="x" size={14} />
              </button>
            )}
            {searchOpen && search.trim() && (
              <div className="set-search-results" id="set-search-results" role="listbox" aria-label="Settings search results">
                {searchResults.length === 0 ? (
                  <div className="set-search-empty">No settings match “{search.trim()}”.</div>
                ) : searchResults.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    role="option"
                    aria-selected="false"
                    className="set-search-result"
                    onClick={() => pickSearchResult(entry)}
                  >
                    <span className="set-search-result-icon">
                      <Icon name={SECTION_META[entry.section]?.icon || 'settings'} size={15} />
                    </span>
                    <span>
                      <strong>{entry.label}</strong>
                      <small>{sectionLabel(entry.section)} · {entry.description}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="set-hero-buttons">
            {canEditAcademic ? (
              <>
                {hasDirty && (
                  <button type="button" className="btn btn-ghost btn-sm" disabled={savingAll || savingRules || savingSubjects} onClick={discardChanges}>
                    Discard
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-sm set-save-button"
                  disabled={!hasDirty || savingAll || savingRules || savingSubjects}
                  onClick={requestSaveAll}
                >
                  {savingAll ? 'Saving…' : 'Save changes'}
                </button>
              </>
            ) : (
              <span className="set-pill set-pill-lock"><Icon name="eye" size={13} /> Read-only view</span>
            )}
          </div>
        </div>

        {headerMessage && (
          <div className={`set-hero-message ${headerMessage.type}`} role="status">
            <Icon name={headerMessage.type === 'error' ? 'alert' : 'checkCircle'} size={15} />
            <span>{headerMessage.text}</span>
            <button type="button" className="set-hero-message-close" aria-label="Dismiss message" onClick={() => setHeaderMessage(null)}>
              <Icon name="x" size={13} />
            </button>
          </div>
        )}
      </header>

      {loading ? (
        <div className="set-loading glass">
          <span className="spinner" />
          <p>Loading school settings…</p>
        </div>
      ) : loadError ? (
        <div className="set-load-error glass" role="alert">
          <Icon name="alert" size={22} />
          <div>
            <h2>Settings are unavailable</h2>
            <p>{loadError}</p>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={loadSettings}>Retry</button>
        </div>
      ) : (
        <div className="set-shell">
          <aside className="set-nav glass" aria-label="Settings sections">
            <div className="set-nav-head">
              <span>Configuration</span>
              <small>{sections.length} sections</small>
            </div>
            {sections.map((section) => {
              const meta = SECTION_META[section.id];
              const active = effectiveSection === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  className={`set-nav-item${active ? ' is-active' : ''}`}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setActiveSection(section.id)}
                >
                  <span className="set-nav-icon"><Icon name={meta.icon} size={16} /></span>
                  <span className="set-nav-copy">
                    <strong>{meta.label}</strong>
                    <small>{meta.description}</small>
                  </span>
                  <Icon name="chevronRight" size={14} className="set-nav-chevron" />
                </button>
              );
            })}
            <div className="set-nav-foot">
              <Icon name="shield" size={14} />
              <span>Every save is checked on the server and recorded in the activity log.</span>
            </div>
          </aside>

          <main className="set-content">
            {effectiveSection === 'identity' && showIdentity && (
              <IdentityPanel
                school={school}
                schoolLogo={logoSrc}
                setSession={setSession}
                onSaved={markSaved}
              />
            )}

            {effectiveSection === 'academic' && (
              <AcademicRulesPanel
                canEdit={canEditAcademic}
                subjects={subjects}
                subjectsLoading={subjectsLoading}
                subjectsError={subjectsError}
                onReloadSubjects={reloadSubjects}
                rules={rules}
                savedRules={savedRules}
                ruleErrors={ruleErrors}
                rulesDirty={rulesDirty}
                onRuleChange={changeRule}
                onResetRules={resetRules}
                onSaveRules={saveRules}
                savingRules={savingRules}
                ruleMessage={ruleMessage}
                ees={ees}
                eesDirty={eesDirty}
                onToggleEes={toggleEes}
                onBulkEes={bulkEes}
                onResetSubjects={resetSubjects}
                onSaveSubjects={requestSaveSubjects}
                savingSubjects={savingSubjects}
                subjectMessage={subjectMessage}
                highlightGrade={highlightGrade}
              />
            )}

            {effectiveSection === 'ratings' && showRatings && (
              <section className="set-section" aria-labelledby="set-ratings-title">
                <header className="set-section-head">
                  <div>
                    <span className="set-eyebrow">Feedback policy</span>
                    <h2 id="set-ratings-title">Ratings &amp; feedback</h2>
                    <p>
                      Manage the criteria students see, which classes may rate, and the anonymous results
                      school-wide.
                    </p>
                  </div>
                  <span className="set-pill set-pill-lock"><Icon name="lock" size={13} /> Director only</span>
                </header>
                <RatingCriteria
                  embedded
                  initialTab={ratingTab}
                  tabRequest={ratingRequest}
                  onChanged={() => markSaved('Ratings & feedback')}
                />
              </section>
            )}

            {effectiveSection === 'advanced' && (
              <AdvancedPanel
                school={school}
                session={session}
                stats={stats}
                subjects={subjects}
                lastSaved={lastSaved}
                isDirector={isDirector}
                base={base}
                onSaved={markSaved}
              />
            )}
          </main>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirm)}
        title={confirm?.title || 'Confirm change'}
        confirmLabel={confirm?.confirmLabel || 'Confirm'}
        tone={confirm?.tone || 'primary'}
        onCancel={() => setConfirm(null)}
        onConfirm={() => confirm?.onConfirm?.()}
      >
        {confirm?.message}
      </ConfirmDialog>
    </div>
  );
}
