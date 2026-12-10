import type { StudentApplicationData } from '../../entities/application/studentApplicationTypes';
import { isStudentApplicationDraft } from '../../entities/application/individualDraftStatus';

const displayStates = {
  draft: { scenarioId: 'draft', homeScenario: 'state_b_draft_clean', submissionState: 'draft' },
  under_review: { scenarioId: 'under_review', homeScenario: 'state_g_under_review', submissionState: 'under_review' },
  supplement_required: { scenarioId: 'supplement_required', homeScenario: 'state_h_supplement_active', submissionState: 'supplement_required' },
  supplement_sent: { scenarioId: 'supplement_submitted', homeScenario: 'state_i_supplement_sent', submissionState: 'supplement_sent' },
  all_reviewed: { scenarioId: 'waiting_final', homeScenario: 'state_j_waiting_final', submissionState: 'all_reviewed' },
  recognized: { scenarioId: 'final_recognized', homeScenario: 'state_k_recognized', submissionState: 'result_published' },
  not_recognized: { scenarioId: 'final_not_recognized', homeScenario: 'state_l_not_recognized', submissionState: 'result_published' },
} as const;

export function resolveStudentApplicationDisplayState(application: StudentApplicationData) {
  const status = application.status?.trim();
  switch (status) {
    case 'supplement_required':
    case 'supplement_sent':
    case 'all_reviewed':
    case 'recognized':
    case 'not_recognized':
      return displayStates[status];
    default:
      return isStudentApplicationDraft(application) ? displayStates.draft : displayStates.under_review;
  }
}
