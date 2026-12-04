import { useId, type KeyboardEvent, type ReactNode } from 'react';
import { SCHOOL_PROGRAM_LABELS, type SchoolProgramTab } from './programReviewData';

const programTabs: SchoolProgramTab[] = ['INDIVIDUAL', 'COLLECTIVE', 'WHITE_BIRD'];

interface ProgramWorkflowTabsProps {
  value: SchoolProgramTab;
  onChange: (value: SchoolProgramTab) => void;
  children: ReactNode;
}

export function ProgramWorkflowTabs({ value, onChange, children }: ProgramWorkflowTabsProps) {
  const groupId = useId();
  const tabId = (track: SchoolProgramTab) => `${groupId}-${track}`;
  const panelId = `${groupId}-panel`;

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = programTabs.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
      case 'ArrowRight': next = index === last ? 0 : index + 1; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    const track = programTabs[next];
    onChange(track);
    document.getElementById(tabId(track))?.focus();
  }

  return (
    <>
      <div className="mx-auto w-full max-w-[1280px] px-6 pt-4">
        <div role="tablist" aria-label="Loại hồ sơ" className="inline-flex max-w-full flex-wrap gap-1 rounded-[9px] border border-[#DCE7EE] bg-[#F8FBFD] p-1">
          {programTabs.map((track, index) => (
            <button
              key={track}
              type="button"
              id={tabId(track)}
              role="tab"
              tabIndex={value === track ? 0 : -1}
              aria-controls={panelId}
              aria-selected={value === track}
              onClick={() => onChange(track)}
              onKeyDown={(event) => moveTab(event, index)}
              className={`min-h-9 rounded-[6px] px-3 text-[13px] font-semibold focus-visible:outline-2 focus-visible:outline-[#0D78AE] ${value === track ? 'bg-[#EAF6FC] text-[#096892]' : 'text-[#526B7C] hover:bg-white hover:text-[#172A3A]'}`}
            >
              {SCHOOL_PROGRAM_LABELS[track]}
            </button>
          ))}
        </div>
      </div>
      <div id={panelId} role="tabpanel" aria-labelledby={tabId(value)}>{children}</div>
    </>
  );
}
