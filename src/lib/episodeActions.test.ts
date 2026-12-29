import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from './types';

vi.mock('./api', () => ({
  markEpisodeCompleted: vi.fn(),
  markEpisodeUncompleted: vi.fn(),
  saveEpisode: vi.fn(async () => {}),
  getEpisodeMetadata: vi.fn(),
  requestAdDetection: vi.fn(async () => {}),
  requestServerDownload: vi.fn(async () => {}),
  resetEpisodeProgress: vi.fn(),
}));
vi.mock('./db', () => ({
  cacheGet: vi.fn(async () => undefined),
  cacheSet: vi.fn(),
  putLocalPosition: vi.fn(async () => {}),
}));
vi.mock('./downloads', () => ({ removeDownloadedEpisode: vi.fn() }));
vi.mock('./sync', () => ({ runOrQueue: vi.fn() }));

import { getEpisodeMetadata, requestAdDetection, requestServerDownload, saveEpisode } from './api';
import { cacheGet, cacheSet, putLocalPosition } from './db';
import { runOrQueue } from './sync';
import {
  knownCompleted,
  resetProgress,
  starEpisode,
  subscribeProgressReset,
  withKnownProgress,
} from './episodeActions';
import type { Episode } from './types';

const account = { id: 'a' } as Account;
const meta = vi.mocked(getEpisodeMetadata);

describe('starEpisode', () => {
  beforeEach(() => vi.clearAllMocks());

  it('saves, then starts the ad search, which downloads the episode itself', async () => {
    meta.mockResolvedValue({ downloaded: false, is_youtube: false } as never);
    await starEpisode(account, 12);
    expect(saveEpisode).toHaveBeenCalledWith(account, 12);
    expect(requestAdDetection).toHaveBeenCalledWith(account, 12);
    expect(requestServerDownload).not.toHaveBeenCalled();
  });

  it('starts the ad search for an episode the server already has', async () => {
    meta.mockResolvedValue({ downloaded: true, is_youtube: false } as never);
    await starEpisode(account, 12);
    expect(requestAdDetection).toHaveBeenCalledWith(account, 12);
  });

  it('still downloads when the server cannot search for ads', async () => {
    meta.mockResolvedValue({ downloaded: false, is_youtube: false } as never);
    vi.mocked(requestAdDetection).mockRejectedValueOnce(new Error('503'));
    await starEpisode(account, 12);
    expect(requestServerDownload).toHaveBeenCalledWith(account, 12);
  });

  it('does not re-download an episode the server has when the ad search fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    meta.mockResolvedValue({ downloaded: true, is_youtube: false } as never);
    vi.mocked(requestAdDetection).mockRejectedValueOnce(new Error('503'));
    await starEpisode(account, 12);
    expect(requestServerDownload).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('ignores YouTube items', async () => {
    meta.mockResolvedValue({ downloaded: false, is_youtube: true } as never);
    await starEpisode(account, 12);
    expect(requestAdDetection).not.toHaveBeenCalled();
    expect(requestServerDownload).not.toHaveBeenCalled();
  });

  it('failed server requests do not fail the star', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    meta.mockResolvedValue({ downloaded: false, is_youtube: false } as never);
    vi.mocked(requestAdDetection).mockRejectedValueOnce(new Error('503'));
    vi.mocked(requestServerDownload).mockRejectedValueOnce(new Error('boom'));
    await expect(starEpisode(account, 12)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a failed save fails the star so it can be queued', async () => {
    vi.mocked(saveEpisode).mockRejectedValueOnce(new Error('offline'));
    await expect(starEpisode(account, 12)).rejects.toThrow('offline');
    expect(requestAdDetection).not.toHaveBeenCalled();
  });
});

describe('resetProgress', () => {
  beforeEach(() => vi.clearAllMocks());
  const episode = (episodeid: number, over: Partial<Episode> = {}) =>
    ({ episodeid, listenduration: 1200, completed: false, episodeduration: 3600, ...over }) as Episode;
  const queuedKinds = () => vi.mocked(runOrQueue).mock.calls.map(([, op]) => op.kind);

  it('zeroes the local position, then tells listeners, then the server', async () => {
    const order: string[] = [];
    vi.mocked(putLocalPosition).mockImplementationOnce(async () => void order.push('local'));
    vi.mocked(runOrQueue).mockImplementationOnce(async () => void order.push('server'));
    const stop = subscribeProgressReset((accountId, id) => order.push(`listener ${accountId}:${id}`));
    await resetProgress(account, episode(31));
    stop();
    expect(order).toEqual(['local', 'listener a:31', 'server']);
    expect(putLocalPosition).toHaveBeenCalledWith(expect.objectContaining({ episodeId: 31, seconds: 0 }));
    expect(queuedKinds()).toEqual(['reset_progress']);
  });

  it('marks a played episode unplayed too', async () => {
    const ep = episode(32, { completed: true });
    await resetProgress(account, ep);
    expect(queuedKinds()).toEqual(['reset_progress', 'mark_uncompleted']);
    expect(knownCompleted('a', ep)).toBe(false);
  });

  it('overrides the progress of episodes fetched before the reset', async () => {
    await resetProgress(account, episode(33));
    expect(withKnownProgress('a', episode(33))).toMatchObject({ listenduration: 0 });
    expect(withKnownProgress('b', episode(33))).toMatchObject({ listenduration: 1200 });
  });

  it('clears the episode in the cached history Continue listening starts from', async () => {
    const other = episode(40);
    vi.mocked(cacheGet).mockResolvedValueOnce([episode(34, { completed: true }), other]);
    await resetProgress(account, episode(34, { completed: true }));
    expect(cacheGet).toHaveBeenCalledWith('a', 'history');
    expect(cacheSet).toHaveBeenCalledWith('a', 'history', [
      expect.objectContaining({ episodeid: 34, listenduration: 0, completed: false }),
      other,
    ]);
  });

  it('leaves a history without the episode alone', async () => {
    vi.mocked(cacheGet).mockResolvedValueOnce([episode(40)]);
    await resetProgress(account, episode(35));
    expect(cacheSet).not.toHaveBeenCalledWith('a', 'history', expect.anything());
  });

  it('keeps preview episodes local', async () => {
    await resetProgress(account, episode(-4));
    expect(putLocalPosition).toHaveBeenCalledWith(expect.objectContaining({ episodeId: -4, synced: false }));
    expect(runOrQueue).not.toHaveBeenCalled();
  });
});
