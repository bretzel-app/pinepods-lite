import type { Account, Episode } from './types';
import {
  getEpisodeMetadata,
  markEpisodeCompleted,
  markEpisodeUncompleted,
  requestAdDetection,
  requestServerDownload,
  resetEpisodeProgress,
  saveEpisode,
} from './api';
import { cacheGet, cacheSet, putLocalPosition } from './db';
import { removeDownloadedEpisode } from './downloads';
import { runOrQueue } from './sync';

type CompletionListener = (accountId: string, episodeId: number, completed: boolean) => void;

const completionListeners = new Set<CompletionListener>();
// Played state set in this session, keyed `${accountId}:${episodeId}`. Lists
// render from cached responses that predate it, so it wins over theirs.
const completionOverrides = new Map<string, boolean>();

function setCompletion(accountId: string, episodeId: number, completed: boolean): void {
  completionOverrides.set(`${accountId}:${episodeId}`, completed);
  for (const listener of completionListeners) listener(accountId, episodeId, completed);
}

/** The episode's played state, including changes made since it was fetched. */
export function knownCompleted(accountId: string, episode: Episode): boolean {
  return completionOverrides.get(`${accountId}:${episode.episodeid}`) ?? episode.completed;
}

type ResetListener = (accountId: string, episodeId: number) => void;

const resetListeners = new Set<ResetListener>();
// Episodes whose progress was reset in this session, keyed like
// completionOverrides: the listenduration of lists fetched before is stale.
const progressResets = new Set<string>();

/** `episode` with the played state and progress set in this session, which
 * win over what the server said when it was fetched. */
export function withKnownProgress(accountId: string, episode: Episode): Episode {
  const key = `${accountId}:${episode.episodeid}`;
  const completed = completionOverrides.get(key);
  const reset = progressResets.has(key);
  if (completed === undefined && !reset) return episode;
  return {
    ...episode,
    ...(completed !== undefined ? { completed } : {}),
    ...(reset ? { listenduration: 0 } : {}),
  };
}

/** Hear about episodes whose progress was reset, so the player can rewind
 * and rows on screen can drop the progress they read. */
export function subscribeProgressReset(listener: ResetListener): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

/** Hear about episodes marked played/unplayed (manually or by playback
 * reaching the end), so rows already on screen can update. */
export function subscribeCompletion(listener: CompletionListener): () => void {
  completionListeners.add(listener);
  return () => {
    completionListeners.delete(listener);
  };
}

/**
 * Mark an episode completed (server-synced, queued while offline) and clean
 * up its local offline copy — a finished episode doesn't need audio on the
 * device. Used both when playback reaches the end and for the manual
 * "Mark played" action.
 */
export async function markCompleted(account: Account, episode: Episode): Promise<void> {
  const id = episode.episodeid;
  setCompletion(account.id, id, true);
  await runOrQueue(account, { kind: 'mark_completed', episodeId: id }, () =>
    markEpisodeCompleted(account, id),
  );
  await removeDownloadedEpisode(account, id);
  await cacheSet(account.id, `episode:${id}`, { ...episode, completed: true });
}

export async function markUncompleted(account: Account, episode: Episode): Promise<void> {
  const id = episode.episodeid;
  setCompletion(account.id, id, false);
  await runOrQueue(account, { kind: 'mark_uncompleted', episodeId: id }, () =>
    markEpisodeUncompleted(account, id),
  );
  await cacheSet(account.id, `episode:${id}`, { ...episode, completed: false });
}

/**
 * Start an episode over: position back to 0 and, if it was played, unplayed
 * again. Listeners hear before the server does, so a player that has it
 * loaded rewinds before it can report the old position again; they hear after
 * the local position is 0, so what they re-read is. Server-synced, queued
 * while offline.
 */
export async function resetProgress(account: Account, episode: Episode): Promise<void> {
  const id = episode.episodeid;
  const key = `${account.id}:${id}`;
  const at = Date.now();
  const wasCompleted = knownCompleted(account.id, episode);
  // Preview episodes (negative synthetic ids) only exist on this device.
  const onServer = id > 0;
  progressResets.add(key);
  await putLocalPosition({
    key,
    accountId: account.id,
    episodeId: id,
    seconds: 0,
    duration: episode.episodeduration || 0,
    updatedAt: at,
    synced: onServer,
  });
  for (const listener of resetListeners) listener(account.id, id);
  if (wasCompleted) setCompletion(account.id, id, false);
  if (onServer) {
    await runOrQueue(account, { kind: 'reset_progress', episodeId: id, at }, () =>
      resetEpisodeProgress(account, id, at),
    );
    if (wasCompleted) {
      await runOrQueue(account, { kind: 'mark_uncompleted', episodeId: id }, () =>
        markEpisodeUncompleted(account, id),
      );
    }
  }
  const reset = { listenduration: 0, completed: false };
  await cacheSet(account.id, `episode:${id}`, { ...episode, ...reset });
  // Continue listening renders from the cached history before the server
  // answers (and instead of it, offline): it must not bring the episode back.
  const history = await cacheGet<Episode[]>(account.id, 'history');
  if (history?.some((e) => e.episodeid === id)) {
    await cacheSet(
      account.id,
      'history',
      history.map((e) => (e.episodeid === id ? { ...e, ...reset } : e)),
    );
  }
}

/**
 * Star (save) an episode and ask the server to find its ads, which downloads
 * and transcribes it first. A server that can't do that still downloads it.
 * A failed save propagates (so it can be queued offline); the rest is
 * best-effort and never fails the star.
 */
export async function starEpisode(account: Account, episodeId: number): Promise<void> {
  await saveEpisode(account, episodeId);
  try {
    const meta = await getEpisodeMetadata(account, episodeId);
    if (meta.is_youtube) return;
    try {
      await requestAdDetection(account, episodeId);
    } catch (e) {
      if (meta.downloaded) throw e;
      await requestServerDownload(account, episodeId);
    }
  } catch (e) {
    console.warn('Could not start the ad search for a starred episode', e);
  }
}
