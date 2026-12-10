import type { ApplicationDeclaration, ApplicationEvidence } from '../../../entities/application/studentApplicationTypes';
import { WHITE_BIRD_TRUYEN_LUA_CATEGORY_LABELS } from '../../../components/white-bird/whiteBirdTypes';
import { Button } from '../../../components/buttons/Button';
import { openProgramDocument, resolveProgramEvidence } from './programReviewApi';
import {
  asUnitRecord, getProgramSection, updateProgramSection,
  type UnitAmendmentTrack, type UnitApplication,
} from './unitAmendmentEditorModel';
import {
  applyProgramAmendmentField, programAmendmentFields, programAmendmentLists, whiteBirdPriorityFields,
  type ProgramAmendmentField, type ProgramAmendmentList,
} from './unitAmendmentProgramFields';

export const unitAmendmentFieldClass = 'w-full rounded-[8px] border border-[#CBDCE6] bg-white px-3 py-2 text-[13px] text-[#172A3A] focus-visible:outline-2 focus-visible:outline-[#0D78AE] disabled:bg-[#F4F7FA]';
const labelClass = 'block space-y-1 text-xs font-semibold text-[#3B5769]';
const panelClass = 'space-y-3 rounded-[10px] border border-[#DCE7EE] bg-white p-3';
type Update = (previous: UnitApplication) => UnitApplication;
type Upload = (criterion: string, files: File[]) => Promise<ApplicationEvidence[]>;

function records(value: unknown): UnitApplication[] {
  return Array.isArray(value) ? value.map(asUnitRecord) : [];
}

function visibleText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function listEvidence(value: unknown): ApplicationEvidence[] {
  return records(value).filter(({ id, name }) => typeof id === 'string' && typeof name === 'string') as unknown as ApplicationEvidence[];
}

