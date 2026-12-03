import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, PendingOp } from './types';

vi.mock('./db', () => ({ listOps: vi.fn(), deleteOp: vi.fn(async () => {}), queueOp: vi.fn() }));
vi.mock('./api', () => ({
  markEpisodeCompleted: vi.fn(async () => {}),
  markEpisodeUncompleted: vi.fn(async () => {}),
  recordListenDuration: vi.fn(async () => {}),
  resetEpisodeProgress: vi.fn(async () => {}),
  unsaveEpisode: vi.fn(async () => {}),
}));
vi.mock('./episodeActions', () => ({ starEpisode: vi.fn(async () => {}) }));

import { deleteOp, listOps } from './db';
import { recordListenDuration, resetEpisodeProgress } from './api';
import { flushPendingOps } from './sync';

const account = { id: 'a' } as Account;
const queued = (ops: PendingOp['op'][]) =>
  vi.mocked(listOps).mockResolvedValue(ops.map((op, i) => ({ id: i + 1, accountId: 'a', createdAt: 0, op })));

describe('flushPendingOps', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('navigator', { onLine: true });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('drops positions queued before a reset of their episode', async () => {
    queued([
      { kind: 'record_position', episodeId: 5, seconds: 900 },
      { kind: 'record_position', episodeId: 6, seconds: 40 },
      { kind: 'reset_progress', episodeId: 5, at: 1_000 },
    ]);
    await flushPendingOps(account);
    expect(recordListenDuration).toHaveBeenCalledTimes(1);
    expect(recordListenDuration).toHaveBeenCalledWith(account, 6, 40);
    expect(resetEpisodeProgress).toHaveBeenCalledWith(account, 5, 1_000);
    expect(deleteOp).toHaveBeenCalledTimes(3);
  });

  it('sends a position listened after the reset', async () => {
    queued([
      { kind: 'reset_progress', episodeId: 5, at: 1_000 },
      { kind: 'record_position', episodeId: 5, seconds: 30 },
    ]);
    await flushPendingOps(account);
    expect(vi.mocked(resetEpisodeProgress).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(recordListenDuration).mock.invocationCallOrder[0],
    );
    expect(recordListenDuration).toHaveBeenCalledWith(account, 5, 30);
  });
});
