import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Episode } from '../lib/types';
import type { PlayQueue } from '../lib/playQueue';
import { useActiveAccount } from '../lib/accounts';
import { usePlayer } from '../player/PlayerContext';
import { formatDate, formatDuration, stripHtml } from '../lib/format';
import { cacheSet, getDownload, getLocalPosition } from '../lib/db';
import {
  downloadEpisode,
  getDownloadProgress,
  removeDownloadedEpisode,
  subscribeDownloads,
} from '../lib/downloads';
import { unsaveEpisode } from '../lib/api';
import { starEpisode } from '../lib/episodeActions';
import { runOrQueue } from '../lib/sync';
import {
  knownCompleted,
  markCompleted,
  markUncompleted,
  resetProgress,
  subscribeCompletion,
  subscribeProgressReset,
  withKnownProgress,
} from '../lib/episodeActions';
import AdStatus from './AdStatus';
import { useBackDismiss } from '../lib/useBackDismiss';
import { rememberScrollAnchor, scrollAnchorProps } from '../lib/scrollRestore';
import {
  CheckIcon,
  DownloadIcon,
  GridIcon,
  MoreIcon,
  PauseIcon,
  PlayIcon,
  RestartIcon,
  StarIcon,
  TrashIcon,
} from './icons';

interface Props {
  episode: Episode;
  /** Hide the podcast name (e.g. on the podcast's own page). */
  hidePodcast?: boolean;
  /** Called after a save/unsave so list pages can refresh their cache. */
  onChanged?: () => void;
  /** The list this row belongs to; previous/next in the player walk it. */
  queue?: PlayQueue;
}

const LONG_PRESS_MS = 500;

