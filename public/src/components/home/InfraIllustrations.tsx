import type { ReactNode } from 'react';
/**
 * Original, code-drawn illustrations for the marketing home page.
 * Pure SVG (no external images) so they stay crisp, theme-aware and tiny.
 */

const BLUE = '#3f88ca';
const BLUE_DEEP = '#2e75b5';
const GOLD = '#f6d407';
const MINT = '#34d399';

/* ───────────────────────── Network topology ───────────────────────── */

function Flow({ d, delay = 0, color = BLUE }: { d: string; delay?: number; color?: string }) {
  return (
    <g>
      <path d={d} fill="none" className="stroke-slate-200 dark:stroke-slate-700" strokeWidth={2} />
      <path d={d} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray="6 10">
        <animate attributeName="stroke-dashoffset" from="32" to="0" dur="1.2s" begin={`${delay}s`} repeatCount="indefinite" />
      </path>
    </g>
  );
}

function NodeCard({ x, y, w, h, title, sub, accent = BLUE_DEEP, children }: {
  x: number; y: number; w: number; h: number; title: string; sub?: string; accent?: string; children?: ReactNode;
}) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <rect width={w} height={h} rx={12} className="fill-white dark:fill-slate-900 stroke-slate-200 dark:stroke-slate-700" strokeWidth={1.5} />
      <rect width={4} height={h - 20} x={0} y={10} rx={2} fill={accent} />
      {children}
      <text x={46} y={sub ? h / 2 - 3 : h / 2 + 4} className="fill-slate-900 dark:fill-white" fontSize={12} fontWeight={600}>{title}</text>
      {sub && <text x={46} y={h / 2 + 13} className="fill-slate-500 dark:fill-slate-400" fontSize={10}>{sub}</text>}
    </g>
  );
}

export function TopologyIllustration({ className = '' }: { className?: string }) {
  const instances = [
    { y: 28, name: 'web-01', ip: '10.0.1.11' },
    { y: 118, name: 'api-01', ip: '10.0.1.12' },
    { y: 208, name: 'db-01', ip: '10.0.1.13' },
  ];
  return (
    <svg viewBox="0 0 560 300" className={className} role="img" aria-label="Diagram: internet traffic passes the cloud firewall to three instances backed by a block storage volume">
      {/* dotted canvas */}
      <defs>
        <pattern id="topo-dots" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="1.5" cy="1.5" r="1.2" className="fill-slate-200 dark:fill-slate-800" />
        </pattern>
      </defs>
      <rect width="560" height="300" fill="url(#topo-dots)" />

      {/* flows */}
      <Flow d="M96 150 H140" />
      {instances.map((i, idx) => (
        <Flow key={i.name} d={`M232 150 C 262 150, 262 ${i.y + 25}, 292 ${i.y + 25}`} delay={idx * 0.2} />
      ))}
      {instances.map((i, idx) => (
        <Flow key={`v-${i.name}`} d={`M424 ${i.y + 25} C 444 ${i.y + 25}, 444 150, 464 150`} delay={idx * 0.2} color={GOLD} />
      ))}

      {/* internet */}
      <g transform="translate(20 110)">
        <circle cx="38" cy="40" r="38" className="fill-blue-50 dark:fill-blue-500/10" />
        <circle cx="38" cy="40" r="22" fill="none" stroke={BLUE_DEEP} strokeWidth={1.8} />
        <ellipse cx="38" cy="40" rx="9" ry="22" fill="none" stroke={BLUE_DEEP} strokeWidth={1.5} />
        <line x1="16" y1="40" x2="60" y2="40" stroke={BLUE_DEEP} strokeWidth={1.5} />
        <text x="38" y="96" textAnchor="middle" className="fill-slate-500 dark:fill-slate-400" fontSize={10} fontWeight={600}>INTERNET</text>
      </g>

      {/* firewall */}
      <g transform="translate(140 112)">
        <rect width="92" height="76" rx={14} fill={BLUE_DEEP} />
        <path d="M46 16 l18 7 v13 c0 12 -8 19 -18 23 c-10 -4 -18 -11 -18 -23 v-13z" fill="none" stroke="#fff" strokeWidth={2} />
        <path d="M39 37 l5 5 l9 -10" fill="none" stroke={GOLD} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
        <text x="46" y="70" textAnchor="middle" fill="#dbeafe" fontSize={9} fontWeight={600}>FIREWALL</text>
      </g>

      {/* instances */}
      {instances.map((i) => (
        <NodeCard key={i.name} x={292} y={i.y} w={132} h={50} title={i.name} sub={i.ip}>
          <g transform="translate(14 13)">
            <rect width="22" height="9" rx="2" className="fill-slate-100 dark:fill-slate-800" stroke={BLUE_DEEP} strokeWidth={1.2} />
            <rect y="13" width="22" height="9" rx="2" className="fill-slate-100 dark:fill-slate-800" stroke={BLUE_DEEP} strokeWidth={1.2} />
            <circle cx="17" cy="4.5" r="1.6" fill={MINT}>
              <animate attributeName="opacity" values="1;0.3;1" dur="1.6s" repeatCount="indefinite" />
            </circle>
            <circle cx="17" cy="17.5" r="1.6" fill={MINT} />
          </g>
        </NodeCard>
      ))}

      {/* volume */}
      <g transform="translate(464 108)">
        <ellipse cx="38" cy="12" rx="34" ry="10" fill={GOLD} />
        <path d="M4 12 v52 a34 10 0 0 0 68 0 v-52" fill="#fde68a" stroke="#d4b106" strokeWidth={1} />
        <ellipse cx="38" cy="12" rx="34" ry="10" fill={GOLD} stroke="#d4b106" strokeWidth={1} />
        <path d="M4 32 a34 10 0 0 0 68 0" fill="none" stroke="#d4b106" strokeWidth={1} />
        <text x="38" y="98" textAnchor="middle" className="fill-slate-500 dark:fill-slate-400" fontSize={10} fontWeight={600}>SSD VOLUME</text>
      </g>
    </svg>
  );
}

