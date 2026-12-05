import { chromium } from 'playwright';

const APP = 'http://localhost:4173';
const SERVER = 'https://pods.example.com';

const bigPodcast = Array.from({ length: 450 }, (_, i) => ({
  podcastid: 99,
  podcastname: 'Long Cast',
  episodetitle: `Long Ep ${String(450 - i).padStart(3, '0')}`,
  episodepubdate: new Date(Date.UTC(2026, 0, 1) - i * 86400000).toISOString(),
  episodedescription: i === 440 ? 'An old one about narwhals' : 'Filler',
  episodeartwork: '',
  episodeurl: `${SERVER}/audio/long-${i}.mp3`,
  episodeduration: 600,
  listenduration: null,
  episodeid: 5000 + i,
  completed: false,
  saved: false,
  queued: false,
  downloaded: false,
  is_youtube: false,
  is_video: false,
}));
const bigPodcastOffsets = [];

const episodes = [
  {
    podcastid: 1,
    podcastname: 'Test Cast',
    episodetitle: 'Episode One',
    episodepubdate: '2026-08-20T10:00:00',
    episodedescription: 'First test episode',
    episodeartwork: '',
    episodeurl: `${SERVER}/audio/1.mp3`,
    episodeduration: 1800,
    listenduration: 300,
    episodeid: 101,
    completed: false,
    saved: false,
    queued: false,
    downloaded: false,
    is_youtube: false,
    is_video: false,
  },
  {
    podcastid: 1,
    podcastname: 'Test Cast',
    episodetitle: 'Episode Two',
    episodepubdate: '2026-08-22T10:00:00',
    episodedescription: 'Second test episode',
    episodeartwork: '',
    episodeurl: `${SERVER}/audio/2.mp3`,
    episodeduration: 2400,
    listenduration: null,
    episodeid: 102,
    completed: false,
    saved: true,
    queued: false,
    downloaded: false,
    is_youtube: false,
    is_video: false,
  },
  {
    podcastid: 1,
    podcastname: 'Test Cast',
    episodetitle: 'Episode Three',
    episodepubdate: '2026-08-23T10:00:00',
    episodedescription: 'Nearly finished episode',
    episodeartwork: '',
    episodeurl: `${SERVER}/audio/3.mp3`,
    episodeduration: 1800,
    listenduration: 1790,
    episodeid: 103,
    completed: false,
    saved: false,
    queued: false,
    downloaded: false,
    is_youtube: false,
    is_video: false,
  },
  {
    podcastid: 1,
    podcastname: 'Test Cast',
    episodetitle: 'Episode Four',
    episodepubdate: '2026-08-21T10:00:00',
    episodedescription: 'Only listened to offline',
    episodeartwork: '',
    episodeurl: `${SERVER}/audio/4.mp3`,
    episodeduration: 2400,
    listenduration: null,
    episodeid: 104,
    completed: false,
    saved: false,
    queued: false,
    downloaded: false,
    is_youtube: false,
    is_video: false,
  },
];

const pods = [
  {
    podcastid: 1,
    podcastname: 'Test Cast',
    artworkurl: '',
    description: 'A test podcast',
    episodecount: 2,
    websiteurl: '',
    feedurl: 'https://feeds.example.com/testcast',
    author: 'Tester',
    categories: {},
    explicit: false,
    podcastindexid: 555,
    is_favorite: false,
    is_video: false,
  },
];

/** 1-second silent PCM WAV, enough for the <audio> element to actually play. */
function tinyWav() {
  const sampleRate = 8000;
  const n = sampleRate;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  return buf;
}

