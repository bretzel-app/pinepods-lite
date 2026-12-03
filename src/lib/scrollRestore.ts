import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

/**
 * Scroll restoration for the window, per history entry.
 *
 * The browser's own restoration can't work here: on Back, a list page
 * re-mounts empty and fills in from IndexedDB a moment later, so the browser
 * restores against a page that's too short and lands at the top. Instead we
 * remember, per history entry, where the page was — and, when the user left
 * by tapping a row, which row and where it sat on screen — then on Back keep
 * putting that row back in place while the list loads and settles.
 */

interface Saved {
  y: number;
  /** data-scroll-anchor of the row tapped to leave the page. */
  anchor?: string;
  /** That row's distance from the top of the viewport when tapped. */
  offset?: number;
}

const ANCHOR_ATTR = 'data-scroll-anchor';
/** How long after Back we keep correcting for content that loads late. */
const SETTLE_MS = 3000;

const positions = new Map<string, Saved>();
let currentKey: string | null = null;
let listening = false;

function onScroll() {
  // Any scroll since the tap makes the anchor stale; keep just the offset.
  if (currentKey !== null) positions.set(currentKey, { y: window.scrollY });
}

/** Call right before navigating away from a row: Back returns to this row. */
export function rememberScrollAnchor(el: Element | null) {
  const anchor = el?.getAttribute(ANCHOR_ATTR);
  if (currentKey === null || !el || !anchor) return;
  positions.set(currentKey, {
    y: window.scrollY,
    anchor,
    offset: el.getBoundingClientRect().top,
  });
}

/** Props that make an element a scroll anchor. */
export function scrollAnchorProps(anchor: string) {
  return { [ANCHOR_ATTR]: anchor };
}

function findAnchor(anchor: string): Element | null {
  for (const el of document.querySelectorAll(`[${ANCHOR_ATTR}]`)) {
    if (el.getAttribute(ANCHOR_ATTR) === anchor) return el;
  }
  return null;
}

/** Keep the saved position applied while the page fills in. */
function restore(saved: Saved): () => void {
  let done = false;
  let frame = 0;

  const apply = () => {
    frame = 0;
    if (done) return;
    const el = saved.anchor ? findAnchor(saved.anchor) : null;
    const maxY = document.documentElement.scrollHeight - window.innerHeight;
    let target: number;
    if (el && saved.offset !== undefined) {
      target = window.scrollY + el.getBoundingClientRect().top - saved.offset;
    } else if (saved.y <= maxY) {
      target = saved.y;
    } else {
      // Not enough content yet: wait rather than jump part-way.
      return;
    }
    if (Math.abs(window.scrollY - target) > 1) window.scrollTo(0, target);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(apply);
  };

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  window.addEventListener('resize', schedule);

  // The user taking over ends it: never fight their scrolling.
  const userEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
  const timer = window.setTimeout(() => stop(), SETTLE_MS);
  function stop() {
    if (done) return;
    done = true;
    observer.disconnect();
    window.removeEventListener('resize', schedule);
    for (const t of userEvents) window.removeEventListener(t, stop);
    window.clearTimeout(timer);
    if (frame) cancelAnimationFrame(frame);
  }
  for (const t of userEvents) window.addEventListener(t, stop, { passive: true });

  apply();
  return stop;
}

/** Mount once, inside the router, around all pages. */
export function useScrollRestoration() {
  const location = useLocation();
  const navType = useNavigationType();

  useLayoutEffect(() => {
    if (!listening) {
      listening = true;
      if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
      window.addEventListener('scroll', onScroll, { passive: true });
    }
  }, []);

  // Keyed on the history entry, not the location object: closing an overlay
  // (action sheet, full player) pops back to the same entry and must not move
  // the page.
  useLayoutEffect(() => {
    // Read before anything else: the new page's first, shorter render clamps
    // the scroll and the resulting scroll event would overwrite it.
    const saved = positions.get(location.key);
    currentKey = location.key;
    if (navType === 'POP') {
      return saved ? restore(saved) : undefined;
    }
    window.scrollTo(0, 0);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);
}