export default function EpisodeRow({ episode, hidePodcast, onChanged, queue }: Props) {
  const account = useActiveAccount();
  const player = usePlayer();
  const navigate = useNavigate();
  const [saved, setSaved] = useState(episode.saved);
  const [completed, setCompleted] = useState(() => knownCompleted(account.id, episode));
  const [localDownload, setLocalDownload] = useState(false);
  const [progress, setProgress] = useState<number | undefined>(undefined);
  const [downloading, setDownloading] = useState(false);
  const [localSeconds, setLocalSeconds] = useState<number | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);
  const { openWithHistory: openSheet, close: closeSheet } = useBackDismiss(sheetOpen, setSheetOpen);

  useEffect(() => setSaved(episode.saved), [episode.saved]);
  useEffect(
    () => setCompleted(knownCompleted(account.id, episode)),
    [account.id, episode.episodeid, episode.completed],
  );
  // Played elsewhere while this row stays mounted, e.g. finished in the full
  // player, which overlays the list rather than replacing it.
  useEffect(
    () =>
      subscribeCompletion((accountId, episodeId, done) => {
        if (accountId === account.id && episodeId === episode.episodeid) setCompleted(done);
      }),
    [account.id, episode.episodeid],
  );

  // Progress reset here or on another row of the same episode: drop what was
  // read; the bump re-renders even when the local position was already 0.
  const [, bumpReset] = useReducer((n: number) => n + 1, 0);
  useEffect(
    () =>
      subscribeProgressReset((accountId, episodeId) => {
        if (accountId !== account.id || episodeId !== episode.episodeid) return;
        setLocalSeconds(0);
        bumpReset();
      }),
    [account.id, episode.episodeid],
  );

  // Track local download presence + in-flight progress.
  useEffect(() => {
    let cancelled = false;
    const check = () => {
      getDownload(account.id, episode.episodeid).then((d) => {
        if (!cancelled) setLocalDownload(Boolean(d));
      });
      const p = getDownloadProgress(episode.episodeid);
      if (!cancelled) {
        setDownloading(Boolean(p));
        setProgress(p?.fraction);
      }
    };
    check();
    const unsub = subscribeDownloads(check);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [account.id, episode.episodeid]);

  const isCurrent = player.episode?.episodeid === episode.episodeid;

  // Local resume position beats server listenduration when fresher. Re-read
  // when playback moves on to another episode so the row keeps the progress
  // just made instead of what it had when it mounted.
  useEffect(() => {
    getLocalPosition(account.id, episode.episodeid).then((p) => {
      if (p) setLocalSeconds(p.seconds);
    });
  }, [account.id, episode.episodeid, isCurrent]);
  const isPlaying = isCurrent && player.playing;

  const listened = isCurrent
    ? player.position
    : Math.max(localSeconds ?? 0, withKnownProgress(account.id, episode).listenduration ?? 0);
  // The loaded file's length beats the feed's (ad insertion makes them differ),
  // so the playing row agrees with the player bar.
  const total = (isCurrent && player.duration) || episode.episodeduration || 0;
  // A completed episode shows a full bar — that's its "played" indicator.
  const fraction = completed ? 1 : total > 0 ? Math.min(1, listened / total) : 0;
  const started = listened > 5 && !completed;

  // Long-press (iOS) / contextmenu (Android, desktop right-click) opens the
  // action sheet; the flag stops the release from also firing the row click.
  const pressTimerRef = useRef<number | null>(null);
  const pressStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressFiredRef = useRef(false);

  const clearPressTimer = () => {
    if (pressTimerRef.current != null) {
      window.clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    longPressFiredRef.current = false;
    pressStartRef.current = { x: e.clientX, y: e.clientY };
    clearPressTimer();
    pressTimerRef.current = window.setTimeout(() => {
      longPressFiredRef.current = true;
      openSheet();
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const start = pressStartRef.current;
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) clearPressTimer();
  };

  const guardLongPress = (): boolean => {
    if (longPressFiredRef.current) {
      longPressFiredRef.current = false;
      return true;
    }
    return false;
  };

  const onPlay = () => {
    if (guardLongPress()) return;
    // Resuming from a list adopts it, so next/previous follow this list.
    if (isPlaying) player.toggle();
    else void player.play(episode, undefined, queue);
  };

  const openDetail = () => {
    if (guardLongPress()) return;
    // Prime the cache so the detail page renders offline / on hard refresh.
    void cacheSet(account.id, `episode:${episode.episodeid}`, episode);
    // Back lands on this row, even if the list loads in late.
    rememberScrollAnchor(rowRef.current);
    navigate(`/episodes/${episode.episodeid}`, { state: { episode } });
  };

  const onToggleSave = useCallback(() => {
    const next = !saved;
    setSaved(next);
    void runOrQueue(
      account,
      next
        ? { kind: 'save_episode', episodeId: episode.episodeid }
        : { kind: 'unsave_episode', episodeId: episode.episodeid },
      () =>
        next ? starEpisode(account, episode.episodeid) : unsaveEpisode(account, episode.episodeid),
    ).then(() => onChanged?.());
  }, [account, episode.episodeid, saved, onChanged]);

  const onDownload = () => {
    if (localDownload) {
      void removeDownloadedEpisode(account, episode.episodeid);
    } else {
      // The live star: a just-starred episode must download the server's copy.
      void downloadEpisode(account, { ...episode, saved }).catch((e) => {
        console.error('Download failed', e);
        alert(`Download failed: ${(e as Error).message}`);
      });
    }
  };

  const onToggleCompleted = () => {
    const next = !completed;
    setCompleted(next);
    void (next ? markCompleted(account, episode) : markUncompleted(account, episode)).then(() =>
      onChanged?.(),
    );
  };

  const onResetProgress = () => {
    void resetProgress(account, episode).then(() => onChanged?.());
  };

  const sheetAction = (fn: () => void) => () => {
    fn();
    closeSheet();
  };

  return (
    <>
      <div
        ref={rowRef}
        className="episode-row"
        // The list's name too: an episode can be in two lists on one page.
        {...scrollAnchorProps(`${queue?.source ?? ''}#${episode.episodeid}`)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={clearPressTimer}
        onPointerLeave={clearPressTimer}
        onPointerCancel={clearPressTimer}
        onContextMenu={(e) => {
          e.preventDefault();
          longPressFiredRef.current = true;
          if (!sheetOpen) openSheet();
        }}
      >
        {episode.episodeartwork ? (
          <img className="artwork" src={episode.episodeartwork} alt="" onClick={openDetail} loading="lazy" />
        ) : (
          <div className="artwork" onClick={openDetail} />
        )}
        <div className="episode-main" onClick={openDetail}>
          <div className={`episode-title${completed ? ' played' : ''}`}>
            {episode.episodetitle}
          </div>
          <div className="episode-meta">
            {!hidePodcast && episode.podcastname && <span>{episode.podcastname}</span>}
            <span>{formatDate(episode.episodepubdate)}</span>
            <span>
              {started
                ? `${formatDuration(Math.max(0, total - listened))} left`
                : formatDuration(total)}
            </span>
            {saved && <StarIcon filled className="meta-star" />}
            {saved && <AdStatus account={account} episode={episode} compact />}
            {downloading && (
              <span className="pill">
                {progress !== undefined ? `${Math.round(progress * 100)}%` : 'downloading…'}
              </span>
            )}
          </div>
          {(started || completed) && total > 0 && (
            <div className="progress-track">
              <div className="progress-fill" style={{ width: `${fraction * 100}%` }} />
            </div>
          )}
          {episode.episodedescription && (
            <div className="episode-meta" style={{ marginTop: 4 }}>
              <span
                style={{
                  display: '-webkit-box',
                  WebkitLineClamp: 1,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {stripHtml(episode.episodedescription)}
              </span>
            </div>
          )}
        </div>
        <div className="episode-actions">
          <button
            className="icon-btn"
            onClick={() => {
              if (!guardLongPress()) openSheet();
            }}
            title="More"
          >
            <MoreIcon />
          </button>
          <button
            className={`icon-btn${localDownload ? ' active' : ''}`}
            onClick={() => {
              if (guardLongPress()) return;
              // Downloaded: the check is a status; removal lives in the
              // sheet behind an explicit label, never one accidental tap.
              if (localDownload) openSheet();
              else onDownload();
            }}
            disabled={downloading}
            title={localDownload ? 'Downloaded' : 'Download episode'}
          >
            {downloading ? <span className="spinner" /> : localDownload ? <CheckIcon /> : <DownloadIcon />}
          </button>
          <button className="icon-btn" onClick={onPlay} title={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? <PauseIcon /> : <PlayIcon />}
          </button>
        </div>
      </div>

      {sheetOpen && (
        <div className="sheet-backdrop" onClick={() => closeSheet()}>
          <div className="action-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-title">{episode.episodetitle}</div>
            <button onClick={sheetAction(onPlay)}>
              {isPlaying ? <PauseIcon /> : <PlayIcon />}
              {isPlaying ? 'Pause' : started ? 'Resume' : 'Play'}
            </button>
            <button onClick={sheetAction(onToggleCompleted)}>
              <CheckIcon />
              {completed ? 'Mark unplayed' : 'Mark played'}
            </button>
            {(started || completed) && (
              <button onClick={sheetAction(onResetProgress)}>
                <RestartIcon />
                Reset progress
              </button>
            )}
            <button onClick={sheetAction(onToggleSave)}>
              <StarIcon filled={saved} />
              {saved ? 'Unsave' : 'Save'}
            </button>
            <button onClick={sheetAction(onDownload)} disabled={downloading}>
              {localDownload ? <TrashIcon /> : <DownloadIcon />}
              {downloading
                ? 'Downloading…'
                : localDownload
                  ? 'Remove download'
                  : 'Download for offline'}
            </button>
            {episode.podcastid != null && (
              <button onClick={() => closeSheet(() => navigate(`/podcasts/${episode.podcastid}`))}>
                <GridIcon />
                Go to podcast
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
