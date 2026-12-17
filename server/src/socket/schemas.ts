import { z } from 'zod';
import { isAllowedKey } from '../browser/keys.js';

// Names are shown to other people, so keep them short and free of markup characters.
export const displayName = z.string().trim().min(1).max(32).regex(/^[\p{L}\p{N} ._'-]+$/u, 'invalid characters');
const roomRef = z.string().trim().min(4).max(64).regex(/^[A-Za-z0-9_\- ]+$/);

export const joinSchema = z
  .object({
    room: roomRef,
    name: displayName,
    hostToken: z.string().min(20).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  })
  .strict();

const unit = z.number().finite().min(0).max(1);
const modifiers = z.number().int().min(0).max(15).optional();
const buttons = z.number().int().min(0).max(31).optional();
const delta = z.number().finite().min(-20000).max(20000);

export const mouseSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), x: unit, y: unit, buttons, modifiers }).strict(),
  z
    .object({
      type: z.enum(['down', 'up']),
      x: unit,
      y: unit,
      button: z.enum(['left', 'middle', 'right']),
      buttons,
      clickCount: z.number().int().min(1).max(3).optional(),
      modifiers,
    })
    .strict(),
  z.object({ type: z.literal('wheel'), x: unit, y: unit, deltaX: delta, deltaY: delta, modifiers }).strict(),
]);

export const keySchema = z
  .object({
    type: z.enum(['down', 'up']),
    key: z.string().min(1).max(16).refine(isAllowedKey, 'unsupported key'),
    modifiers,
  })
  .strict();

export const gotoSchema = z.object({ url: z.string().min(1).max(2048) }).strict();

/** For events that carry no data (back, forward, reload, end). Anything else is rejected. */
export const emptySchema = z.union([z.undefined(), z.null(), z.object({}).strict()]);
