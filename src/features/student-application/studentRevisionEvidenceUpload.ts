import type { ApplicationEvidence } from '../../entities/application/studentApplicationTypes';

export async function uploadStudentRevisionFiles(
  files: File[],
  upload: (file: File) => Promise<ApplicationEvidence>
): Promise<{ evidence: ApplicationEvidence[]; error: string | null }> {
  const results = await Promise.allSettled(files.map(upload));
  const evidence = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const failure = results.find((result) => result.status === 'rejected');
  const error = failure
    ? failure.reason instanceof Error ? failure.reason.message : 'Không thể tải minh chứng. Vui lòng thử lại.'
    : null;
  return { evidence, error };
}