async function main() {
  // The pinned browser build may differ from this Playwright version's; fall
  // back to the environment's chromium binary when the default is missing.
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium',
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  const errors = [];
  let completedCalls = 0;
  let uncompletedCalls = 0;
  const progressUpdates = [];
  let sweepCompleted103 = false;
  const kidPods = [];
  const kidPositions = [];
  const kidSaves = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });

  // ---- mock the PinePods API ----
  await context.route(`${SERVER}/**`, async (route) => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    const json = (body) => route.fulfill({ json: body });
    if (p === '/api/data/get_key') {
      const auth = route.request().headers()['authorization'] ?? '';
      const user = Buffer.from(auth.replace('Basic ', ''), 'base64').toString().split(':')[0];
      const userId = user === 'kid' ? 8 : 7;
      return json({
        status: 'success',
        retrieved_key: `k${userId}`,
        user_id: userId,
        mfa_required: false,
      });
    }
    if (p.startsWith('/api/data/user_details_id/'))
      return p.endsWith('/8')
        ? json({ UserID: 8, Fullname: 'Kid Tester', Username: 'kid', Email: 'k@x.y' })
        : json({ UserID: 7, Fullname: 'Fred Tester', Username: 'fred', Email: 'f@x.y' });
    if (p.startsWith('/api/data/return_pods/'))
      return json({ pods: p.endsWith('/8') ? kidPods : pods });
    if (p.startsWith('/api/data/return_episodes/')) return json({ episodes, total: 2 });
    if (p.startsWith('/api/data/user_history/'))
      // History: the in-progress one and the nearly-finished one (should be
      // filtered from Continue listening). Episode Four is deliberately absent.
      return json({
        data: [
          { ...episodes[0], listendate: '2026-08-24T10:00:00' },
          { ...episodes[2], listendate: '2026-08-23T10:00:00' },
        ],
        total: 2,
      });
    if (p.startsWith('/api/data/saved_episode_list/'))
      return json({ saved_episodes: [{ ...episodes[1], downloaded: true }], total: 1 });
    if (p === '/api/data/podcast_episodes') {
      // A long-running show, paged by the server.
      if (url.searchParams.get('podcast_id') === '99') {
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        bigPodcastOffsets.push(offset);
        return json({ episodes: bigPodcast.slice(offset, offset + limit), total: bigPodcast.length });
      }
      // The kid's copy of the feed: same episodes, different ids, no history.
      if (url.searchParams.get('user_id') === '8')
        return json({
          episodes: episodes.map((e) => ({
            ...e,
            episodeid: e.episodeid + 1000,
            listenduration: null,
            completed: false,
            saved: false,
          })),
          total: episodes.length,
        });
      return json({
        episodes: episodes.map((e) => ({
          ...e,
          Episodetitle: e.episodetitle,
          episodetitle: undefined,
        })),
        total: episodes.length,
      });
    }
    if (p === '/api/data/search_data') {
      const body = route.request().postDataJSON();
      if (body.user_id !== 7) throw new Error(`search_data sent user_id ${body.user_id}`);
      const term = body.search_term.toLowerCase();
      const data = episodes.filter((e) => e.episodetitle.toLowerCase().includes(term));
      return json({ data, total: data.length });
    }
    if (p === '/api/data/proxy_search')
      return json({
        status: 'true',
        feeds: [
          {
            id: 999,
            title: 'Found Cast',
            url: 'https://feeds.example.com/found',
            originalUrl: 'https://feeds.example.com/found',
            link: 'https://found.example.com',
            description: 'A found podcast',
            author: 'Author X',
            ownerName: 'Author X',
            image: '',
            artwork: '',
            lastUpdateTime: 0,
            categories: {},
            explicit: false,
            episodeCount: 42,
          },
        ],
      });
    if (p.startsWith('/audio/'))
      return route.fulfill({ body: tinyWav(), contentType: 'audio/wav' });
    if (p === '/api/data/fetch_podcast_feed')
      return json({
        episodes: [
          {
            title: 'Found Ep',
            description: 'A found episode',
            pub_date: '2026-08-01T00:00:00Z',
            enclosure_url: `${SERVER}/audio/found.mp3`,
            enclosure_length: '123',
            artwork: '',
            content: null,
            duration: 600,
            guid: 'found-guid-1',
            is_video: false,
          },
        ],
      });
    if (p === '/api/data/fetch_podcasting_2_data')
      return json({
        chapters: [],
        transcripts: [
          { url: `${SERVER}/transcripts/ep1.srt`, mime_type: 'application/srt', language: 'en', rel: null },
        ],
        people: [],
      });
    if (p === '/api/data/fetch_transcript')
      return json({
        success: true,
        content:
          '1\n00:00:10,000 --> 00:00:14,000\nHello transcript world\n\n2\n00:00:14,000 --> 00:00:20,000\nSecond line here\n',
      });
    if (p === '/api/data/episode_transcript')
      return json({ transcript: { status: 'complete', segments: '[]' } });
    if (p === '/api/data/episode_skip_segments')
      return json({
        segments: [
          { kind: 'ad', start_time: 100, end_time: 160, status: 'active' },
          { kind: 'ad-scan', start_time: 0, end_time: 0, status: null },
        ],
        ad_audio: { analyzed: { fingerprint: 'fp1' }, download: 'match' },
      });
    if (p === '/api/data/get_episode_metadata') {
      const body = route.request().postDataJSON();
      const ep = episodes.find((e) => e.episodeid === body.episode_id);
      if (!ep) return route.fulfill({ status: 404, json: {} });
      // Simulates "finished on another device" for the sweep test.
      const completed = ep.episodeid === 103 && sweepCompleted103 ? true : ep.completed;
      return json({ episode: { ...ep, completed } });
    }
    if (p === '/api/data/save_episode' || p === '/api/data/remove_saved_episode') {
      const body = route.request().postDataJSON();
      if (p === '/api/data/save_episode' && body.user_id === 8) kidSaves.push(body.episode_id);
      return json({ detail: 'ok' });
    }
    if (p === '/api/data/mark_episode_completed') {
      completedCalls++;
      return json({ detail: 'ok' });
    }
    if (p === '/api/data/mark_episode_uncompleted') {
      uncompletedCalls++;
      return json({ detail: 'ok' });
    }
    if (p === '/api/data/progress') {
      progressUpdates.push(...route.request().postDataJSON().updates);
      return json({ results: [] });
    }
    if (p === '/api/data/record_listen_duration') {
      const body = route.request().postDataJSON();
      if (body.user_id === 8) kidPositions.push([body.episode_id, body.listen_duration]);
      return json({ detail: 'ok' });
    }
    if (p === '/api/data/add_podcast') {
      const body = route.request().postDataJSON();
      if (body.podcast_values.user_id === 8)
        kidPods.push({ ...pods[0], podcastid: 2, feedurl: body.podcast_values.pod_feed_url });
      return json({ success: true, podcast_id: 2, first_episode_id: 1101 });
    }
    if (p.startsWith('/api/data/verify_key')) return json({ status: 'success' });
    console.log('UNMOCKED:', p);
    return route.fulfill({ status: 404, json: { error: 'unmocked ' + p } });
  });

  // ---- login ----
  await page.goto(APP);
  await page.waitForSelector('.login-card');
  await page.fill('#server', SERVER);
  await page.fill('#username', 'fred');
  await page.fill('#password', 'pw');
  await page.click('button[type=submit]');
  await page.waitForSelector('.page-title');
  // Fresh profile: no cache yet, so wait for the first feed fetch to render.
  await page.waitForFunction(() => document.body.textContent.includes('Episode One'));
  await page.waitForSelector('.continue-listening');
  const contText = await page.textContent('.continue-listening');
  if (!contText.includes('Episode One')) throw new Error('Continue listening missing Episode One');
  if (contText.includes('Episode Three'))
    throw new Error('Nearly-finished episode not filtered from Continue listening');
  console.log('PASS login + home feed + finished-episode filter');

  // ---- Home always hides effectively-finished episodes ----
  const homeContent = await page.textContent('.content');
  if (homeContent.includes('Episode Three'))
    throw new Error('Nearly-finished episode not filtered from latest episodes');
  console.log('PASS finished episodes hidden from home feed');

  // ---- offline-only progress shows in Continue listening ----
  // Simulate listening done offline: a local position for an episode the
  // server history doesn't know about (Episode Four).
  await page.evaluate(async () => {
    const accountId = localStorage.getItem('pinepods.activeAccountId');
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('pinepods-offline');
      req.onsuccess = () => {
        const tx = req.result.transaction('positions', 'readwrite');
        tx.objectStore('positions').put({
          key: `${accountId}:104`,
          accountId,
          episodeId: 104,
          seconds: 500,
          duration: 2400,
          updatedAt: Date.now(),
          synced: false,
        });
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
  // Leave and re-enter Home so the list rebuilds.
  await page.click('nav.sidebar a[href="/saved"]');
  await page.click('nav.sidebar a[href="/"]');
  await page.waitForFunction(
    () => document.querySelector('.continue-listening')?.textContent.includes('Episode Four'),
    null,
    { timeout: 10000 },
  );
  console.log('PASS offline progress merged into Continue listening');

  // ---- podcasts page + detail (capitalized keys path) ----
  await page.click('nav.sidebar a[href="/podcasts"]');
  await page.waitForSelector('.pod-card');
  await page.click('.pod-card');
  await page.waitForSelector('.pod-header');
  await page.waitForFunction(() => document.body.textContent.includes('Episode One'), null, {
    timeout: 10000,
  });
  console.log('PASS podcast detail with key normalization');

  // ---- hide-played filter (same rule as Continue listening) ----
  await page.click('.segmented button:has-text("Unplayed")');
  await page.waitForFunction(
    () => !document.querySelector('.content').textContent.includes('Episode Three'),
  );
  const filterNote = await page.textContent('.content');
  if (!filterNote.includes('1 played episode hidden'))
    throw new Error('Hidden-count notice missing');
  if (!filterNote.includes('Episode One')) throw new Error('In-progress episode wrongly hidden');
  await page.click('.segmented button:has-text("All")');
  await page.waitForFunction(
    () => document.querySelector('.content').textContent.includes('Episode Three'),
  );
  console.log('PASS unplayed filter on podcast page');

  // ---- in-podcast episode search (title + description, accent-insensitive) ----
  await page.fill('.episode-search', 'SECOND tést');
  await page.waitForFunction(
    () => !document.querySelector('.content').textContent.includes('Episode One'),
  );
  if (!(await page.textContent('.content')).includes('Episode Two'))
    throw new Error('Episode search missed a description match');
  await page.fill('.episode-search', 'nothing like this');
  await page.waitForFunction(() =>
    document.querySelector('.content').textContent.includes('No episodes match'),
  );
  await page.fill('.episode-search', '');
  await page.waitForFunction(
    () => document.querySelector('.content').textContent.includes('Episode Three'),
  );
  console.log('PASS episode search on podcast page');

  // ---- long podcast: every page is fetched, rendered in chunks, all searchable ----
  await page.evaluate(() => {
    history.pushState({}, '', '/podcasts/99');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.waitForSelector('.show-more', { timeout: 10000 });
  if ((await page.locator('.content .episode-row').count()) !== 200)
    throw new Error('Long podcast should render the first 200 episodes');
  if (!(await page.textContent('.show-more')).includes('250 left'))
    throw new Error('Show more count wrong');
  if ([...bigPodcastOffsets].sort((a, b) => a - b).join() !== '0,200,400')
    throw new Error(`Unexpected page offsets: ${bigPodcastOffsets}`);
  await page.fill('.episode-search', 'narwhals');
  await page.waitForFunction(
    () => document.querySelectorAll('.content .episode-row').length === 1,
  );
  if (!(await page.textContent('.content')).includes('Long Ep 010'))
    throw new Error('Search missed an episode from the last page');
  await page.fill('.episode-search', '');
  await page.click('.show-more');
  await page.waitForFunction(
    () => document.querySelectorAll('.content .episode-row').length === 400,
  );
  console.log('PASS long podcast paging, chunked list, full search');

  // ---- Back from an episode returns to the row that was tapped ----
  // The list re-mounts empty and fills from the cache, so the browser's own
  // restoration would land at the top.
  const tapped = page.locator('.episode-row', { hasText: 'Long Ep 300' });
  await tapped.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -120));
  const topBefore = await tapped.evaluate((el) => el.getBoundingClientRect().top);
  await tapped.locator('.episode-main').click();
  await page.waitForFunction(() => location.pathname === '/episodes/5150');
  if ((await page.evaluate(() => window.scrollY)) !== 0)
    throw new Error('Episode page did not open at the top');
  await page.goBack();
  await page.waitForFunction(
    (top) => {
      const row = [...document.querySelectorAll('.episode-row')].find((r) =>
        r.textContent.includes('Long Ep 300'),
      );
      return row && Math.abs(row.getBoundingClientRect().top - top) < 2;
    },
    topBefore,
    { timeout: 5000 },
  );
  console.log('PASS back from an episode restores the list at the tapped row');

  // ---- search + subscribe ----
  await page.click('nav.sidebar a[href="/search"]');
  await page.fill('input[type=search]', 'found');
  await page.click('.searchbar button');
  await page.waitForSelector('.episode-row');
  const sr = await page.textContent('body');
  if (!sr.includes('Found Cast')) throw new Error('Search results missing');
  console.log('PASS search');

  // ---- feed preview: open a search result, see and play its episodes ----
  await page
    .locator('.episode-row', { hasText: 'Found Cast' })
    .locator('.episode-main')
    .click();
  await page.waitForFunction(() => location.pathname === '/preview');
  await page.waitForFunction(() => document.body.textContent.includes('Found Ep'));
  await page
    .locator('.episode-row', { hasText: 'Found Ep' })
    .locator('button[title="Play"]')
    .click();
  await page.waitForSelector('.player-bar');
  const previewBar = await page.textContent('.player-bar');
  if (!previewBar.includes('Found Ep')) throw new Error('Preview episode not playing');
  console.log('PASS podcast preview with playable episodes');

  // ---- subscribe from the preview lands on the real podcast page ----
  await page.click('.pod-header .btn');
  await page.waitForFunction(() => location.pathname === '/podcasts/2', null, { timeout: 15000 });
  await page.waitForFunction(() => document.body.textContent.includes('Episode One'));
  console.log('PASS subscribe from preview');

  // ---- search state survives navigating away and back ----
  await page.click('nav.sidebar a[href="/search"]');
  // Wait on the input itself — 'Found Cast' also shows in the player bar,
  // which would match before the async state restore completes.
  await page.waitForFunction(
    () => document.querySelector('input[type=search]')?.value === 'found',
    null,
    { timeout: 10000 },
  );
  await page.waitForFunction(
    () => document.querySelector('.content')?.textContent.includes('Found Cast'),
    null,
    { timeout: 10000 },
  );
  const btnText = await page.textContent('.searchbar button');
  if (!btnText.includes('Search')) throw new Error('Search button has no label');
  console.log('PASS search state restored after navigation');

  // ---- search episodes across subscriptions (server-side) ----
  await page.click('.search-scope button:has-text("My podcasts")');
  await page.fill('input[type=search]', 'two');
  await page.click('.searchbar button');
  await page.waitForFunction(() =>
    document.querySelector('.content')?.textContent.includes('Episode Two'),
  );
  const mine = await page.textContent('.content');
  if (mine.includes('Episode One')) throw new Error('Subscribed search returned a non-match');
  if (mine.includes("Couldn't reach the server"))
    throw new Error('Subscribed search fell back to local while online');
  await page.click('.search-scope button:has-text("Directory")');
  await page.waitForFunction(
    () => document.querySelector('input[type=search]')?.value === 'found',
  );
  console.log('PASS search episodes in my podcasts');

  // ---- saved page ----
  await page.click('nav.sidebar a[href="/saved"]');
  await page.waitForFunction(() => document.body.textContent.includes('Episode Two'));
  console.log('PASS saved list');
  await page.waitForFunction(() => document.querySelector('.ad-status')?.textContent === '1 ads skipped');
  console.log('PASS ad status on saved episode');

  // ---- action sheet: save + mark played/unplayed from the list ----
  await page.click('nav.sidebar a[href="/"]');
  await page.waitForSelector('.episode-row');
  await page.click('.episode-row button[title="More"]');
  await page.waitForSelector('.action-sheet');
  // The browser/system back button closes the sheet, not the page.
  const sheetPath = await page.evaluate(() => location.pathname);
  await page.goBack();
  await page.waitForSelector('.action-sheet', { state: 'detached' });
  if ((await page.evaluate(() => location.pathname)) !== sheetPath)
    throw new Error('Back navigated away instead of closing the sheet');
  console.log('PASS back button closes action sheet');

  await page.click('.episode-row button[title="More"]');
  await page.waitForSelector('.action-sheet');
  await page.click('.action-sheet button:has-text("Save")');
  await page.waitForSelector('.action-sheet', { state: 'detached' });
  console.log('PASS favorite toggle via action sheet');

  await page.click('.episode-row button[title="More"]');
  await page.click('.action-sheet button:has-text("Mark played")');
  // Full progress bar is the played indicator now.
  await page.waitForFunction(
    () => document.querySelector('.episode-row .progress-fill')?.style.width === '100%',
  );
  if (completedCalls < 1) throw new Error('mark_episode_completed not called from sheet');
  await page.click('.episode-row button[title="More"]');
  await page.click('.action-sheet button:has-text("Mark unplayed")');
  await page.waitForSelector('.action-sheet', { state: 'detached' });
  console.log('PASS mark played/unplayed via action sheet');

  // ---- reset progress: the server still says 300s, the rows show none ----
  if (!(await page.locator('.episode-row', { hasText: 'Episode One' }).first().textContent()).includes('left'))
    throw new Error('Episode One should start with progress');
  await page
    .locator('.continue-listening .episode-row', { hasText: 'Episode One' })
    .locator('button[title="More"]')
    .click();
  await page.click('.action-sheet button:has-text("Reset progress")');
  await page.waitForSelector('.action-sheet', { state: 'detached' });
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.episode-row')]
      .filter((r) => r.textContent.includes('Episode One'))
      .every((r) => !r.querySelector('.progress-track') && !r.textContent.includes('left')),
  );
  if (!progressUpdates.some((u) => u.episode_id === 101 && u.position === 0))
    throw new Error('Reset progress did not send position 0');
  // Nothing left to continue: it leaves Continue listening, though the server still says 300s.
  await page.waitForFunction(
    () => !document.querySelector('.continue-listening')?.textContent.includes('Episode One'),
  );
  console.log('PASS reset progress via action sheet');

  // ---- episode detail page (row click navigates) ----
  await page
    .locator('.episode-row', { hasText: 'Episode One' })
    .first()
    .locator('.episode-main')
    .click();
  await page.waitForFunction(() => location.pathname.startsWith('/episodes/'));
  await page.waitForFunction(() => document.body.textContent.includes('Description'));
  const detailBody = await page.textContent('body');
  if (!detailBody.includes('First test episode')) throw new Error('Detail missing description');
  if (!(await page.textContent('.detail-actions .btn')).includes('Play'))
    throw new Error('A reset episode should offer Play, not Resume');
  if (await page.locator('.detail-actions button', { hasText: 'Reset progress' }).count())
    throw new Error('Reset progress shown with no progress to reset');
  console.log('PASS episode detail page');

  // ---- finish flow: download, play to the end (mock audio is 1s) ----
  // Expect: server told it's completed, local offline copy auto-removed,
  // Mark played button flips to Mark unplayed.
  await page.locator('.detail-actions button', { hasText: 'Download' }).click();
  await page.waitForSelector('.detail-actions button:has-text("Remove download")');
  const completedBeforeFinish = completedCalls;
  await page.click('.detail-actions .btn'); // Play/Resume
  await page.waitForSelector('.detail-actions button:has-text("Mark unplayed")', {
    timeout: 15000,
  });
  await page.waitForSelector('.detail-actions button:has-text("Remove download")', {
    state: 'detached',
  });
  if (completedCalls <= completedBeforeFinish)
    throw new Error('mark_episode_completed was not called on finish');
  console.log('PASS auto-complete + auto-remove download on finish');

  // ---- manual mark unplayed / played toggle ----
  await page.locator('.detail-actions button', { hasText: 'Mark unplayed' }).click();
  await page.waitForSelector('.detail-actions button:has-text("Mark played")');
  if (uncompletedCalls < 1) throw new Error('mark_episode_uncompleted was not called');
  console.log('PASS mark played/unplayed toggle');

  // ---- transcript: load, render timestamped lines, tap to seek ----
  await page.click('button:has-text("Show transcript")');
  await page.waitForFunction(() =>
    document.body.textContent.includes('Hello transcript world'),
  );
  const lineCount = await page.locator('.transcript-line').count();
  if (lineCount !== 2) throw new Error(`Expected 2 transcript lines, got ${lineCount}`);
  const chip = await page.textContent('.transcript-line .transcript-time');
  if (chip.trim() !== '0:10') throw new Error(`Unexpected timestamp chip: ${chip}`);
  await page.locator('.transcript-line').first().click();
  await page.waitForSelector('.player-bar');
  console.log('PASS transcript view with tap-to-seek');

  // ---- play from detail, then full-screen player ----
  await page.click('.detail-actions .btn');
  await page.waitForSelector('.player-bar');
  await page.click('.player-bar .player-info');
  await page.waitForSelector('.full-player');
  const fp = await page.textContent('.full-player');
  if (!fp.includes('Episode One')) throw new Error('Full player missing episode');

  // The browser/system back button closes the player, not the page.
  const fpPath = await page.evaluate(() => location.pathname);
  await page.goBack();
  await page.waitForSelector('.full-player', { state: 'detached' });
  if ((await page.evaluate(() => location.pathname)) !== fpPath)
    throw new Error('Back navigated away instead of closing the player');
  console.log('PASS back button closes full player');
  await page.click('.player-bar .player-info');
  await page.waitForSelector('.full-player');
  // Sleep timer: set 30m, button shows countdown, then cancel.
  await page.click('.full-player button[title="Sleep timer"]');
  await page.click('.sleep-options button:has-text("30m")');
  await page.waitForFunction(() => {
    const b = document.querySelector('.full-player button[title="Sleep timer"]');
    return b && /\d+m/.test(b.textContent);
  });
  await page.click('.full-player button[title="Sleep timer"]');
  // Check-in mode toggle persists.
  await page.check('.sleep-repeat input');
  const repeatStored = await page.evaluate(() => localStorage.getItem('pinepods.sleepRepeat'));
  if (repeatStored !== '1') throw new Error('Check-in mode not persisted');
  await page.uncheck('.sleep-repeat input');
  await page.click('.sleep-options button:has-text("Off")');
  await page.waitForFunction(() => {
    const b = document.querySelector('.full-player button[title="Sleep timer"]');
    return b && !/\d+m/.test(b.textContent);
  });
  console.log('PASS sleep timer set, check-in toggle, cancel');

  // Transcript inside the full player: toggle replaces artwork with lines.
  await page.click('.full-player button[title="Transcript"]');
  await page.waitForFunction(() =>
    document.querySelector('.fp-transcript')?.textContent.includes('Hello transcript world'),
  );
  await page.click('.full-player button[title="Transcript"]');
  await page.waitForSelector('.full-player-art');
  console.log('PASS transcript in full player');

  // Previous/next go by publication date: One (8/20), Four (8/21),
  // Two (8/22), Three (8/23) — not the list order One, Two, Three, Four.
  const prevBtn = '.full-player button[aria-label="Previous episode"]';
  const nextBtn = '.full-player button[aria-label="Next episode"]';
  await page.waitForSelector(`${nextBtn}:not([disabled])`);
  if (!(await page.isDisabled(prevBtn))) throw new Error('First episode should have no previous');
  await page.click(nextBtn);
  await page.waitForFunction(() =>
    document.querySelector('.fp-title')?.textContent.includes('Episode Four'),
  );
  await page.waitForSelector(`${prevBtn}:not([disabled])`);
  await page.click(prevBtn);
  await page.waitForFunction(() =>
    document.querySelector('.fp-title')?.textContent.includes('Episode One'),
  );
  console.log('PASS previous/next episode in full player');

  await page.click('.full-player-top .icon-btn');
  await page.waitForSelector('.full-player', { state: 'detached' });
  console.log('PASS full-screen player');

  // ---- Show details from the full player navigates to episode detail ----
  await page.click('.player-bar .player-info');
  await page.waitForSelector('.full-player');
  await page.click('.fp-notes');
  await page.waitForSelector('.full-player', { state: 'detached' });
  await page.waitForFunction(() => location.pathname === '/episodes/101');
  await page.waitForFunction(() => document.body.textContent.includes('Description'));
  console.log('PASS show notes from full player');

  // ---- last-played restore: reload should cue the episode, paused ----
  await new Promise((r) => setTimeout(r, 500)); // let last-played write settle
  await page.reload();
  await page.waitForSelector('.player-bar', { timeout: 10000 });
  const bar = await page.textContent('.player-bar');
  if (!bar.includes('Episode One')) throw new Error('Last-played episode not restored');
  // The audio element lives off-DOM, so assert paused state via the button.
  const playBtnTitle = await page.getAttribute('.player-bar .play', 'title');
  if (playBtnTitle !== 'Play') throw new Error('Restore must cue paused, ready to play');
  console.log('PASS last-played restore after reload (paused)');

  // ---- startup sweep removes downloads completed on another device ----
  // Inject a local download for Episode Three, verify it lists, then flip
  // its server-side completed flag and reload: the sweep must delete it.
  await page.evaluate(async (ep) => {
    const accountId = localStorage.getItem('pinepods.activeAccountId');
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('pinepods-offline');
      req.onsuccess = () => {
        const tx = req.result.transaction(['downloads', 'downloadBlobs'], 'readwrite');
        const key = `${accountId}:${ep.episodeid}`;
        tx.objectStore('downloads').put({
          key,
          accountId,
          episode: ep,
          mimeType: 'audio/wav',
          size: 3,
          downloadedAt: Date.now(),
        });
        tx.objectStore('downloadBlobs').put({ key, blob: new Blob([new Uint8Array(3)]) });
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, episodes[2]);
  await page.click('nav.sidebar a[href="/downloads"]');
  await page.waitForFunction(() => document.body.textContent.includes('Episode Three'));
  sweepCompleted103 = true;
  await page.reload();
  await page.waitForSelector('.page-title');
  await page.waitForFunction(() => !document.body.textContent.includes('Episode Three'), null, {
    timeout: 15000,
  });
  console.log('PASS startup sweep of completed downloads');

  // ---- accounts page: add a second account and switch ----
  await page.click('nav.sidebar a[href="/accounts"]');
  await page.waitForSelector('.account-row');
  const acct = await page.textContent('body');
  if (!acct.includes('Fred Tester')) throw new Error('Account name missing');
  console.log('PASS accounts page');

  // ---- opt-in autoplay: an ending episode rolls into the next in the list ----
  await page.click('.autoplay-toggle button:has-text("On")');
  if ((await page.evaluate(() => localStorage.getItem('pinepods.autoplayNext'))) !== '1')
    throw new Error('Autoplay setting not persisted');
  await page.evaluate(() => {
    history.pushState({}, '', '/podcasts/1');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.click('.episode-row:has-text("Episode Four") button[title="Play"]');
  await page.waitForFunction(
    () => document.querySelector('.player-bar .title')?.textContent === 'Episode Two',
    null,
    { timeout: 15000 },
  );
  // The list stayed mounted while Four finished: its row shows it played
  // without a reload.
  await page.waitForSelector('.episode-row:has-text("Episode Four") .episode-title.played');
  await page.click('nav.sidebar a[href="/accounts"]');
  await page.click('.autoplay-toggle button:has-text("Off")');
  console.log('PASS autoplay next episode when enabled');

  // ---- previous/next follow the list an episode was played from ----
  // Latest episodes shows One, Two, Four (Three is finished): next after One
  // is the row below, Two — by publication date it would be Four.
  await page.click('nav.sidebar a[href="/"]');
  await page.click('.content > div > .episode-row:has-text("Episode One") button[title="Play"]');
  await page.click('.player-bar .player-info');
  await page.waitForSelector('.full-player button[title="Next: Episode Two"]');
  if (!(await page.textContent('.fp-up-next')).includes('from Latest episodes'))
    throw new Error('Up next should name the list it comes from');
  // The queue survives a reload along with the last-played episode.
  await new Promise((r) => setTimeout(r, 500));
  await page.reload();
  await page.click('.player-bar .player-info');
  await page.waitForSelector('.full-player button[title="Next: Episode Two"]', { timeout: 10000 });
  await page.click('.full-player-top .icon-btn');
  await page.waitForSelector('.full-player', { state: 'detached' });
  console.log('PASS previous/next follow the list played from, restored on reload');
  await page.click('nav.sidebar a[href="/accounts"]');
  await page.waitForSelector('.account-row');

  // ---- Downloads play as a story: per podcast, by publication date ----
  // Downloaded One, then a Long Cast episode, then Four: the page shows
  // Four, Long, One (newest download first). Played from One, next is Four
  // (same podcast, published after) and there is no previous — sorting all
  // downloads by date alone would put the older Long Cast episode before it.
  const seeded = [episodes[0], bigPodcast[0], episodes[3]];
  await page.evaluate(async (eps) => {
    const accountId = localStorage.getItem('pinepods.activeAccountId');
    const blob = await (await fetch(eps[0].episodeurl)).blob();
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('pinepods-offline');
      req.onsuccess = () => {
        const tx = req.result.transaction(['downloads', 'downloadBlobs'], 'readwrite');
        eps.forEach((ep, i) => {
          const key = `${accountId}:${ep.episodeid}`;
          tx.objectStore('downloads').put({
            key,
            accountId,
            episode: ep,
            mimeType: 'audio/wav',
            size: blob.size,
            downloadedAt: Date.now() + i,
          });
          tx.objectStore('downloadBlobs').put({ key, blob });
        });
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, seeded);
  await page.click('nav.sidebar a[href="/downloads"]');
  await page.waitForFunction(() => document.querySelectorAll('.episode-row').length === 3);
  const shown = await page.$$eval('.episode-row .episode-title', (els) =>
    els.map((el) => el.textContent),
  );
  if (shown.join() !== 'Episode Four,Long Ep 450,Episode One')
    throw new Error(`Downloads should list newest download first, got ${shown}`);
  await page.click('.episode-row:has-text("Episode One") button[title="Play"]');
  await page.click('.player-bar .player-info');
  await page.waitForSelector('.full-player button[title="Next: Episode Four"]');
  if (!(await page.isDisabled('.full-player button[aria-label="Previous episode"]')))
    throw new Error('Downloads queue should not jump to another podcast before One');
  await page.click('.full-player-top .icon-btn');
  await page.waitForSelector('.full-player', { state: 'detached' });
  await page.evaluate(async (eps) => {
    const accountId = localStorage.getItem('pinepods.activeAccountId');
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('pinepods-offline');
      req.onsuccess = () => {
        const tx = req.result.transaction(['downloads', 'downloadBlobs'], 'readwrite');
        for (const ep of eps) {
          tx.objectStore('downloads').delete(`${accountId}:${ep.episodeid}`);
          tx.objectStore('downloadBlobs').delete(`${accountId}:${ep.episodeid}`);
        }
        tx.oncomplete = () => resolve(undefined);
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, seeded);
  console.log('PASS downloads play per podcast in publication order');
  await page.click('nav.sidebar a[href="/accounts"]');
  await page.waitForSelector('.account-row');

  // ---- transfer podcasts to a second account ----
  await page.click('.btn:has-text("Add account")');
  await page.waitForSelector('.login-card');
  await page.fill('#server', SERVER);
  await page.fill('#username', 'kid');
  await page.fill('#password', 'pw');
  await page.click('button[type=submit]');
  await page.waitForSelector('.page-title');
  // Switch back to the source account.
  await page.click('nav.sidebar a[href="/accounts"]');
  await page
    .locator('.account-row', { hasText: 'Fred Tester' })
    .locator('button:has-text("Switch")')
    .click();
  await page.waitForSelector('.account-row:has-text("Fred Tester") .pill:has-text("active")');
  await page.click('button:has-text("Transfer podcasts")');
  await page
    .locator('.account-row', { hasText: 'Test Cast' })
    .locator('input[type=checkbox]')
    .check();
  await page.click('.btn:has-text("Transfer 1 podcast")');
  await page.waitForFunction(() => document.body.textContent.includes('Transfer complete'), null, {
    timeout: 30000,
  });
  const summary = await page.textContent('body');
  if (!summary.includes('2 positions')) throw new Error(`Expected 2 positions copied: ${summary}`);
  if (!kidPositions.some(([id, s]) => id === 1101 && s === 300))
    throw new Error(`Episode One position not copied: ${JSON.stringify(kidPositions)}`);
  if (!kidPositions.some(([id, s]) => id === 1103 && s === 1790))
    throw new Error(`Episode Three position not copied: ${JSON.stringify(kidPositions)}`);
  if (!kidSaves.includes(1102))
    throw new Error(`Saved flag not copied: ${JSON.stringify(kidSaves)}`);
  console.log('PASS transfer subscription + history to second account');
  await page.click('.btn:has-text("Done")');
  await page.waitForSelector('.account-row');

  // ---- wait for SW to install, then go offline and reload ----
  await page.waitForFunction(
    () => navigator.serviceWorker?.controller != null || navigator.serviceWorker?.ready != null,
  );
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.active?.state;
  });
  await new Promise((r) => setTimeout(r, 1500));
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector('.page-title', { timeout: 10000 });
  const offlineBody = await page.textContent('body');
  if (!offlineBody.includes('Offline')) throw new Error('Offline banner missing');
  if (!offlineBody.includes('Fred Tester')) throw new Error('Cached account data missing offline');
  // Navigate to home offline — cached feed must render.
  await page.click('nav.sidebar a[href="/"]');
  await page.waitForFunction(() => document.body.textContent.includes('Episode One'), null, {
    timeout: 10000,
  });
  console.log('PASS offline reload with cached data');

  // ---- subscribed-episode search falls back to the on-device cache ----
  await page.click('nav.sidebar a[href="/search"]');
  await page.click('.search-scope button:has-text("My podcasts")');
  await page.fill('input[type=search]', 'second test');
  await page.click('.searchbar button');
  await page.waitForFunction(() =>
    document.querySelector('.content')?.textContent.includes("Couldn't reach the server"),
  );
  const offlineMine = await page.textContent('.content');
  if (!offlineMine.includes('Episode Two')) throw new Error('Offline episode search missed a match');
  if (offlineMine.includes('Episode One')) throw new Error('Offline episode search returned a non-match');
  console.log('PASS offline search episodes in my podcasts');

  await context.setOffline(false);

  const realErrors = errors.filter(
    (e) => !e.includes('Failed to load resource') && !e.includes('net::ERR_INTERNET_DISCONNECTED') && !e.includes('the server responded with a status of 404'),
  );
  if (realErrors.length) {
    console.log('PAGE ERRORS:', realErrors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('ALL SMOKE TESTS PASSED');
  }
  await browser.close();
}

main().catch((e) => {
  console.error('SMOKE FAILED:', e);
  process.exit(1);
});
