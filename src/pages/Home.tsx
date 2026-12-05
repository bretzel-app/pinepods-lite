import { useEffect, useMemo, useReducer, useState } from 'react';
import { useActiveAccount } from '../lib/accounts';
import { getRecentEpisodes, getUserHistory } from '../lib/api';
import { useCached } from '../lib/useCached';
import { buildContinueListening, isEffectivelyFinished } from '../lib/continueListening';
import { subscribeCompletion, subscribeProgressReset } from '../lib/episodeActions';
import type { Episode } from '../lib/types';
import EpisodeRow from '../components/EpisodeRow';

export default function Home() {
  const account = useActiveAccount();

  const history = useCached(account.id, 'history', () => getUserHistory(account, 30));
  const recent = useCached(account.id, 'recent-episodes', async () => {
    const { episodes } = await getRecentEpisodes(account, 50);
    return episodes;
  });

  // Rebuild when an episode is reset or marked played/unplayed here: the
  // history it was built from predates that.
  const [progressVersion, bumpProgress] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const unsubReset = subscribeProgressReset((accountId) => {
      if (accountId === account.id) bumpProgress();
    });
    const unsubCompletion = subscribeCompletion((accountId) => {
      if (accountId === account.id) bumpProgress();
    });
    return () => {
      unsubReset();
      unsubCompletion();
    };
  }, [account.id]);

  // Server history merged with local (offline) progress, finished ones dropped.
  const [inProgress, setInProgress] = useState<Episode[]>([]);
  useEffect(() => {
    let cancelled = false;
    buildContinueListening(account, history.data ?? []).then((list) => {
      if (!cancelled) setInProgress(list);
    });
    return () => {
      cancelled = true;
    };
  }, [account, history.data, progressVersion]);

  // Home is a "what's next" feed: finished episodes have no business here.
  // (Podcast pages keep the All/Unplayed toggle for browsing back-catalog.)
  const latest = useMemo(
    () =>
      (recent.data ?? []).filter(
        (e) => !isEffectivelyFinished(e, e.listenduration ?? 0, e.episodeduration || 0),
      ),
    [recent.data],
  );
  const continueQueue = useMemo(
    () => ({ source: 'Continue listening', episodes: inProgress }),
    [inProgress],
  );
  const latestQueue = useMemo(() => ({ source: 'Latest episodes', episodes: latest }), [latest]);

  return (
    <div>
      <h1 className="page-title">
        Home
        {recent.refreshing && <span className="spinner" />}
      </h1>

      {inProgress.length > 0 && (
        <section className="continue-listening">
          <h2 style={{ fontSize: 15, margin: '4px 0' }}>Continue listening</h2>
          {inProgress.map((e) => (
            <EpisodeRow key={`h${e.episodeid}`} episode={e} queue={continueQueue} />
          ))}
        </section>
      )}

      <h2 style={{ fontSize: 15, margin: inProgress.length > 0 ? '18px 0 4px' : '4px 0' }}>
        Latest episodes
      </h2>

      {recent.loading && !recent.data && (
        <div className="notice">Loading your feed…</div>
      )}
      {recent.error && !recent.data && (
        <div className="error-box">Couldn't load episodes: {recent.error.message}</div>
      )}
      {latest.map((e) => (
        <EpisodeRow key={e.episodeid} episode={e} queue={latestQueue} />
      ))}
      {recent.data?.length === 0 && (
        <div className="notice">
          No episodes yet — subscribe to some podcasts from the Search tab.
        </div>
      )}
    </div>
  );
}
