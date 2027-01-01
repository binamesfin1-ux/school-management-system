import { useEffect, useId, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import CapabilityExplorer from './CapabilityExplorer';
import {
  BLANK_CATEGORY,
  categoryAccent,
  categoryIcon,
  permissionLabel,
  restrictedSelected,
  selectedCapabilities,
  selectedGroups
} from '../../utils/staffCategories';

function formSignature(form) {
  return JSON.stringify({
    name: form.name || '',
    description: form.description || '',
    icon: form.icon || '',
    color: form.color || '',
    permissions: [...(form.permissions || [])].sort()
  });
}

function arraysEqual(left, right) {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}

function fromCategory(category) {
  if (!category) return { ...BLANK_CATEGORY, permissions: [] };
  return {
    _id: category._id || null,
    name: category.name || '',
    description: category.description || '',
    icon: category.icon || '',
    color: category.color || '',
    permissions: [...(category.permissions || [])]
  };
}

export default function CategoryFormDrawer({
  open,
  category,
  catalog,
  mode = 'create',
  initialSection = 'details',
  onClose,
  onSaved
}) {
  const isEdit = Boolean(category?._id);
  const [form, setForm] = useState(() => fromCategory(category));
  const [snapshot, setSnapshot] = useState(() => formSignature(fromCategory(category)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [discardOpen, setDiscardOpen] = useState(false);
  const [presetNotice, setPresetNotice] = useState('');
  const accessRef = useRef(null);
  const categoryRef = useRef(category);
  const nameId = useId();
  const descriptionId = useId();
  const icons = catalog?.icons || [];
  const colors = catalog?.colors || [];
  const presets = catalog?.presets || [];
  const dirty = formSignature(form) !== snapshot;
  const selected = form.permissions;
  const selectedMeta = useMemo(() => selectedCapabilities(catalog, selected), [catalog, selected]);
  const selectedByGroup = useMemo(() => selectedGroups(catalog, selected), [catalog, selected]);
  const restricted = useMemo(() => restrictedSelected(catalog, selected), [catalog, selected]);
  const nameInvalid = form.name.trim().length < 2 || form.name.trim().length > 60;
  const descriptionTooLong = form.description.length > 300;

  useEffect(() => {
    categoryRef.current = category;
  }, [category]);

  useEffect(() => {
    if (!open) return;
    const next = fromCategory(categoryRef.current);
    setForm(next);
    setSnapshot(formSignature(next));
    setSaving(false);
    setError('');
    setDiscardOpen(false);
    setPresetNotice('');
    if (initialSection === 'access') {
      const timer = window.setTimeout(() => {
        const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        accessRef.current?.scrollIntoView?.({ block: 'start', behavior: reduceMotion ? 'auto' : 'smooth' });
      }, 120);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [open, category?._id, initialSection]);

  const update = (patch) => {
    setForm((current) => ({ ...current, ...patch }));
    if (Object.prototype.hasOwnProperty.call(patch, 'permissions')) setPresetNotice('');
    setError('');
  };

  const applyPreset = (preset) => {
    setForm((current) => ({ ...current, permissions: [...(preset.permissions || [])] }));
    setPresetNotice(`${preset.name} selected. Review the capabilities below before saving.`);
  };

  const requestClose = () => {
    if (saving) return;
    if (discardOpen) {
      setDiscardOpen(false);
      return;
    }
    if (dirty) {
      setDiscardOpen(true);
      return;
    }
    onClose?.();
  };

  const save = async (event) => {
    event.preventDefault();
    if (nameInvalid || descriptionTooLong) return;
    setSaving(true);
    setError('');
    try {
      const payload = {
        name: form.name.trim(),
        description: form.description.trim(),
        icon: form.icon,
        color: form.color,
        permissions: form.permissions
      };
      const response = isEdit
        ? await api.put(`/admin/staff-categories/${form._id}`, payload)
        : await api.post('/admin/staff-categories', payload);
      onSaved?.(response.data.category, isEdit ? 'updated' : 'created');
    } catch (err) {
      setError(err.response?.data?.error || 'The category could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const title = isEdit
    ? (mode === 'access' ? 'Manage additional access' : 'Edit staff category')
    : 'New staff category';

  return (
    <>
      <Modal
        open={open}
        onClose={requestClose}
        closeOnEsc={!saving}
        title={title}
        maxWidth={mode === 'access' ? 880 : 780}
        placement="right"
        label={title}
        footer={(
          <>
            <span className="sc-form-footer-note">
              {selected.length
                ? `${selected.length} additional capabilit${selected.length === 1 ? 'y' : 'ies'} · role unchanged`
                : 'Role access only'}
            </span>
            <button type="button" className="btn btn-ghost" onClick={requestClose} disabled={saving}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={save}
              disabled={saving || nameInvalid || descriptionTooLong}
            >
              {saving ? 'Saving…' : isEdit ? 'Save changes' : 'Create category'}
            </button>
          </>
        )}
      >
        <form className="sc-form" onSubmit={save}>
          <div className="sc-form-intro">
            <span className="sc-form-intro-icon"><Icon name="shield" size={18} /></span>
            <div>
              <strong>This category adds access. It never replaces a role.</strong>
              <p>Every member keeps their existing role, role permissions and all mandatory security restrictions.</p>
            </div>
          </div>

          <section className="sc-form-section" aria-labelledby={`${nameId}-heading`}>
            <div className="sc-section-head">
              <span className="sc-section-number">1</span>
              <div>
                <h3 id={`${nameId}-heading`}>Category details</h3>
                <p>Give the group a clear identity so administrators know who belongs here and why.</p>
              </div>
            </div>

            <div className="sc-form-grid">
              <div className="sc-field full">
                <label htmlFor={nameId}>Category name</label>
                <input
                  id={nameId}
                  value={form.name}
                  onChange={(event) => update({ name: event.target.value })}
                  maxLength={60}
                  placeholder="e.g. Mathematics Department"
                  autoComplete="off"
                  aria-invalid={form.name.length > 0 && nameInvalid}
                />
                <small>2–60 characters. Choose a name that reflects the group’s responsibilities.</small>
                {form.name.length > 0 && nameInvalid && (
                  <span className="sc-field-error">Category name must be 2–60 characters.</span>
                )}
              </div>

              <div className="sc-field full">
                <label htmlFor={descriptionId}>What is this category for?</label>
                <textarea
                  id={descriptionId}
                  rows={3}
                  value={form.description}
                  onChange={(event) => update({ description: event.target.value })}
                  maxLength={300}
                  placeholder="Describe the responsibilities of staff in this group..."
                  aria-invalid={descriptionTooLong}
                />
                <div className="sc-field-foot">
                  <small>A short explanation helps administrators understand who belongs in this category.</small>
                  <span className={descriptionTooLong ? 'is-over' : ''}>{form.description.length}/300</span>
                </div>
              </div>

              <div className="sc-field full">
                <span className="sc-field-label">Visual identity <em>Optional</em></span>
                <div className="sc-identity-picker">
                  <div className="sc-picker-block">
                    <span className="sc-picker-label">Icon</span>
                    <div className="sc-icon-options" role="group" aria-label="Category icon">
                      <button
                        type="button"
                        className={`sc-icon-option${!form.icon ? ' is-active' : ''}`}
                        onClick={() => update({ icon: '' })}
                        aria-pressed={!form.icon}
                        title="No icon"
                      >
                        <Icon name="layers" size={16} />
                      </button>
                      {icons.map((icon) => (
                        <button
                          type="button"
                          key={icon.key}
                          className={`sc-icon-option${form.icon === icon.key ? ' is-active' : ''}`}
                          onClick={() => update({ icon: icon.key })}
                          aria-pressed={form.icon === icon.key}
                          title={icon.label}
                          aria-label={icon.label}
                        >
                          <Icon name={icon.key} size={16} />
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="sc-picker-block">
                    <span className="sc-picker-label">Colour</span>
                    <div className="sc-color-options" role="group" aria-label="Category colour">
                      <button
                        type="button"
                        className={`sc-color-option is-default${!form.color ? ' is-active' : ''}`}
                        onClick={() => update({ color: '' })}
                        aria-pressed={!form.color}
                        title="Default colour"
                      >
                        <span className="sc-color-dot" />
                        Default
                      </button>
                      {colors.map((color) => (
                        <button
                          type="button"
                          key={color.key}
                          className={`sc-color-option sc-color-${color.key}${form.color === color.key ? ' is-active' : ''}`}
                          onClick={() => update({ color: color.key })}
                          aria-pressed={form.color === color.key}
                          title={color.label}
                        >
                          <span className="sc-color-dot" />
                          {color.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <small>Colour and icon are visual labels only. They never change access.</small>
              </div>
            </div>

            <div className={`sc-preview-identity sc-color-${categoryAccent(form.color)}`}>
              <span className={`sc-category-icon sc-category-icon-lg sc-color-${categoryAccent(form.color)}`}>
                <Icon name={categoryIcon(form.icon)} size={20} />
              </span>
              <div>
                <strong>{form.name.trim() || 'Untitled category'}</strong>
                <span>{form.description.trim() || 'Add a short description to explain who belongs here.'}</span>
              </div>
            </div>
          </section>

          <section className="sc-form-section" ref={accessRef} aria-labelledby={`${nameId}-access-heading`}>
            <div className="sc-section-head">
              <span className="sc-section-number">2</span>
              <div>
                <h3 id={`${nameId}-access-heading`}>Additional access</h3>
                <p>Choose capabilities that are added on top of each member’s existing role. Nothing here narrows or replaces a role.</p>
              </div>
            </div>

            {presets.length > 0 && (
              <div className="sc-presets">
                <div className="sc-presets-head">
                  <strong>Start from a safe preset</strong>
                  <span>Optional · review every capability before saving</span>
                </div>
                <div className="sc-preset-grid">
                  {presets.map((preset) => {
                    const active = arraysEqual(preset.permissions || [], selected);
                    return (
                      <button
                        type="button"
                        key={preset.key}
                        className={`sc-preset${active ? ' is-active' : ''}`}
                        onClick={() => applyPreset(preset)}
                        aria-pressed={active}
                      >
                        <span className="sc-preset-check"><Icon name={active ? 'check' : 'sparkles'} size={13} /></span>
                        <span>
                          <strong>{preset.name}</strong>
                          <small>{preset.description}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
                {presetNotice && <div className="sc-inline-note" role="status">{presetNotice}</div>}
              </div>
            )}

            {restricted.length > 0 && (
              <div className="sc-callout sc-callout-warn" role="alert">
                <Icon name="alertTriangle" size={16} />
                <div>
                  <strong>{restricted.length} restricted legacy grant{restricted.length === 1 ? '' : 's'} in this category.</strong>
                  <p>These capabilities should no longer be delegated through a category. Members keep them until you remove them; you cannot add them back.</p>
                </div>
              </div>
            )}

            <CapabilityExplorer
              catalog={catalog}
              selected={selected}
              onChange={(permissions) => update({ permissions })}
            />
          </section>

          <section className="sc-form-section" aria-labelledby={`${nameId}-review-heading`}>
            <div className="sc-section-head">
              <span className="sc-section-number">3</span>
              <div>
                <h3 id={`${nameId}-review-heading`}>Review</h3>
                <p>Confirm what members will receive through this category before saving.</p>
              </div>
            </div>

            <div className={`sc-review-card sc-color-${categoryAccent(form.color)}`}>
              <div className="sc-review-head">
                <span className={`sc-category-icon sc-color-${categoryAccent(form.color)}`}>
                  <Icon name={categoryIcon(form.icon)} size={18} />
                </span>
                <div>
                  <div className="sc-review-kicker">Category access preview</div>
                  <strong>{form.name.trim() || 'Untitled category'}</strong>
                </div>
                <span className="sc-review-count">
                  {selected.length} additional capabilit{selected.length === 1 ? 'y' : 'ies'}
                </span>
              </div>

              {selected.length === 0 ? (
                <div className="sc-review-empty">
                  <Icon name="lock" size={16} />
                  <span>No additional access. Members will keep only the access their staff role already provides.</span>
                </div>
              ) : (
                <div className="sc-review-groups">
                  {selectedByGroup.map((group) => (
                    <div className="sc-review-group" key={group.key}>
                      <span className="sc-review-group-label">{group.label}</span>
                      <ul>
                        {group.capabilities.map((capability) => (
                          <li key={capability.key} className={capability.restricted ? 'is-restricted' : ''}>
                            <Icon name={capability.restricted ? 'lock' : 'check'} size={12} />
                            {capability.label || permissionLabel(catalog, capability.key)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}

              <div className="sc-review-note">
                <Icon name="shield" size={15} />
                <p>
                  These capabilities are added to each member’s existing role permissions. The member’s role is not changed.
                  Existing security restrictions remain in force, and the backend remains the final authority on every request.
                </p>
              </div>

              {restricted.length > 0 && (
                <div className="sc-review-warning">
                  <strong>Restricted grants still selected</strong>
                  <p>Remove them if they are no longer required. They cannot be added again once removed.</p>
                </div>
              )}
            </div>

            {selectedMeta.length > 0 && (
              <div className="sc-callout sc-callout-info">
                <Icon name="info" size={16} />
                <div>
                  <strong>Selected capabilities</strong>
                  <p>{selectedMeta.map((capability) => capability.label).join(' · ')}</p>
                </div>
              </div>
            )}
          </section>

          {error && <div className="error-text sc-form-error" role="alert">{error}</div>}
        </form>
      </Modal>

      <Modal
        open={discardOpen}
        onClose={() => setDiscardOpen(false)}
        title="Discard unsaved changes?"
        maxWidth={440}
        zIndex={1200}
        label="Discard unsaved category changes"
      >
        <p className="sc-dialog-copy">
          You have unsaved changes to <strong>{form.name.trim() || 'this category'}</strong>. Closing now
          discards them. No category or access will be changed.
        </p>
        <div className="sc-dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={() => setDiscardOpen(false)}>Keep editing</button>
          <button type="button" className="btn btn-danger" onClick={() => { setDiscardOpen(false); onClose?.(); }}>
            Discard changes
          </button>
        </div>
      </Modal>
    </>
  );
}
