// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Account, Episode } from '../lib/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ requestAdDetection: vi.fn(), info: { data: undefined as unknown } }));
vi.mock('../lib/api', () => ({ requestAdDetection: mocks.requestAdDetection }));
vi.mock('../lib/adInfo', () => ({ adInfoKey: (id: number) => `adinfo:${id}`, refreshAdInfo: vi.fn() }));
vi.mock('../lib/db', () => ({ getDownload: vi.fn(async () => undefined) }));
vi.mock('../lib/downloads', () => ({ subscribeDownloads: () => () => {} }));
vi.mock('../lib/useCached', () => ({ useCached: () => mocks.info }));
vi.mock('../player/resume', () => ({ resolveSource: () => ({ kind: 'stream', url: 'u', server: true }) }));

import AdStatus from './AdStatus';

const account = { id: 'a' } as Account;
const episode = { episodeid: 7, downloaded: true } as Episode;
const scanned = { transcript: null, segments: [{ kind: 'ad-scan', start: 0, end: 0, status: null }], adAudio: null, fetchedAt: 0 };

let host: HTMLDivElement;
let root: Root;
const render = async (compact: boolean, id = 7) => {
  await act(async () => root.render(<AdStatus account={account} episode={{ ...episode, episodeid: id }} compact={compact} />));
};
const button = () => host.querySelector('button');
const click = async () => act(async () => button()!.click());

beforeEach(() => {
  mocks.requestAdDetection.mockReset().mockResolvedValue(undefined);
  mocks.info.data = scanned;
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(() => act(() => root.unmount()));

describe('AdStatus', () => {
  it('starts a new search from the episode page and says so', async () => {
    await render(false);
    expect(host.textContent).toContain('No ads found');
    expect(button()?.textContent).toBe('Find ads again');
    await click();
    expect(mocks.requestAdDetection).toHaveBeenCalledWith(account, 7, true);
    expect(host.textContent).toBe('Ad search started');
    expect(button()).toBeNull();
  });

  it('keeps the button and says so when the search could not start', async () => {
    mocks.requestAdDetection.mockRejectedValueOnce(new Error('503'));
    await render(false);
    await click();
    expect(host.textContent).toContain("Couldn't start the ad search");
    expect(button()?.textContent).toBe('Find ads again');
  });

  it('has no button in lists or while the server is still working', async () => {
    await render(true);
    expect(button()).toBeNull();
    mocks.info.data = { ...scanned, segments: [], transcript: 'running' };
    await render(false);
    expect(host.textContent).toBe('Transcribing');
    expect(button()).toBeNull();
  });

  it('forgets a started search when another episode is shown', async () => {
    await render(false);
    await click();
    await render(false, 8);
    expect(button()?.textContent).toBe('Find ads again');
  });
});
