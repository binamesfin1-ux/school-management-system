// @vitest-environment jsdom
import { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import Plans from './Plans';

vi.mock('../../../components/ModelSelector', () => ({
  default: ({ onChange }) => (
    <button type="button" onClick={() => onChange('chosen-model:latest')}>Choose test model</button>
  )
}));

const baseProps = {
  plans: [],
  loading: false,
  activeId: null,
  active: null,
  onSelect: vi.fn(),
  subjects: [{ _id: 's1', name: 'Mathematics' }, { _id: 's2', name: 'Biology' }],
  onNew: vi.fn(),
  onEdit: vi.fn(),
  onDuplicate: vi.fn(),
  onArchive: vi.fn(),
  onDelete: vi.fn(),
  onToggleSession: vi.fn(),
  onAddSession: vi.fn(),
  onGenerate: vi.fn(),
  generating: false,
  genError: '',
  model: '',
  onModelChange: vi.fn()
};

function Harness({ onGenerate }) {
  const [model, setModel] = useState('');
  return <Plans {...baseProps} model={model} onModelChange={setModel} onGenerate={onGenerate} />;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AI study plan form', () => {
  it('asks for goal and study details and sends them with the chosen model', () => {
    const onGenerate = vi.fn();
    render(<Harness onGenerate={onGenerate} />);

    fireEvent.click(screen.getByRole('button', { name: /generate with ai/i }));

    const subjectInput = screen.getByLabelText('Subject 1');
    expect(subjectInput.value).toBe('Mathematics');

    fireEvent.change(screen.getByLabelText(/what do you want to achieve/i), {
      target: { value: 'Raise my maths mark' }
    });
    fireEvent.change(screen.getByLabelText(/weak topics or focus areas/i), {
      target: { value: 'Fractions and algebra' }
    });
    fireEvent.change(screen.getByLabelText(/exam or deadline date/i), {
      target: { value: '2027-01-10' }
    });
    fireEvent.change(screen.getByLabelText(/minutes per study day/i), {
      target: { value: '90' }
    });
    fireEvent.change(screen.getByLabelText(/session length/i), {
      target: { value: '45' }
    });
    fireEvent.change(screen.getByLabelText(/anything else/i), {
      target: { value: 'Football on Wednesdays' }
    });
    fireEvent.click(screen.getByRole('button', { name: /choose test model/i }));
    fireEvent.click(screen.getByRole('button', { name: /generate plan/i }));

    expect(onGenerate).toHaveBeenCalledTimes(1);
    const payload = onGenerate.mock.calls[0][0];
    expect(payload.model).toBe('chosen-model:latest');
    expect(payload.goal).toBe('Raise my maths mark');
    expect(payload.focusAreas).toBe('Fractions and algebra');
    expect(payload.examDate).toBe('2027-01-10');
    expect(payload.dailyMinutes).toBe(90);
    expect(payload.sessionLength).toBe(45);
    expect(payload.notes).toBe('Football on Wednesdays');
    expect(payload.subjects).toEqual([
      { name: 'Mathematics', isEes: false },
      { name: 'Biology', isEes: false }
    ]);
    expect(payload.studyDays).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('refuses to generate without a goal and explains why', () => {
    const onGenerate = vi.fn();
    render(<Harness onGenerate={onGenerate} />);

    fireEvent.click(screen.getByRole('button', { name: /generate with ai/i }));
    fireEvent.click(screen.getByRole('button', { name: /generate plan/i }));

    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByText(/tell BnexusAI your goal/i)).toBeTruthy();
  });
});
