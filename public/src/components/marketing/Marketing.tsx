// Shared building blocks for the marketing pages (About, Services, Pricing,
// Support, Contact). They reuse the home page's visual language: navy hero
// with a blueprint grid, gold accents, Poppins, eyebrow labels.
//
// Proportions follow the golden ratio (φ ≈ 1.618): hero and content splits use
// 1.618fr / 1fr columns, and vertical rhythm uses Fibonacci steps (21, 34, 55, 89 px).
import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';

export const MONO: CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
};

/** 1.618 : 1 two-column split (and its mirror). */
export const PHI_SPLIT = 'lg:grid-cols-[minmax(0,1.618fr)_minmax(0,1fr)]';
export const PHI_SPLIT_REVERSE = 'lg:grid-cols-[minmax(0,1fr)_minmax(0,1.618fr)]';

/** Section padding on the Fibonacci scale: 55px on phones, 89px on desktop. */
export const SECTION_Y = 'py-[55px] sm:py-[89px]';

export function SectionEyebrow({ children, onDark = false }: { children: ReactNode; onDark?: boolean }) {
  return (
    <div
      className={`inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] ${
        onDark ? 'text-blue-300' : 'text-blue-600 dark:text-blue-400'
      }`}
    >
      <span className="h-0.5 w-6 rounded-full bg-[#e0be04]" />
      {children}
    </div>
  );
}

export function SectionHeader({
  eyebrow, title, children, align = 'left',
}: { eyebrow: string; title: ReactNode; children?: ReactNode; align?: 'left' | 'center' }) {
  const center = align === 'center';
  return (
    <div className={`mb-[34px] sm:mb-[55px] max-w-2xl space-y-4 ${center ? 'mx-auto text-center' : ''}`}>
      <SectionEyebrow>{eyebrow}</SectionEyebrow>
      <h2 className="text-3xl sm:text-[2.618rem] font-semibold leading-[1.15] tracking-tight text-slate-950 dark:text-white">
        {title}
      </h2>
      {children && <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{children}</p>}
    </div>
  );
}

/** Navy page hero, the same treatment as the home page hero. */
export function PageHero({
  badge, title, accent, children, actions, aside, footer,
}: {
  badge: string;
  title: ReactNode;
  /** Optional second line of the headline, drawn in the home page's gradient. */
  accent?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className="relative overflow-hidden bg-[linear-gradient(160deg,#0a1633_0%,#0d2150_55%,#0b1a3d_100%)] text-white">
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.08)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.08)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_0%,#000_55%,transparent_100%)]" />
      <div className="pointer-events-none absolute -top-40 left-1/2 h-[500px] w-[900px] -translate-x-1/2 rounded-full bg-[#3f88ca]/30 blur-[120px]" />
      <div className="pointer-events-none absolute top-1/2 -right-40 h-[420px] w-[420px] rounded-full bg-[#f6d407]/10 blur-[110px]" />
      <div className="absolute inset-x-0 bottom-0 h-px bg-gradient-to-r from-transparent via-blue-500/50 to-transparent" />

      <div
        className={`relative z-10 mx-auto grid max-w-7xl items-center gap-[55px] px-6 pt-[55px] pb-[55px] sm:pt-[89px] sm:pb-[89px] ${
          aside ? PHI_SPLIT : ''
        }`}
      >
        <div className={`min-w-0 space-y-[21px] ${aside ? 'text-center lg:text-left' : 'mx-auto max-w-3xl text-center'}`}>
          <span className="inline-flex items-center gap-2.5 rounded-full border border-white/10 bg-white/5 py-1 pr-4 pl-1.5 text-xs text-slate-300">
            <span className="rounded-full bg-[#f6d407] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#0b1a3d]">ATC</span>
            {badge}
          </span>
          <h1 className="text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl xl:text-[4.236rem]">
            {title}
            {accent && (
              <>
                {' '}
                <span className="bg-gradient-to-r from-sky-300 via-blue-200 to-amber-200 bg-clip-text text-transparent">
                  {accent}
                </span>
              </>
            )}
          </h1>
          {children && (
            <p className={`text-base leading-relaxed text-blue-100/70 sm:text-lg ${aside ? 'mx-auto max-w-xl lg:mx-0' : 'mx-auto max-w-2xl'}`}>
              {children}
            </p>
          )}
          {actions && (
            <div className={`flex flex-col items-center gap-3 pt-2 sm:flex-row ${aside ? 'justify-center lg:justify-start' : 'justify-center'}`}>
              {actions}
            </div>
          )}
        </div>
        {aside && <div className="min-w-0">{aside}</div>}
      </div>

      {footer && <div className="relative z-10 border-t border-white/10 bg-[#081430]/40">{footer}</div>}
    </section>
  );
}

