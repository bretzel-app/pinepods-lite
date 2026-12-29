import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  getAdSearch,
  getGeneratedTranscript,
  normalizeEpisode,
  requestAdDetection,
  resetEpisodeProgress,
} from './api';
import type { Account } from './types';

describe('normalizeEpisode', () => {
  it('reads the flags of list rows', () => {
    const ep = normalizeEpisode({ episodeid: 7, saved: 1, queued: 1, downloaded: 1 });
    expect(ep).toMatchObject({ saved: true, queued: true, downloaded: true });
  });

  // get_episode_metadata names them is_saved / is_queued / is_downloaded.
  it('reads the flags of episode metadata', () => {
    const ep = normalizeEpisode({ episodeid: 7, is_saved: true, is_queued: true, is_downloaded: true });
    expect(ep).toMatchObject({ saved: true, queued: true, downloaded: true });
  });

  it('defaults missing flags to false', () => {
    expect(normalizeEpisode({ episodeid: 7 })).toMatchObject({ saved: false, queued: false, downloaded: false });
  });
});

describe('getGeneratedTranscript', () => {
  const account = { id: 'a', serverUrl: 'https://pp', apiKey: 'k', userId: 2 } as Account;
  const answer = (body: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })));
  afterEach(() => vi.unstubAllGlobals());

  it('returns the segments of a complete transcript', async () => {
    answer({ transcript: { status: 'complete', segments: '[{"start":0,"end":2.5,"text":" hi "},{"start":2.5,"end":3,"text":"  "}]' } });
    expect(await getGeneratedTranscript(account, 7)).toEqual([{ start: 0, text: 'hi' }]);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('https://pp/api/data/episode_transcript?episode_id=7&user_id=2');
  });

  it('is null while there is none or it is not complete', async () => {
    answer({ transcript: null });
    expect(await getGeneratedTranscript(account, 7)).toBeNull();
    answer({ transcript: { status: 'running', segments: null } });
    expect(await getGeneratedTranscript(account, 7)).toBeNull();
  });

  it('is null when the segments are not readable', async () => {
    answer({ transcript: { status: 'complete', segments: 'nope' } });
    expect(await getGeneratedTranscript(account, 7)).toBeNull();
  });
});

describe('resetEpisodeProgress', () => {
  const account = { id: 'a', serverUrl: 'https://pp', apiKey: 'k', userId: 2 } as Account;
  afterEach(() => vi.unstubAllGlobals());
  const reply = (...statuses: number[]) => {
    const fetchMock = vi.fn();
    for (const status of statuses) fetchMock.mockResolvedValueOnce(new Response('{}', { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const sent = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

  it('reports position 0 as observed when the reset happened', async () => {
    const fetchMock = reply(200);
    await resetEpisodeProgress(account, 7, 1_000);
    expect(fetchMock.mock.calls[0][0]).toBe('https://pp/api/data/progress');
    expect(sent(fetchMock.mock.calls[0]).updates).toEqual([
      { episode_id: 7, is_youtube: false, position: 0, at: 1_000, listened: 0 },
    ]);
  });

  it('falls back to record_listen_duration on servers without /progress', async () => {
    const fetchMock = reply(404, 200);
    await resetEpisodeProgress(account, 7, 1_000);
    expect(fetchMock.mock.calls[1][0]).toBe('https://pp/api/data/record_listen_duration');
    expect(sent(fetchMock.mock.calls[1])).toMatchObject({ episode_id: 7, user_id: 2, listen_duration: 0 });
  });

  it('fails on other errors, so it can be queued', async () => {
    const fetchMock = reply(500);
    await expect(resetEpisodeProgress(account, 7, 1_000)).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('requestAdDetection', () => {
  const account = { id: 'a', serverUrl: 'https://pp', apiKey: 'k', userId: 2 } as Account;
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [undefined, false],
    [true, true],
  ])('asks for a download first (force %s)', async (force, sent) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{"task_id":"t"}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await requestAdDetection(account, 7, force);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://pp/api/data/detect_ads');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ episode_id: 7, user_id: 2, force: sent, download_first: true });
  });
});

describe('getAdSearch', () => {
  const account = { id: 'a', serverUrl: 'https://pp', apiKey: 'k', userId: 2 } as Account;
  afterEach(() => vi.unstubAllGlobals());
  const done = { task_type: 'detect_ads', status: 'SUCCESS', result: { episode_id: 7, ads: 0 } };
  const running = { task_type: 'detect_ads', status: 'DOWNLOADING', result: null };

  it.each([
    ['this episode is done, another one runs', [running, done], 'done'],
    ['one runs; the server does not say for which episode', [running], 'running'],
    ['one waits', [{ ...running, status: 'PENDING' }], 'running'],
    ['only another episode is done', [{ ...done, result: { episode_id: 8, ads: 0 } }], null],
    ['it failed', [{ ...running, status: 'FAILED' }], null],
    ['other work runs', [{ ...running, task_type: 'download_episode' }], null],
  ])('%s', async (_, tasks, expected) => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify(tasks), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    expect(await getAdSearch(account, 7)).toBe(expected);
    expect(fetch.mock.calls[0][0]).toBe('https://pp/api/tasks/user/2');
  });
});
