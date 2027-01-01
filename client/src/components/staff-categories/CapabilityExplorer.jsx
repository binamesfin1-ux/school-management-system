import { useEffect, useId, useMemo, useRef, useState } from 'react';
import Icon from '../Icon';
import { selectedCapabilities } from '../../utils/staffCategories';

function TriCheckbox({ checked, indeterminate = false, onChange, label, disabled = false, title }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="sc-check"
      checked={Boolean(checked)}
      onChange={onChange}
      aria-label={label}
      disabled={disabled}
      title={title}
    />
  );
}

function matchesSearch(capability, query) {
  if (!query) return true;
  const haystack = [
    capability.label,
    capability.description,
    capability.key,
    capability.groupLabel
  ].join(' ').toLowerCase();
  return haystack.includes(query);
}

export default function CapabilityExplorer({
  catalog,
  selected = [],
  onChange,
  readOnly = false,
  guide = false
}) {
  const groups = useMemo(() => catalog?.groups || [], [catalog]);
  const [search, setSearch] = useState('');
  const [openGroups, setOpenGroups] = useState({});
  const [searchClosed, setSearchClosed] = useState({});
  const searchId = useId();
  const selectedSet = useMemo(() => new Set(selected || []), [selected]);
  const selectedMeta = useMemo(() => selectedCapabilities(catalog, selected), [catalog, selected]);
  const query = search.trim().toLowerCase();

  // Open state is derived, not copied into state by an effect. A group the
  // person has explicitly toggled keeps that choice; an untouched module opens
  // when it holds a selection, or by default in the editor/guide.
  const isGroupOpen = (group) => {
    if (query) return !searchClosed[group.key];
    if (Object.prototype.hasOwnProperty.call(openGroups, group.key)) return openGroups[group.key];
    return guide || group === groups[0]
      || (group.capabilities || []).some((capability) => selectedSet.has(capability.key));
  };

  const updateSearch = (value) => {
    setSearch(value);
    setSearchClosed({});
  };

  const toggleGroupOpen = (group) => {
    const currentlyOpen = isGroupOpen(group);
    if (query) {
      setSearchClosed((current) => ({ ...current, [group.key]: currentlyOpen }));
      return;
    }
    setOpenGroups((current) => ({ ...current, [group.key]: !currentlyOpen }));
  };

  const filteredGroups = useMemo(() => groups.map((group) => ({
    ...group,
    capabilities: (group.capabilities || []).filter((capability) => matchesSearch(capability, query))
  })).filter((group) => group.capabilities.length > 0), [groups, query]);

  const toggleCapability = (capability) => {
    if (readOnly) return;
    if (capability.restricted && !selectedSet.has(capability.key)) return;
    const next = selectedSet.has(capability.key)
      ? selected.filter((key) => key !== capability.key)
      : [...selected, capability.key];
    onChange?.(next);
  };

  const toggleGroup = (group, nextChecked) => {
    if (readOnly) return;
    const eligible = (group.capabilities || []).filter((capability) => !capability.restricted);
    const keys = new Set(eligible.map((capability) => capability.key));
    const selectedInGroup = eligible.filter((capability) => selectedSet.has(capability.key));
    let next;
    if (nextChecked || selectedInGroup.length !== eligible.length) {
      next = [...selected];
      for (const key of keys) if (!next.includes(key)) next.push(key);
    } else {
      next = selected.filter((key) => !keys.has(key));
    }
    onChange?.(next);
  };

  const removeSelected = (key) => {
    if (readOnly) return;
    onChange?.(selected.filter((item) => item !== key));
  };

  const clearAll = () => {
    if (readOnly) return;
    onChange?.([]);
  };

  return (
    <div className={`sc-explorer${guide ? ' sc-explorer-guide' : ''}`}>
      <div className="sc-explorer-top">
        <div className="sc-search sc-search-inline">
          <Icon name="search" size={16} />
          <input
            id={searchId}
            value={search}
            onChange={(event) => updateSearch(event.target.value)}
            placeholder="Search capabilities..."
            aria-label="Search capabilities"
            autoComplete="off"
          />
          {search && (
            <button type="button" className="sc-search-clear" onClick={() => updateSearch('')} aria-label="Clear capability search">
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
        <span className="sc-explorer-count">
          {filteredGroups.reduce((count, group) => count + group.capabilities.length, 0)} capabilities
        </span>
      </div>

      {!readOnly && (
        <div className="sc-access-summary" aria-live="polite">
          <div className="sc-access-summary-head">
            <div>
              <div className="sc-access-summary-title">
                {selected.length ? `${selected.length} additional capabilit${selected.length === 1 ? 'y' : 'ies'} selected` : 'No additional access selected'}
              </div>
              <div className="sc-access-summary-sub">
                {selected.length
                  ? `${new Set(selectedMeta.map((capability) => capability.groupKey)).size} module${new Set(selectedMeta.map((capability) => capability.groupKey)).size === 1 ? '' : 's'} affected · added on top of each member’s role`
                  : 'Members keep only the access their existing role provides.'}
              </div>
            </div>
            {selected.length > 0 && (
              <button type="button" className="sc-link-btn" onClick={clearAll}>Clear all</button>
            )}
          </div>
          {selected.length > 0 && (
            <div className="sc-selected-chips">
              {selectedMeta.map((capability) => (
                <span className={`sc-selected-chip${capability.restricted ? ' is-restricted' : ''}`} key={capability.key}>
                  {capability.restricted && <Icon name="lock" size={12} />}
                  {capability.label}
                  <button
                    type="button"
                    onClick={() => removeSelected(capability.key)}
                    aria-label={`Remove ${capability.label}`}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="sc-groups">
        {!catalog && (
          <div className="sc-explorer-empty">
            <Icon name="alertCircle" size={20} />
            <span>Capability details could not be loaded. Reload the page before changing additional access.</span>
          </div>
        )}
        {catalog && filteredGroups.length === 0 && (
          <div className="sc-explorer-empty">
            <Icon name="search" size={20} />
            <span>No capabilities match “{search}”.</span>
          </div>
        )}
        {catalog && filteredGroups.map((group) => {
          const eligible = group.capabilities.filter((capability) => !capability.restricted);
          const selectedEligible = eligible.filter((capability) => selectedSet.has(capability.key));
          const restrictedCount = group.capabilities.length - eligible.length;
          const allSelected = eligible.length > 0 && selectedEligible.length === eligible.length;
          const someSelected = selectedEligible.length > 0 && !allSelected;
          const isOpen = isGroupOpen(group);
          return (
            <section className={`sc-group${isOpen ? ' is-open' : ''}`} key={group.key}>
              <div className="sc-group-head">
                {!readOnly && (
                  <TriCheckbox
                    checked={allSelected}
                    indeterminate={someSelected}
                    onChange={() => toggleGroup(group, !allSelected)}
                    label={`Select all eligible capabilities in ${group.label}`}
                    disabled={!eligible.length}
                    title={!eligible.length ? 'Every capability in this module is restricted.' : undefined}
                  />
                )}
                <button
                  type="button"
                  className="sc-group-toggle"
                  onClick={() => toggleGroupOpen(group)}
                  aria-expanded={isOpen}
                >
                  <span className="sc-group-icon"><Icon name={group.icon || 'layers'} size={16} /></span>
                  <span className="sc-group-title-wrap">
                    <span className="sc-group-title">{group.label}</span>
                    <span className="sc-group-sub">
                      {eligible.length
                        ? (readOnly
                          ? `${eligible.length} grantable capabilit${eligible.length === 1 ? 'y' : 'ies'}`
                          : `${selectedEligible.length} of ${eligible.length} eligible selected`)
                        : 'No category-grantable capabilities'}
                      {restrictedCount > 0 ? ` · ${restrictedCount} restricted` : ''}
                    </span>
                  </span>
                  <Icon name="chevronDown" size={15} className="sc-group-chevron" />
                </button>
              </div>

              {isOpen && (
                <div className="sc-cap-list">
                  {group.capabilities.map((capability) => {
                    const checked = selectedSet.has(capability.key);
                    const locked = capability.restricted;
                    return (
                      <label
                        className={`sc-cap${locked ? ' is-restricted' : ''}${checked ? ' is-selected' : ''}`}
                        key={capability.key}
                        title={locked ? capability.restrictedReason : capability.key}
                      >
                        <TriCheckbox
                          checked={checked}
                          onChange={() => toggleCapability(capability)}
                          label={capability.label}
                          disabled={readOnly || (locked && !checked)}
                          title={locked
                            ? (checked ? 'Remove this restricted legacy grant' : capability.restrictedReason)
                            : capability.description}
                        />
                        <span className="sc-cap-main">
                          <span className="sc-cap-title-row">
                            <span className="sc-cap-label">{capability.label}</span>
                            {locked && <span className="sc-cap-lock"><Icon name="lock" size={11} /> Restricted</span>}
                            <code className="sc-cap-key" title="Permission identifier">{capability.key}</code>
                          </span>
                          <span className="sc-cap-description">{capability.description}</span>
                          {locked && <span className="sc-cap-reason">{capability.restrictedReason}</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>

      {!readOnly && (
        <p className="sc-explorer-note">
          <Icon name="info" size={14} />
          These capabilities are added to each member’s existing role. The role itself, its own access and existing security restrictions are unchanged.
        </p>
      )}
    </div>
  );
}
