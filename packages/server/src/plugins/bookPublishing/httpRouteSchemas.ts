import { z } from 'zod';
import {
  BookBindingStyleSchema,
  BookDownloadFormatSchema,
  BookEditionSchema,
  BookPaperStockSchema,
  BookShippingAddressSchema,
  BookShippingLevelSchema,
  BookTrimPresetIdSchema,
} from './types.js';

export const CompileBookRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  subtitle: z.string().trim().max(240).optional(),
  dedication: z.string().trim().max(600).optional(),
  trimPreset: BookTrimPresetIdSchema.optional(),
  binding: BookBindingStyleSchema.optional(),
  paperStock: BookPaperStockSchema.optional(),
  edition: BookEditionSchema.optional(),
  includeLiving: z.boolean().optional(),
  allowLivingPortraits: z.boolean().optional(),
  acknowledgeReviewFlags: z.boolean().optional(),
  branchId: z.string().trim().max(80).optional(),
  rootPersonId: z.string().trim().max(80).optional(),
  proofMarks: z.boolean().optional(),
  includeInlineBase64: z.boolean().optional(),
});

export const MemberCompileBookRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  branchId: z.string().trim().max(80).optional(),
  format: BookDownloadFormatSchema.optional(),
  trimPreset: BookTrimPresetIdSchema.optional(),
  volumeNumber: z.number().int().min(1).max(50).optional(),
});

export const EstimateBookRequestSchema = z.object({
  trimPreset: BookTrimPresetIdSchema.optional(),
  binding: BookBindingStyleSchema.optional(),
  paperStock: BookPaperStockSchema.optional(),
  interiorPageCount: z.number().int().min(24).max(800),
  quantity: z.number().int().min(1).max(250).default(1),
  shippingLevel: BookShippingLevelSchema.optional(),
  shippingAddress: BookShippingAddressSchema,
});

export const CreatePrintJobRequestSchema = z.object({
  title: z.string().trim().max(160).optional(),
  subtitle: z.string().trim().max(240).optional(),
  dedication: z.string().trim().max(600).optional(),
  trimPreset: BookTrimPresetIdSchema.optional(),
  binding: BookBindingStyleSchema.optional(),
  paperStock: BookPaperStockSchema.optional(),
  edition: BookEditionSchema.optional(),
  includeLiving: z.boolean().optional(),
  allowLivingPortraits: z.boolean().optional(),
  acknowledgeReviewFlags: z.boolean().optional(),
  branchId: z.string().trim().max(80).optional(),
  rootPersonId: z.string().trim().max(80).optional(),
  quantity: z.number().int().min(1).max(250).default(1),
  shippingLevel: BookShippingLevelSchema.optional(),
  shippingAddress: BookShippingAddressSchema,
  contactEmail: z.string().trim().pipe(z.email()).optional(),
  confirmProduction: z.boolean().optional(),
});

export const LuluWebhookPayloadSchema = z.object({
  topic: z.string().optional(),
  data: z
    .object({
      id: z.union([z.number(), z.string()]).transform((v) => String(v)),
      status: z
        .union([
          z.string(),
          z.object({
            name: z.string(),
            message: z.string().optional(),
          }),
        ])
        .optional(),
      line_items: z
        .array(
          z.object({
            tracking_urls: z.array(z.string()).optional(),
          })
        )
        .optional(),
    })
    .optional(),
});

export interface MemberCompileProgressEvent {
  readonly type: 'progress';
  readonly stage:
    | 'checking_cache'
    | 'preparing_media'
    | 'typesetting'
    | 'rendering_interior'
    | 'rendering_cover'
    | 'saving';
  readonly percent: number;
  readonly message: string;
  readonly completed?: number | undefined;
  readonly total?: number | undefined;
}
