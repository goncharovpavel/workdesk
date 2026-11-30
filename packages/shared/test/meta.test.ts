import { describe, expect, it } from 'vitest';
import { LIMITS, isCaptureResponse, validateMetaPayload, type CaptureResponse } from '../src/capture';

const ID = '11111111-2222-4333-8444-555555555555';

describe('validateMetaPayload', () => {
  it('только captureId — допустимо, полей нет', () => {
    expect(validateMetaPayload({ captureId: ID })).toEqual({ ok: true, value: { captureId: ID } });
  });

  it('why обрезается по краям, пустое → null, null стирает', () => {
    expect(validateMetaPayload({ captureId: ID, why: '  для статьи \n' })).toEqual({ ok: true, value: { captureId: ID, why: 'для статьи' } });
    expect(validateMetaPayload({ captureId: ID, why: '   ' })).toEqual({ ok: true, value: { captureId: ID, why: null } });
    expect(validateMetaPayload({ captureId: ID, why: null })).toEqual({ ok: true, value: { captureId: ID, why: null } });
  });

  it('лимит 1000 символов после обрезки', () => {
    expect(LIMITS.why).toBe(1000);
    expect(validateMetaPayload({ captureId: ID, why: 'я'.repeat(1000) }).ok).toBe(true);
    expect(validateMetaPayload({ captureId: ID, why: ` ${'я'.repeat(1000)} ` }).ok).toBe(true);
    expect(validateMetaPayload({ captureId: ID, why: 'я'.repeat(1001) })).toEqual({ ok: false, error: 'why' });
  });

  it('readLater — только boolean', () => {
    expect(validateMetaPayload({ captureId: ID, readLater: false })).toEqual({ ok: true, value: { captureId: ID, readLater: false } });
    expect(validateMetaPayload({ captureId: ID, readLater: 'true' }).ok).toBe(false);
    expect(validateMetaPayload({ captureId: ID, readLater: null }).ok).toBe(false);
  });

  it('лишние и неверные поля', () => {
    expect(validateMetaPayload({ captureId: ID, recordId: 'x' })).toEqual({ ok: false, error: 'лишнее поле recordId' });
    expect(validateMetaPayload({ captureId: 'не-uuid' }).ok).toBe(false);
    expect(validateMetaPayload({ why: 'x' }).ok).toBe(false);
    expect(validateMetaPayload({ captureId: ID, why: 5 }).ok).toBe(false);
    expect(validateMetaPayload(null).ok).toBe(false);
    expect(validateMetaPayload([ID]).ok).toBe(false);
  });
});

describe('CaptureResponse', () => {
  const base: CaptureResponse = { status: 'saved', recordId: 'r1', why: null, readLater: false };

  it('saved, updated, exists со stored', () => {
    expect(isCaptureResponse(base)).toBe(true);
    expect(isCaptureResponse({ ...base, status: 'updated', why: 'зачем', readLater: true })).toBe(true);
    const stored = { createdAt: '2026-11-20T10:00:00.000Z', capturedAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z', textChars: 10, cardOnly: false, discussion: { savedComments: 1, totalComments: 3 } };
    expect(isCaptureResponse({ ...base, status: 'exists', stored })).toBe(true);
  });

  it('старый вид (без why и readLater) и мусор — нет', () => {
    expect(isCaptureResponse({ status: 'saved', recordId: 'r1' })).toBe(false);
    expect(isCaptureResponse({ ...base, status: 'queued' })).toBe(false);
    expect(isCaptureResponse({ ...base, stored: 'x' })).toBe(false);
    expect(isCaptureResponse(null)).toBe(false);
  });
});