function Field({ field, value, onChange }: {
  field: ProgramAmendmentField;
  value: unknown;
  onChange: (value: string | number | boolean) => void;
}) {
  const text = visibleText(value);
  if (field.kind === 'boolean') {
    return (
      <label className="inline-flex min-h-9 items-center gap-2 text-[13px] font-semibold text-[#3B5769]">
        <input type="checkbox" checked={value === true} onChange={(event) => onChange(event.target.checked)} />
        {field.label}
      </label>
    );
  }
  return (
    <label className={`${labelClass} ${field.kind === 'long' ? 'sm:col-span-2' : ''}`}>
      <span>{field.label}</span>
      {field.choices ? (
        <select className={unitAmendmentFieldClass} value={text} onChange={(event) => onChange(event.target.value)}>
          <option value="" disabled>Chọn giá trị</option>
          {text && !Object.hasOwn(field.choices, text) && <option value={text} disabled>{text}</option>}
          {Object.entries(field.choices).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      ) : field.kind === 'long' ? (
        <textarea className={unitAmendmentFieldClass} rows={3} value={text} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input className={unitAmendmentFieldClass} value={text} type={field.kind === 'number' ? 'number' : 'text'}
          min={field.kind === 'number' ? 0 : undefined}
          onChange={(event) => onChange(field.kind === 'number' ? Number(event.target.value) : event.target.value)} />
      )}
    </label>
  );
}

function FieldGrid({ fields, values, onChange }: {
  fields: ProgramAmendmentField[];
  values: UnitApplication;
  onChange: (key: string, value: string | number | boolean) => void;
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {fields.map((field) => (
        <Field key={field.key} field={field} value={values[field.key]} onChange={(value) => onChange(field.key, value)} />
      ))}
    </div>
  );
}

function EditableRows({ definition, rows, onChange }: {
  definition: ProgramAmendmentList;
  rows: UnitApplication[];
  onChange: (next: UnitApplication[]) => void;
}) {
  return (
    <section className={panelClass}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-[13px] font-bold text-[#172A3A]">{definition.label}</h4>
        <Button size="sm" type="button" onClick={() => onChange([...rows, { ...definition.defaults, id: crypto.randomUUID() }])}>
          Thêm {definition.itemLabel}
        </Button>
      </div>
      {rows.map((item, index) => (
        <details key={visibleText(item.id) || index} className="space-y-3 rounded-lg border border-[#DCE7EE] p-3">
          <summary className="cursor-pointer text-[13px] font-semibold text-[#172A3A]">
            {visibleText(item.fullName || item.position || item.achievementSummary) || `${definition.itemLabel} ${index + 1}`}
          </summary>
          <FieldGrid fields={definition.fields} values={item}
            onChange={(key, value) => onChange(rows.map((row, position) => position === index ? { ...row, [key]: value } : row))} />
          <Button size="sm" type="button" onClick={() => onChange(rows.filter((_, position) => position !== index))}>
            Gỡ {definition.itemLabel}
          </Button>
        </details>
      ))}
    </section>
  );
}

const acceptEvidence = '.pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.doc,.docx,.xls,.xlsx';
const evidenceDetails: ProgramAmendmentField[] = [
  { key: 'evidenceCategory', label: 'Nhóm minh chứng', choices: WHITE_BIRD_TRUYEN_LUA_CATEGORY_LABELS },
  { key: 'documentReference', label: 'Số hiệu / Ngày văn bản' },
  { key: 'academicYear', label: 'Năm học liên quan' },
];

function replaceEvidenceFile(previous: ApplicationEvidence, receipt: ApplicationEvidence): ApplicationEvidence {
  const record = asUnitRecord(previous);
  const { evidenceCategory, customCategoryLabel, documentReference, academicYear, notes } = record;
  return { ...asUnitRecord({ evidenceCategory, customCategoryLabel, documentReference, academicYear, notes }),
    ...receipt };
}

function AttachmentEditor({ attachments, criterion, source, onChange, upload, onError, classify }: {
  attachments: ApplicationEvidence[];
  criterion: string;
  source: 'portal' | 'relational';
  onChange: (update: (files: ApplicationEvidence[]) => ApplicationEvidence[]) => void;
  upload: Upload;
  onError: (message: string) => void;
  classify?: boolean;
}) {
  async function selectFiles(files: File[], replaceId?: string) {
    const uploaded = await upload(criterion, files);
    if (uploaded.length) onChange((previous) => replaceId
      ? previous.map((file) => file.id === replaceId ? replaceEvidenceFile(file, uploaded[0]) : file)
      : [...previous, ...uploaded]);
  }
  return (
    <div className="space-y-2">
      {attachments.length > 0 && (
        <ul className="divide-y divide-[#DCE7EE] rounded-lg border border-[#DCE7EE]">
          {attachments.map((file) => (
            <li key={file.id} className="space-y-2 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="mr-auto min-w-28 break-all font-semibold">{file.name}</span>
                <Button type="button" size="sm" onClick={() => {
                  void openProgramDocument(() => resolveProgramEvidence({ source }, file.id)).catch((error: unknown) =>
                    onError(error instanceof Error ? error.message : 'Không mở được minh chứng.'));
                }}>Xem</Button>
                <label className="cursor-pointer rounded-md border border-[#CBDCE6] px-2 py-1 font-semibold focus-within:outline-2 focus-within:outline-[#0D78AE]">
                  Thay tệp
                  <input className="sr-only" type="file" accept={acceptEvidence}
                    aria-label={`Thay tệp ${file.name}`}
                    onChange={(event) => {
                      const items = Array.from(event.target.files ?? []);
                      event.target.value = '';
                      void selectFiles(items, file.id);
                    }} />
                </label>
                <Button type="button" size="sm" onClick={() => onChange((previous) => previous.filter(({ id }) => id !== file.id))}>Gỡ tệp</Button>
              </div>
              {classify && (
                <FieldGrid fields={evidenceDetails} values={asUnitRecord(file)}
                  onChange={(key, value) => onChange((previous) => previous.map((item) => item.id === file.id ? { ...item, [key]: value } : item))} />
              )}
            </li>
          ))}
        </ul>
      )}
      <label className={labelClass}>
        <span>Đính kèm minh chứng</span>
        <input className={unitAmendmentFieldClass} type="file" multiple accept={acceptEvidence}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            void selectFiles(files);
          }} />
      </label>
    </div>
  );
}

interface FieldsProps {
  draft: UnitApplication;
  track: UnitAmendmentTrack;
  criterion: string;
  source: 'portal' | 'relational';
  update: (update: Update) => void;
  upload: Upload;
  onError: (message: string) => void;
}

function ProgramFields({ draft, track, criterion, source, update, upload, onError }: FieldsProps & {
  track: 'collective' | 'white-bird';
}) {
  const section = getProgramSection(draft, track, criterion);
  const workSection = (change: Update) => update((previous) => updateProgramSection(previous, track, criterion, change));
  const isTransmission = track === 'white-bird' && draft.category === 'TRUYEN_LUA';
  const displayValues = criterion === 'TT01' && !section.recognitionStatus
    ? { ...section, recognitionStatus: section.isRecognizedSchoolLevel === true ? 'recognized' : 'clarifying' }
    : criterion === 'TT04' && !section.violationStatus
      ? { ...section, violationStatus: section.noViolationsConfirmed === true ? 'no_violations' : 'needs_clarification' }
      : section;
  const fieldDefinitions = isTransmission && criterion === 'WB02'
    ? programAmendmentFields.WB02.slice(0, 2) : programAmendmentFields[criterion] ?? [];
  const editableLists = criterion === 'WB02' && !isTransmission ? [] : programAmendmentLists[criterion] ?? [];
  return (
    <div className="space-y-3">
      <FieldGrid fields={fieldDefinitions} values={displayValues}
        onChange={(key, value) => workSection((previous) => applyProgramAmendmentField(previous, key, value))} />
      {editableLists.map((definition) => (
        <EditableRows key={definition.key} definition={definition} rows={records(section[definition.key])}
          onChange={(next) => workSection((previous) => ({ ...previous, [definition.key]: next }))} />
      ))}
      {isTransmission && criterion === 'WB02' && (
        <section className={panelClass}>
          <h4 className="text-[13px] font-bold text-[#172A3A]">Thông tin ưu tiên</h4>
          <FieldGrid fields={whiteBirdPriorityFields} values={asUnitRecord(section.academicAndPriority)}
            onChange={(key, value) => workSection((previous) => ({
              ...previous, academicAndPriority: { ...asUnitRecord(previous.academicAndPriority), [key]: value },
            }))} />
        </section>
      )}
      <AttachmentEditor attachments={listEvidence(section.evidenceFiles)} criterion={criterion}
        source={source} upload={upload} onError={onError} classify={isTransmission && criterion === 'WB03'}
        onChange={(change) => workSection((previous) => ({ ...previous, evidenceFiles: change(listEvidence(previous.evidenceFiles)) }))} />
    </div>
  );
}

