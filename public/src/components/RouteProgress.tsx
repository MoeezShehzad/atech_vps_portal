import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import './routeProgress.css';

/**
 * Page-change indicator in the ATC logo colours.
 *
 * - Starts the moment the URL path changes (links, navigate(), back/forward): React Router
 *   keeps the current page on screen while the next lazy page downloads, so the bar runs
 *   during that wait and the current page dims after 200ms.
 * - Finishes when the router commits the new location; the new page then rises in.
 * - A page that is already loaded gets one quick sweep, so every page change shows it.
 * - After 1s a small "Loading page" pill appears. A 10s safety stop means it never sticks.
 *
 * A history entry pushed with { atcLocal: true } (e.g. the sign in / sign up switch, which
 * changes the URL without a router navigation) is ignored.
 */

type Signal = 'start' | 'done';
const listeners = new Set<(s: Signal) => void>();
const emit = (s: Signal) => listeners.forEach((l) => l(s));
const routeProgress = { start: () => emit('start'), done: () => emit('done') };

let patched = false;
let lastUrlPath = typeof window !== 'undefined' ? window.location.pathname : '/';
function patchHistory() {
  if (patched || typeof window === 'undefined') return;
  patched = true;
  const wrap = (name: 'pushState' | 'replaceState') => {
    const original = window.history[name];
    window.history[name] = function patchedHistoryMethod(this: History, state: unknown, unused: string, url?: string | URL | null) {
      const result = original.call(this, state, unused, url);
      const path = window.location.pathname;
      const local = typeof state === 'object' && state !== null && (state as { atcLocal?: boolean }).atcLocal === true;
      if (path !== lastUrlPath) {
        lastUrlPath = path;
        if (!local) emit('start');
      }
      return result;
    };
  };
  wrap('pushState');
  wrap('replaceState');
  window.addEventListener('popstate', () => {
    const path = window.location.pathname;
    if (path !== lastUrlPath) { lastUrlPath = path; emit('start'); }
  });
}

const reduceMotion = () => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function RouteProgress() {
  const location = useLocation();
  const barRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const s = useRef({
    running: false,
    p: 0,
    trickle: 0 as number | ReturnType<typeof setInterval>,
    timers: [] as ReturnType<typeof setTimeout>[],
    fade: [] as ReturnType<typeof setTimeout>[],
    lastPath: location.pathname,
    lastKey: location.key,
  });

  const view = () => document.querySelector<HTMLElement>('[data-route-view]');
  const setP = (p: number) => { s.current.p = p; barRef.current?.style.setProperty('--rp', String(p)); };
  const placeBar = () => {
    const anchor = document.querySelector<HTMLElement>('[data-route-progress-anchor]');
    const top = anchor ? Math.max(0, anchor.getBoundingClientRect().bottom - 2) : 0;
    barRef.current?.style.setProperty('--rp-top', `${top}px`);
    pillRef.current?.style.setProperty('--rp-top', `${top}px`);
  };

  const clearAll = () => {
    const st = s.current;
    clearInterval(st.trickle as ReturnType<typeof setInterval>);
    st.timers.forEach(clearTimeout); st.timers = [];
    st.fade.forEach(clearTimeout); st.fade = [];
  };

  const start = () => {
    const st = s.current;
    if (st.running) return;
    clearAll();
    st.running = true;
    const bar = barRef.current;
    if (!bar) return;
    placeBar();
    bar.removeAttribute('data-reset');
    bar.classList.add('is-on');
    if (st.p > 0.95 || st.p === 0) { bar.setAttribute('data-reset', ''); setP(0); void bar.offsetWidth; bar.removeAttribute('data-reset'); }
    requestAnimationFrame(() => setP(Math.max(s.current.p, 0.12)));
    st.trickle = setInterval(() => setP(Math.min(0.9, s.current.p + (0.9 - s.current.p) * 0.15)), 200);
    st.timers.push(setTimeout(() => view()?.setAttribute('data-route-pending', ''), 200));
    st.timers.push(setTimeout(() => { placeBar(); pillRef.current?.classList.add('is-on'); }, 1000));
    st.timers.push(setTimeout(() => done(), 10000));
  };

  const done = () => {
    const st = s.current;
    if (!st.running) return;
    clearAll();
    st.running = false;
    view()?.removeAttribute('data-route-pending');
    pillRef.current?.classList.remove('is-on');
    setP(1);
    st.fade.push(setTimeout(() => barRef.current?.classList.remove('is-on'), 320));
    st.fade.push(setTimeout(() => {
      const bar = barRef.current;
      if (!bar || s.current.running) return;
      bar.setAttribute('data-reset', '');
      setP(0);
    }, 620));
  };

  // Listen for URL changes from anywhere (history patch) and for Suspense fallbacks.
  useEffect(() => {
    patchHistory();
    const l = (sig: Signal) => (sig === 'start' ? start() : done());
    listeners.add(l);
    return () => { listeners.delete(l); clearAll(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The router committed a location: finish the bar and bring the new page in.
  useLayoutEffect(() => {
    const st = s.current;
    if (location.key === st.lastKey) return;
    const pathChanged = location.pathname !== st.lastPath;
    st.lastKey = location.key;
    st.lastPath = location.pathname;
    lastUrlPath = window.location.pathname;
    if (st.running) done();
    else if (pathChanged) { start(); done(); }   // already-loaded page: one quick sweep
    if (pathChanged && !reduceMotion()) {
      view()?.animate(
        [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
        { duration: 380, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' }
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key, location.pathname]);

  return (
    <>
      <div ref={barRef} className="atc-rp" aria-hidden="true"><i /><b /></div>
      <div ref={pillRef} className="atc-rp-pill" role="status" aria-live="polite">
        <span aria-hidden="true"><i /><i /><i /><i /></span>Loading page
      </div>
    </>
  );
}

/** Suspense fallback: no spinner, the bar shows instead. */
export function RouteSuspenseFallback() {
  useEffect(() => {
    routeProgress.start();
    return () => routeProgress.done();
  }, []);
  return <div className="min-h-[60vh]" aria-busy="true" />;
}

/** Renders inside the route Suspense boundary: once the first page is on screen, lift the logo screen. */
export function BootSignal() {
  useEffect(() => {
    (window as unknown as { __atcBootDone?: () => void }).__atcBootDone?.();
  }, []);
  return null;
}
