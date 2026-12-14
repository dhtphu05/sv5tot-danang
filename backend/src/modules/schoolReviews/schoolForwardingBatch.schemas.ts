/**
 * 5TOT ĐHĐN — School Forwarding Batch Zod Schemas (Backend V2)
 */

import { z } from 'zod';
import { SCHOOL_FORWARDING_TRACKS } from './schoolForwardingBatch.types';

export const SchoolForwardingTrackSchema = z.enum(SCHOOL_FORWARDING_TRACKS).optional();
export const SchoolForwardingBatchQuerySchema = z.object({
  seasonId: z.string().trim().min(1).optional(),
  track: SchoolForwardingTrackSchema,
});

// Older clients can resend null for blank fields after reopening a saved draft.
const optionalDocumentText = z.string().nullish().transform((value) => value ?? undefined);
const decisionMetadataFields = {
  decisionNumber: optionalDocumentText,
  decisionTitle: optionalDocumentText,
  decisionDate: optionalDocumentText,
  signedByName: optionalDocumentText,
  signedByTitle: optionalDocumentText,
};

export const SaveBatchDraftSchema = z.object({
  track: SchoolForwardingTrackSchema,
  seasonId: z.string().min(1, 'seasonId là bắt buộc'),
  selectedApplicationIds: z.array(z.string()).default([]),
  forwardingNote: z.string().optional(),
  decisionMetadata: z.object(decisionMetadataFields).optional(),
});

export const AttachDecisionDocumentSchema = z.object({
  track: SchoolForwardingTrackSchema,
  seasonId: z.string().min(1, 'seasonId là bắt buộc'),
  ...decisionMetadataFields,
  fileId: z.string().min(1, 'fileId là bắt buộc').optional(),
  fileName: z.string().min(1, 'fileName là bắt buộc').refine((name) => name.toLowerCase().endsWith('.pdf'), {
    message: 'Văn bản quyết định chính thức phải là tệp định dạng PDF (.pdf)',
  }),
  fileSize: z.number().positive('fileSize phải > 0').max(25 * 1024 * 1024, 'Dung lượng tệp tối đa là 25MB'),
  fileUrl: optionalDocumentText,
  fileBase64: z.string().optional(),
}).refine((data) => data.track === 'COLLECTIVE' || data.track === 'WHITE_BIRD' || Boolean(data.fileId), {
  message: 'fileId là bắt buộc',
});

export const ConfirmBatchForwardingSchema = z.object({
  track: SchoolForwardingTrackSchema,
  seasonId: z.string().min(1, 'seasonId là bắt buộc'),
  idempotencyKey: z.string().optional(),
  forwardingNote: z.string().optional(),
  expectedVersion: z.number().int().positive().optional(),
});