function declarationList(value: unknown): ApplicationDeclaration[] {
  return records(value).filter(({ id }) => typeof id === 'string') as unknown as ApplicationDeclaration[];
}

function IndividualFields({ draft, criterion, source, update, upload, onError }: FieldsProps) {
  const entry = records(draft.criteria).find(({ id }) => id === criterion);
  const otherAchievements = criterion === 'other-achievements';
  const body = otherAchievements
    ? [{ id: criterion, title: 'Thành tích khác', declarations: draft.otherAchievements }]
    : [...records(entry?.requirements), ...records(entry?.groups).flatMap((group) => records(group.requirements))];
  const requirements = [...new Map(body.filter(({ id }) => typeof id === 'string').map((item) => [item.id, item])).values()];

  function updateDeclarations(id: unknown, change: (list: ApplicationDeclaration[]) => ApplicationDeclaration[]) {
    update((prior) => {
      if (otherAchievements) return { ...prior, otherAchievements: change(declarationList(prior.otherAchievements)) };
      const patch = (requirement: UnitApplication) => requirement.id === id
        ? { ...requirement, declarations: change(declarationList(requirement.declarations)) } : requirement;
      return {
        ...prior,
        criteria: records(prior.criteria).map((item) => item.id !== criterion ? item : ({
          ...item,
          ...(Array.isArray(item.requirements) ? { requirements: records(item.requirements).map(patch) } : {}),
          ...(Array.isArray(item.groups) ? { groups: records(item.groups).map((group) => ({
            ...group, requirements: records(group.requirements).map(patch),
          })) } : {}),
        })),
      };
    });
  }

  return (
    <div className="space-y-3">
      {requirements.map((requirement) => {
        const id = requirement.id;
        const declarations = declarationList(requirement.declarations);
        const canAdd = !declarations.length || otherAchievements || requirement.declarationMode === 'repeatable'
          || requirement.declarationMultiplicity === 'MULTIPLE' || requirement.allowMultipleDeclarations === true;
        return (
          <section key={String(id)} className={panelClass}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[13px] font-bold text-[#172A3A]">{visibleText(requirement.title)}</h4>
              {canAdd && (
                <Button size="sm" type="button" onClick={() => {
                  const declaration: ApplicationDeclaration = { id: crypto.randomUUID(), value: '', evidenceFiles: [] };
                  updateDeclarations(id, (list) => [...list, declaration]);
                }}>Thêm kê khai</Button>
              )}
            </div>
            {declarations.map((declaration) => {
              const patchDeclaration = (change: (current: ApplicationDeclaration) => ApplicationDeclaration) => {
                updateDeclarations(id, (list) => list.map((item) => item.id === declaration.id ? change(item) : item));
              };
              return (
                <div key={declaration.id} className="space-y-3 rounded-lg bg-[#F4F8FA] p-3">
                  <FieldGrid fields={[
                    { key: 'value', label: 'Nội dung kê khai' },
                    { key: 'date', label: 'Ngày kê khai' },
                    { key: 'detail', label: 'Chi tiết kê khai', kind: 'long' },
                  ]} values={asUnitRecord(declaration)}
                    onChange={(key, value) => patchDeclaration((current) => ({ ...current, [key]: value }))} />
                  <AttachmentEditor attachments={listEvidence(declaration.evidenceFiles ?? declaration.evidence)}
                    criterion={criterion} source={source} upload={upload} onError={onError}
                    onChange={(change) => patchDeclaration((current) => {
                      const { evidence: oldEvidence, ...rest } = current;
                      return { ...rest, evidenceFiles: change(listEvidence(current.evidenceFiles ?? oldEvidence)) };
                    })} />
                  <Button size="sm" type="button" onClick={() => updateDeclarations(id, (list) => list.filter((item) => item.id !== declaration.id))}>
                    Gỡ kê khai
                  </Button>
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}

export function UnitAmendmentFields(props: FieldsProps) {
  return props.track === 'individual'
    ? <IndividualFields {...props} />
    : <ProgramFields {...props} track={props.track} />;
}
