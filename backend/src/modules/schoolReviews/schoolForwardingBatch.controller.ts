/**
 * 5TOT ĐHĐN — School Forwarding Batch Controller (Backend V2)
 */

import type { Request, Response } from 'express';
import { SchoolForwardingBatchService } from './schoolForwardingBatch.service';
import {
  SaveBatchDraftSchema,
  AttachDecisionDocumentSchema,
  ConfirmBatchForwardingSchema,
  SchoolForwardingBatchQuerySchema,
} from './schoolForwardingBatch.schemas';
import { asyncHandler } from '../../shared/http/asyncHandler';
import { ApiError } from '../../shared/errors/apiError';
import type { AuthenticatedActor } from '../authorization/authorization.types';

export class SchoolForwardingBatchController {
  constructor(private readonly batchService: SchoolForwardingBatchService) {}

  public getBatch = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.actor as AuthenticatedActor;
    const { seasonId, track } = this.parseQuery(req);
    const batch = await this.batchService.getBatch(actor, seasonId || 'season-2025-2026', track);
    return res.status(200).json({ success: true, data: batch });
  });

  public getBatchSummary = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.actor as AuthenticatedActor;
    const { seasonId, track } = this.parseQuery(req);
    const summary = await this.batchService.getBatchSummary(actor, seasonId || 'season-2025-2026', track);
    return res.status(200).json({ success: true, data: summary });
  });

  public saveBatchDraft = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.actor as AuthenticatedActor;
    const parseResult = SaveBatchDraftSchema.safeParse(req.body);
    if (!parseResult.success) {
      throw ApiError.badRequest('Dữ liệu lưu bản nháp không hợp lệ.', 'INVALID_BATCH_DRAFT_INPUT');
    }
    const batch = await this.batchService.saveBatchDraft(actor, parseResult.data);
    return res.status(200).json({ success: true, data: batch });
  });

  public attachDecisionDocument = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.actor as AuthenticatedActor;
    const parseResult = AttachDecisionDocumentSchema.safeParse(req.body);
    if (!parseResult.success) {
      throw ApiError.badRequest('Thông tin văn bản quyết định không hợp lệ.', 'INVALID_DECISION_DOC_INPUT');
    }
    const batch = await this.batchService.attachDecisionDocument(actor, parseResult.data);
    return res.status(200).json({ success: true, data: batch });
  });

  public confirmBatchForwarding = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.actor as AuthenticatedActor;
    const parseResult = ConfirmBatchForwardingSchema.safeParse(req.body);
    if (!parseResult.success) {
      throw ApiError.badRequest('Dữ liệu xác nhận chuyển đợt không hợp lệ.', 'INVALID_CONFIRM_INPUT');
    }
    const result = await this.batchService.confirmBatchForwarding(actor, parseResult.data);
    return res.status(200).json({ success: true, data: result });
  });

  public listIncomingBatchesForCity = asyncHandler(async (req: Request, res: Response) => {
    const { seasonId, track } = this.parseQuery(req);
    const batches = await this.batchService.listIncomingBatchesForCity(seasonId, track);
    return res.status(200).json({ success: true, data: batches });
  });

  public readDecisionDocument = asyncHandler(async (req: Request, res: Response) => {
    const actor = req.actor as AuthenticatedActor;
    const document = await this.batchService.readDecisionDocument(actor, req.params.batchId);
    res.type('application/pdf');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(document.fileName)}`);
    return res.status(200).send(document.content);
  });

  private parseQuery(req: Request) {
    const parsed = SchoolForwardingBatchQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw ApiError.badRequest('Tham số tra cứu đợt chuyển không hợp lệ.', 'INVALID_FORWARDING_BATCH_QUERY');
    }
    if (parsed.data.track && parsed.data.track !== 'INDIVIDUAL' && !parsed.data.seasonId) {
      throw ApiError.badRequest('Cần chọn mùa xét của đợt chuyển.', 'SEASON_REQUIRED');
    }
    return parsed.data;
  }
}