export function PrimaryButton({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="group flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-7 py-3.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition-colors hover:bg-blue-500 sm:w-auto"
    >
      {children}
      <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
    </Link>
  );
}

export function GhostButton({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="w-full rounded-lg border border-white/15 bg-white/5 px-7 py-3.5 text-center text-sm font-semibold text-white transition-colors hover:bg-white/10 sm:w-auto"
    >
      {children}
    </Link>
  );
}

/** Facts strip under a hero, like the home page's platform facts. */
export function FactsStrip({ facts }: { facts: { v: string; k: string }[] }) {
  return (
    <div className="mx-auto grid max-w-7xl grid-cols-2 divide-white/10 px-6 lg:grid-cols-4 lg:divide-x">
      {facts.map((s) => (
        <div key={s.k} className="px-4 py-6 text-center sm:px-8 lg:text-left">
          <div className="mx-auto mb-3 h-0.5 w-6 rounded-full bg-[#f6d407] lg:mx-0" />
          <div className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">{s.v}</div>
          <div className="mt-1 text-xs text-blue-100/60">{s.k}</div>
        </div>
      ))}
    </div>
  );
}

/** Closing call-to-action band, the same as the home page's. */
export function CtaBand({
  eyebrow = 'Get started', title, children, primary, secondary,
}: {
  eyebrow?: string;
  title: ReactNode;
  children?: ReactNode;
  primary: { to: string; label: string };
  secondary?: { to: string; label: string };
}) {
  return (
    <section className={SECTION_Y}>
      <div className="mx-auto max-w-7xl px-6">
        <div className="relative overflow-hidden rounded-3xl bg-[linear-gradient(135deg,#0d2150_0%,#163a7a_60%,#1d4d94_100%)] text-white">
          <div className="pointer-events-none absolute -bottom-32 -left-20 h-96 w-96 rounded-full bg-[#f6d407]/10 blur-3xl" />
          <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.06)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_70%_80%_at_100%_50%,#000_30%,transparent_80%)]" />
          <div className={`relative grid items-center gap-[34px] p-[34px] sm:p-[55px] ${PHI_SPLIT}`}>
            <div className="min-w-0 space-y-[21px]">
              <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#f6d407]">
                <span className="h-0.5 w-6 rounded-full bg-[#f6d407]" /> {eyebrow}
              </div>
              <h2 className="text-3xl font-semibold leading-tight tracking-tight sm:text-[2.618rem]">{title}</h2>
              {children && <p className="max-w-lg text-blue-100/75">{children}</p>}
            </div>
            <div className="flex min-w-0 flex-col gap-3 sm:flex-row lg:flex-col lg:items-stretch">
              <Link
                to={primary.to}
                className="flex items-center justify-center gap-2 rounded-lg bg-[#f6d407] px-7 py-3.5 text-sm font-semibold text-[#0b1a3d] shadow-lg shadow-black/20 transition-colors hover:bg-[#ffe234]"
              >
                {primary.label} <ArrowRight className="h-4 w-4" />
              </Link>
              {secondary && (
                <Link
                  to={secondary.to}
                  className="rounded-lg border border-white/25 px-7 py-3.5 text-center text-sm font-semibold text-white transition-colors hover:bg-white/10"
                >
                  {secondary.label}
                </Link>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** Accessible FAQ list using native <details>, so it works without JS state. */
export function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  return (
    <div className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950">
      {items.map((it) => (
        <details key={it.q} className="group">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-6 px-6 py-5 text-left font-semibold text-slate-950 hover:bg-slate-50 dark:text-white dark:hover:bg-slate-900/60 [&::-webkit-details-marker]:hidden">
            {it.q}
            <span className="grid h-7 w-7 flex-none place-items-center rounded-full border border-slate-200 text-slate-500 transition-transform group-open:rotate-45 dark:border-slate-700">
              +
            </span>
          </summary>
          <div className="px-6 pb-6 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{it.a}</div>
        </details>
      ))}
    </div>
  );
}
