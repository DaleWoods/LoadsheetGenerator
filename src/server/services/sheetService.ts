/**
 * One request in, one generated load sheet out.
 *
 * Preview and download go through the same call, so what somebody checks on
 * screen is byte-for-byte what they download - there is no second generation
 * between looking and getting.
 */

import { z } from 'zod';
import type { Db } from '../db/index.js';
import { composeSpec, type ComposeRequest } from '../domain/compose.js';
import { generateLoadSheet, type GeneratedLoadSheet } from '../domain/generate.js';
import { loadLibrary } from './libraryService.js';

/**
 * Text that is written onto a line of the script has to stay on that line.
 *
 * A name ends up in the comment that opens the file, and a field name ends up
 * on the header line. Neither is escaped - ImpEx has no escaping to do it with
 * - so a line break inside one starts a new line of script that nobody wrote
 * on purpose, and a saved sheet or a history entry would carry it to whoever
 * opened it next. Refused here, at the door, rather than cleaned up: a name
 * with a line break in it is a paste that went wrong.
 */
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\u0000-\u001f\u007f]*$/, 'cannot contain a line break or a control character');

/**
 * Zod strips what it does not declare, so a field added to the form has to be
 * added here too or it is silently dropped on the way in.
 */
export const sheetRequestSchema = z.object({
  name: oneLine(120),
  // An item type is an identifier in SAP Commerce, and it is written straight
  // after the operation on the header line.
  itemType: z.string().trim().min(1).max(120).regex(/^\w+$/, 'is not an item type name'),
  fields: z
    .array(
      z.object({
        name: oneLine(200),
        variant: z.string().max(500).optional(),
        csvLabel: z.string().max(200).optional(),
      }),
    )
    .min(1)
    .max(200),
  op: z.enum(['INSERT', 'INSERT_UPDATE', 'UPDATE', 'REMOVE']).optional(),
  direction: z.enum(['import', 'export']).optional(),
  intent: z.string().max(2000).optional(),
  templateId: z.string().max(200).optional(),
  rows: z.array(z.array(z.string())).max(50000).optional(),
  /** How an export picks its rows (§6.5). Its presence makes this an export. */
  export: z
    .object({
      kind: z.enum(['skuList', 'skuWildcard', 'attributeWildcard']),
      codes: z.array(z.string().max(200)).max(20000).optional(),
      pattern: z.string().max(200).optional(),
      attribute: z.string().max(200).optional(),
      targetFile: z.string().max(200).optional(),
    })
    .optional(),
  /** Set by the download button once the user has ticked the unverified confirmation. */
  confirmedUnverified: z.boolean().optional(),
});

export type SheetRequest = z.infer<typeof sheetRequestSchema>;

export interface SheetResult extends GeneratedLoadSheet {
  /** The library template the conventions came from, for the summary panel. */
  basedOn?: { id: string; name: string };
}

export async function generateFromRequest(db: Db, request: SheetRequest): Promise<SheetResult> {
  const context = await loadLibrary(db);
  const spec = composeSpec(request as ComposeRequest, context);
  const sheet = generateLoadSheet(spec, context);
  const template = context.templates.find((t) => t.id === spec.basedOnTemplateId);
  return { ...sheet, ...(template ? { basedOn: { id: template.id, name: template.name } } : {}) };
}
