import { useMemo, useState } from 'react';

export default function TeacherPicker({
  teachers = [],
  assigned = [],
  value = '',
  onSelect,
  placeholder = 'Search teachers by name…'
}) {
  const [search, setSearch] = useState('');
  const assignedIds = useMemo(() => new Set(assigned.map((teacher) => String(teacher._id))), [assigned]);
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return teachers;
    return teachers.filter((teacher) => String(teacher.name || '').toLowerCase().includes(query));
  }, [teachers, search]);

  return (
    <div className="tt-teacher-picker">
      <input
        aria-label="Search teachers"
        value={search}
        placeholder={placeholder}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="tt-teacher-list" role="listbox" aria-label="Teachers">
        <button
          type="button"
          role="option"
          aria-selected={!value}
          className={`tt-teacher-option${!value ? ' is-selected' : ''}`}
          onClick={() => onSelect(null)}
        >
          <span>Unassigned / cover</span>
        </button>
        {filtered.map((teacher) => {
          const selected = String(teacher._id) === String(value);
          return (
            <button
              type="button"
              role="option"
              key={teacher._id}
              aria-selected={selected}
              className={`tt-teacher-option${selected ? ' is-selected' : ''}`}
              onClick={() => onSelect(teacher)}
            >
              <span>{teacher.name}</span>
              {assignedIds.has(String(teacher._id)) && <small>Assigned</small>}
            </button>
          );
        })}
        {!filtered.length && <small className="tt-field-hint">No teachers match “{search}”.</small>}
      </div>
    </div>
  );
}
