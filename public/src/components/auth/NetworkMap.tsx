import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Routing lines from customer cities into the auth card (the Chicago, IL hub sits behind it):
 * US cities on the left, the Middle East and Asia on the right.
 * - Cities live only in the side areas, never in the card's column, so nothing can run
 *   under the card or the consent line below it. Narrow screens get no cities.
 * - Lines are masked out across the card column: they read as plugging into the card.
 * - Pulses run inward for a few seconds after load and briefly on each `pulseKey` change,
 *   then the map rests. Under reduced motion it stays still.
 */
const LEFT = [
  { n: 'Seattle', y: 0.18, x: 0.35 },
  { n: 'Denver', y: 0.36, x: 0.7 },
  { n: 'San Francisco', y: 0.54, x: 0.15 },
  { n: 'Los Angeles', y: 0.72, x: 0.4 },
  { n: 'Dallas', y: 0.88, x: 0.75 },
];
// Middle East and Asia, roughly in map order: north to south top to bottom,
// west (Riyadh, Dubai) nearest the card and east (Seoul, Tokyo) furthest out.
const RIGHT = [
  { n: 'Moscow', y: 0.15, x: 0.12 },
  { n: 'Beijing', y: 0.3, x: 0.62 },
  { n: 'Seoul', y: 0.4, x: 0.86 },
  { n: 'Delhi', y: 0.48, x: 0.38 },
  { n: 'Tokyo', y: 0.56, x: 1 },
  { n: 'Riyadh', y: 0.64, x: 0.02 },
  { n: 'Dubai', y: 0.73, x: 0.22 },
  { n: 'Mumbai', y: 0.86, x: 0.4 },
];
const LABEL_W = 104; // room kept for a label to the right of its dot
const MIN_ZONE = 170;

interface Layout {
  W: number; H: number;
  colL: number; colR: number;
  hub: [number, number];
  nodes: { n: string; x: number; y: number; d: string }[];
}

export default function NetworkMap({ clearRef, pulseKey }: { clearRef: RefObject<HTMLElement | null>; pulseKey: number }) {
  const [layout, setLayout] = useState<Layout | null>(null);
  const pathRefs = useRef<(SVGPathElement | null)[]>([]);
  const dotRefs = useRef<(SVGCircleElement | null)[]>([]);
  const anim = useRef({ raf: 0, until: 0, last: 0, t: [] as number[], v: [] as number[] });

  // Layout from the viewport and the card column's horizontal edges only (stable while the card grows).
  useEffect(() => {
    const compute = () => {
      const col = clearRef.current;
      if (!col) return;
      const W = window.innerWidth, H = window.innerHeight;
      const r = col.getBoundingClientRect();
      const pad = 40;
      const colL = r.left - 14, colR = r.right + 14;
      const hub: [number, number] = [(r.left + r.right) / 2, H / 2];
      const nodes: Layout['nodes'] = [];
      const place = (list: typeof LEFT, zL: number, zR: number) => {
        const usable = zR - zL - LABEL_W;
        if (usable < MIN_ZONE - LABEL_W) return;
        list.forEach(({ n, x, y }) => {
          const nx = zL + x * usable, ny = Math.max(90, Math.min(H - 40, y * H));
          const mx = (nx + hub[0]) / 2, my = (ny + hub[1]) / 2 - 30;
          nodes.push({ n, x: nx, y: ny, d: `M${nx},${ny} Q${mx},${my} ${hub[0]},${hub[1]}` });
        });
      };
      place(LEFT, 24, r.left - pad);
      place(RIGHT, r.right + pad, W - 24);
      setLayout({ W, H, colL, colR, hub, nodes });
    };
    compute();
    window.addEventListener('resize', compute);
    const ro = new ResizeObserver(compute);
    if (clearRef.current) ro.observe(clearRef.current);
    return () => { window.removeEventListener('resize', compute); ro.disconnect(); };
  }, [clearRef]);

  // Pulses
  useEffect(() => {
    const a = anim.current;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!layout || reduce) return;
    const n = layout.nodes.length;
    a.t = Array.from({ length: n }, () => Math.random() * 0.4);
    a.v = Array.from({ length: n }, () => 0.28 + Math.random() * 0.25);
    const frame = (now: number) => {
      const dt = a.last ? Math.min((now - a.last) / 1000, 0.05) : 0;
      a.last = now;
      const live = now < a.until;
      let busy = false;
      for (let i = 0; i < n; i++) {
        const p = pathRefs.current[i], c = dotRefs.current[i];
        if (!p || !c) continue;
        if (a.t[i] < 1) { a.t[i] += a.v[i] * dt; busy = true; }
        else if (live) { a.t[i] = 0; busy = true; }
        const len = p.getTotalLength();
        const pt = p.getPointAtLength(Math.min(a.t[i], 1) * len);
        c.setAttribute('cx', String(pt.x));
        c.setAttribute('cy', String(pt.y));
        c.style.opacity = a.t[i] < 1 ? String(Math.sin(Math.PI * Math.min(a.t[i], 1))) : '0';
      }
      a.raf = busy ? requestAnimationFrame(frame) : 0;
      if (!busy) a.last = 0;
    };
    a.until = performance.now() + (pulseKey === 0 ? 6000 : 1400);
    if (pulseKey !== 0) a.t = a.t.map((t) => (t >= 1 ? Math.random() * 0.3 : t));
    if (!a.raf) a.raf = requestAnimationFrame(frame);
    const onVis = () => { if (document.hidden) { cancelAnimationFrame(a.raf); a.raf = 0; } };
    document.addEventListener('visibilitychange', onVis);
    return () => { cancelAnimationFrame(a.raf); a.raf = 0; a.last = 0; document.removeEventListener('visibilitychange', onVis); };
  }, [layout, pulseKey]);

  if (!layout) return <svg className="atc-map" aria-hidden="true" />;
  const { W, H, colL, colR, nodes } = layout;
  return (
    <svg className="atc-map" aria-hidden="true" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
      <defs>
        <mask id="atc-map-mask" maskUnits="userSpaceOnUse" x="0" y="0" width={W} height={H}>
          <rect x="0" y="0" width={W} height={H} fill="#fff" />
          <rect x={colL} y="0" width={Math.max(0, colR - colL)} height={H} fill="#000" />
        </mask>
      </defs>
      <g mask="url(#atc-map-mask)">
        {nodes.map((nd, i) => (
          <path key={nd.n} ref={(el) => { pathRefs.current[i] = el; }} className="edge" d={nd.d} />
        ))}
        {nodes.map((nd, i) => (
          <circle key={nd.n + '-p'} ref={(el) => { dotRefs.current[i] = el; }} className="pulse" r="3.5" style={{ opacity: 0 }} />
        ))}
      </g>
      {nodes.map((nd) => (
        <g key={nd.n + '-n'}>
          <circle className="node" cx={nd.x} cy={nd.y} r="5" />
          <text x={nd.x + 10} y={nd.y + 4}>{nd.n}</text>
        </g>
      ))}
    </svg>
  );
}
