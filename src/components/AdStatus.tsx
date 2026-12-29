import { useEffect, useState } from 'react';
import type { Account, DownloadEntry, Episode } from '../lib/types';
import { adInfoKey, refreshAdInfo } from '../lib/adInfo';
import { adSearchLabel, adStatus, adStatusLabel } from '../lib/adSkips';
import { requestAdDetection } from '../lib/api';
import { getDownload } from '../lib/db';
import { subscribeDownloads } from '../lib/downloads';
import { resolveSource } from '../player/resume';
import { useCached } from '../lib/useCached';

interface Props {
  account: Account;
  episode: Episode;
  localDownload?: DownloadEntry;
  compact: boolean;
}

/** Transcription / ad detection status of a starred episode, with a button to search for ads
 * outside lists. Parents render it only when saved. */
export default function AdStatus({ account, episode, localDownload, compact }: Props) {
  const id = episode.episodeid;
  const info = useCached(account.id, adInfoKey(id), () => refreshAdInfo(account, id));
  const [loaded, setLoaded] = useState<DownloadEntry | undefined>(undefined);
  const [request, setRequest] = useState<{ id: number; state: 'sending' | 'started' | 'failed' } | null>(null);
  useEffect(() => {
    if (localDownload) return;
    let cancelled = false;
    const load = () => {
      void getDownload(account.id, id).then((d) => {
        if (!cancelled) setLoaded(d);
      });
    };
    load();
    const unsub = subscribeDownloads(load);
    return () => {
      cancelled = true;
      unsub();
    };
  }, [account.id, id, localDownload]);
  const download = localDownload ?? loaded;
  const status = adStatus(
    `${account.id}:${id}`,
    { ...episode, saved: true },
    info.data,
    resolveSource(account, episode, download),
    download,
  );
  if (!status) return null;
  const label = <span className={`ad-status ad-status--${status.kind}`}>{adStatusLabel(status, compact)}</span>;
  const searchLabel = compact ? null : adSearchLabel(status);
  if (!searchLabel) return label;

  const state = request?.id === id ? request.state : null;
  if (state === 'started') return <span className="ad-status">Ad search started</span>;
  const onSearch = () => {
    setRequest({ id, state: 'sending' });
    requestAdDetection(account, id, true).then(
      () => setRequest({ id, state: 'started' }),
      () => setRequest({ id, state: 'failed' }),
    );
  };
  return (
    <>
      {state === 'failed' ? (
        <span className="ad-status ad-status--transcription_failed">Couldn't start the ad search</span>
      ) : (
        label
      )}
      <button className="ad-search" onClick={onSearch} disabled={state === 'sending'}>
        {searchLabel}
      </button>
    </>
  );
}