/* ───────────────────────── Isometric data center ───────────────────────── */

const C30 = 0.866;
/** isometric projection: a → right-down, b → left-down, z → up */
const iso = (ox: number, oy: number) => (a: number, b: number, z: number): [number, number] => [
  ox + (a - b) * C30,
  oy + (a + b) * 0.5 - z,
];
const pts = (list: [number, number][]) => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

function Rack({ a0, b0, P, units = 7, seed = 0 }: {
  a0: number; b0: number; P: ReturnType<typeof iso>; units?: number; seed?: number;
}) {
  const w = 46, d = 54, h = 150;
  const a1 = a0 + w, b1 = b0 + d;
  const top = pts([P(a0, b0, h), P(a1, b0, h), P(a1, b1, h), P(a0, b1, h)]);
  const right = pts([P(a1, b0, 0), P(a1, b1, 0), P(a1, b1, h), P(a1, b0, h)]);
  const front = pts([P(a0, b1, 0), P(a1, b1, 0), P(a1, b1, h), P(a0, b1, h)]);
  const slotH = (h - 24) / units;

  return (
    <g>
      <polygon points={right} fill="#0f2350" />
      <polygon points={front} fill="#16306a" />
      <polygon points={top} fill="#2a4d93" />
      {Array.from({ length: units }).map((_, u) => {
        const zTop = h - 12 - u * slotH;
        const zBot = zTop - slotH + 4;
        const slot = pts([P(a0 + 5, b1, zBot), P(a1 - 5, b1, zBot), P(a1 - 5, b1, zTop), P(a0 + 5, b1, zTop)]);
        const [lx, ly] = P(a1 - 10, b1, (zTop + zBot) / 2);
        const [gx, gy] = P(a1 - 16, b1, (zTop + zBot) / 2);
        const [vx1, vy1] = P(a0 + 10, b1, (zTop + zBot) / 2);
        const [vx2, vy2] = P(a0 + 24, b1, (zTop + zBot) / 2);
        const blink = ((u * 7 + seed * 3) % 5) * 0.35;
        return (
          <g key={u}>
            <polygon points={slot} fill="#0b1a3d" stroke="#2a4d93" strokeWidth={0.6} />
            <line x1={vx1} y1={vy1} x2={vx2} y2={vy2} stroke="#3b5ea8" strokeWidth={1.4} strokeLinecap="round" />
            <circle cx={lx} cy={ly} r={1.7} fill={u % 3 === 1 ? GOLD : MINT}>
              <animate attributeName="opacity" values="1;0.25;1" dur={`${1.2 + (u % 3) * 0.5}s`} begin={`${blink}s`} repeatCount="indefinite" />
            </circle>
            <circle cx={gx} cy={gy} r={1.4} fill="#60a5fa" opacity={0.8} />
          </g>
        );
      })}
    </g>
  );
}

export function DataCenterIllustration({ className = '' }: { className?: string }) {
  const P = iso(240, 168);
  const floor = pts([P(-20, -20, 0), P(250, -20, 0), P(250, 110, 0), P(-20, 110, 0)]);
  const racks = [0, 62, 124, 186];
  return (
    <svg viewBox="0 0 520 370" className={className} role="img" aria-label="Illustration of server racks in a data center">
      <defs>
        <radialGradient id="dc-glow" cx="50%" cy="60%" r="60%">
          <stop offset="0%" stopColor={BLUE} stopOpacity="0.35" />
          <stop offset="100%" stopColor={BLUE} stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="260" cy="262" rx="250" ry="100" fill="url(#dc-glow)" />
      {/* floor */}
      <polygon points={floor} fill="#0e1f47" stroke="#24427f" strokeWidth={1} />
      {Array.from({ length: 10 }).map((_, i) => {
        const a = -20 + i * 30;
        const [x1, y1] = P(a, -20, 0); const [x2, y2] = P(a, 110, 0);
        return <line key={`fa${i}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#1b3670" strokeWidth={0.8} />;
      })}
      {Array.from({ length: 5 }).map((_, i) => {
        const b = -20 + i * 32.5;
        const [x1, y1] = P(-20, b, 0); const [x2, y2] = P(250, b, 0);
        return <line key={`fb${i}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#1b3670" strokeWidth={0.8} />;
      })}
      {/* cable tray glow line along the rack row */}
      {(() => { const [x1, y1] = P(-10, 90, 0); const [x2, y2] = P(240, 90, 0);
        return (
          <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={GOLD} strokeWidth={2} strokeDasharray="4 10" opacity={0.8}>
            <animate attributeName="stroke-dashoffset" from="28" to="0" dur="1.4s" repeatCount="indefinite" />
          </line>
        ); })()}
      {racks.map((a0, i) => <Rack key={a0} a0={a0} b0={10} P={P} seed={i} />)}
    </svg>
  );
}
