import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, ChevronDown, Eye, EyeOff, Search, Check, AlertTriangle, Loader2 } from 'lucide-react';
import {
  CountryFlag,
  getPhoneFormatRule,
  parseInternationalPhone,
  type CountryOption,
} from '../ModernFormControls';
import { evaluatePassword, type PasswordContext } from '../../utils/passwordPolicy';

/* ------------------------------------------------------------------ icons */
export const GoogleIcon = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
    <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
    <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z" />
    <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z" />
  </svg>
);

export const Tick = ({ size = 10 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

/* ------------------------------------------------------------------ password input */
export function PasswordInput({
  id, name, value, onChange, autoComplete, describedBy, invalid, placeholder,
}: {
  id: string; name: string; value: string; onChange: (v: string) => void;
  autoComplete: string; describedBy?: string; invalid?: boolean; placeholder?: string;
}) {
  const [shown, setShown] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="atc-ctl atc-has-reveal">
      <input
        ref={ref} id={id} name={name} required className="atc-input"
        type={shown ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete} aria-describedby={describedBy} aria-invalid={invalid || undefined} placeholder={placeholder}
      />
      <button
        type="button" className="atc-reveal" aria-pressed={shown} aria-label={shown ? 'Hide password' : 'Show password'}
        onClick={() => { setShown((s) => !s); ref.current?.focus(); }}
      >
        <Eye className="on" size={19} />
        <EyeOff className="off" size={19} />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ submit */
export function SubmitButton({ loading, disabled, idle, busy, type = 'submit', onClick }: {
  loading: boolean; disabled?: boolean; idle: string; busy: string; type?: 'submit' | 'button'; onClick?: () => void;
}) {
  return (
    <button type={type} onClick={onClick} className="atc-submit" disabled={loading || disabled} data-loading={loading}>
      <span className="idle">{idle} <ArrowRight className="atc-arrow" size={18} /></span>
      <span className="busy" aria-hidden={!loading}><i className="atc-spin" /> {busy}</span>
    </button>
  );
}

/* ------------------------------------------------------------------ strength */
const METER_COLOURS = ['#C8323C', '#C8323C', '#C8323C', '#E08A1E', '#1F5FD6', '#16A06A'];

export function PasswordStrength({ password, ctx, id }: { password: string; ctx?: PasswordContext; id: string }) {
  const e = useMemo(() => evaluatePassword(password, ctx), [password, ctx]);
  const colour = METER_COLOURS[e.score];
  const rules: [boolean, string][] = [
    [e.checks.length, '8+ characters'],
    [e.checks.upper, 'Uppercase'],
    [e.checks.lower, 'Lowercase'],
    [e.checks.number, 'Number'],
    [e.checks.symbol, 'Symbol'],
    [password.length > 0 && !e.weakReason, 'Hard to guess'],
  ];
  return (
    <div id={id}>
      <div className="atc-meter" aria-hidden="true">
        {[1, 2, 3, 4, 5].map((lvl) => (
          <span key={lvl} className={e.score >= lvl ? 'on' : ''} style={{ '--c': colour } as React.CSSProperties} />
        ))}
      </div>
      <ul className="atc-rules">
        {rules.map(([ok, label]) => (
          <li key={label} className={ok ? 'ok' : ''}><i><Tick size={8} /></i>{label}</li>
        ))}
      </ul>
      {password.length > 0 && e.weakReason && (
        <p className="atc-weak" role="status">
          <AlertTriangle size={15} />
          <span>Too easy to guess. {e.weakReason} Try a short phrase of unrelated words, like Blue-Kettle-Ride7.</span>
        </p>
      )}
    </div>
  );
}

export function ConfirmHint({ password, confirm }: { password: string; confirm: string }) {
  if (!confirm) return null;
  const same = password === confirm;
  return (
    <p className={`atc-msg ${same ? 'ok' : 'err'}`} role="status">
      {same ? <Check size={15} /> : <AlertTriangle size={15} />}
      {same ? 'Passwords match.' : 'Passwords do not match yet.'}
    </p>
  );
}

/* ------------------------------------------------------------------ country list popover */
function CountryList({
  countries, selectedCode, onPick, onClose, showDial,
}: {
  countries: CountryOption[]; selectedCode: string; onPick: (c: CountryOption) => void; onClose: () => void; showDial?: boolean;
}) {
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // Same matching as the dashboard's phone field: name, ISO code, or dial-code digits.
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return countries;
    const digits = s.replace(/[^0-9]/g, '');
    return countries.filter((c) => {
      const dial = (c.dialCode || '').replace(/[^0-9]/g, '');
      return (c.name || '').toLowerCase().includes(s) || (c.code || '').toLowerCase() === s || (digits.length > 0 && dial.startsWith(digits));
    });
  }, [countries, q]);

  useEffect(() => { searchRef.current?.focus(); }, []);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, filtered.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (filtered[active]) onPick(filtered[active]); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };

  return (
    <div className="atc-pop" onKeyDown={onKey}>
      <div className="atc-pop-search">
        <Search size={16} />
        <input
          ref={searchRef} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} aria-label="Search countries"
          placeholder={showDial ? 'Search country or dial code (e.g. Pakistan, +92)' : 'Search countries'}
        />
      </div>
      <ul ref={listRef} role="listbox">
        {filtered.length === 0 && <li className="empty">No country matches “{q}”.</li>}
        {filtered.map((c, i) => (
          <li key={c.code}>
            <button
              type="button" role="option" data-idx={i}
              aria-selected={c.code.toLowerCase() === selectedCode.toLowerCase()}
              className={i === active ? 'is-active' : ''}
              onMouseEnter={() => setActive(i)} onClick={() => onPick(c)}
            >
              <CountryFlag code={c.code} flag={c.flag} name={c.name} />
              <span className="n">{c.name}</span>
              {showDial && <span className="d">{c.dialCode}</span>}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function useOutside(ref: React.RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [ref, open, close]);
}

/* ------------------------------------------------------------------ country picker */
export function CountryPicker({
  id, countries, selectedCode, onSelect, loading,
}: {
  id: string; countries: CountryOption[]; selectedCode: string; onSelect: (c: CountryOption) => void; loading?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = React.useCallback(() => setOpen(false), []);
  useOutside(wrap, open, close);
  const current = countries.find((c) => c.code.toLowerCase() === selectedCode.toLowerCase())
    || { code: selectedCode || 'US', name: loading ? 'Loading countries' : 'United States', flag: '', dialCode: '+1' };

  return (
    <div className="atc-ctl" ref={wrap}>
      <button
        ref={btn} id={id} type="button" className="atc-select-btn" aria-haspopup="listbox" aria-expanded={open}
        disabled={loading && countries.length === 0} onClick={() => setOpen((o) => !o)}
      >
        {loading && countries.length === 0 ? <Loader2 size={16} className="animate-spin" /> : <CountryFlag code={current.code} flag={current.flag} name={current.name} />}
        <span className="name">{current.name}</span>
      </button>
      <ChevronDown className="atc-chev" size={16} />
      {open && (
        <CountryList
          countries={countries} selectedCode={current.code}
          onPick={(c) => { onSelect(c); setOpen(false); btn.current?.focus(); }}
          onClose={() => { setOpen(false); btn.current?.focus(); }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ phone input
   Same formatting and parsing as the dashboard's ModernPhoneInput (Account Settings):
   per-country digit rules, leading-zero stripping, "+<dial> <formatted>" output,
   and paste-with-plus detection. */
export function AuthPhoneInput({
  id, countries, value, onChange, defaultCountryCode = 'US', status = 'idle', checking = false,
}: {
  id: string; countries: CountryOption[]; value: string; onChange: (v: string) => void;
  defaultCountryCode?: string; status?: 'idle' | 'available' | 'taken' | 'invalid'; checking?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // A code picked by hand only holds while the Country field stays the same; changing Country hands control back.
  const [manual, setManual] = useState<{ iso: string; under: string } | null>(null);
  const manualIso = manual && manual.under === defaultCountryCode ? manual.iso : null;
  const setManualIso = (iso: string) => setManual({ iso, under: defaultCountryCode });
  const wrap = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const close = React.useCallback(() => setOpen(false), []);
  useOutside(wrap, open, close);

  const parsed = useMemo(
    () => parseInternationalPhone(value, countries, manualIso || defaultCountryCode),
    [value, countries, manualIso, defaultCountryCode]
  );
  const selected: CountryOption = useMemo(() => {
    if (manualIso) {
      const m = countries.find((c) => c.code.toLowerCase() === manualIso.toLowerCase());
      if (m) return m;
    }
    if (parsed.country) return parsed.country;
    return { code: 'US', name: 'United States', flag: '🇺🇸', dialCode: '+1' };
  }, [manualIso, countries, parsed.country]);
  const rule = useMemo(() => getPhoneFormatRule(selected.code), [selected.code]);
  const formattedLocal = useMemo(() => rule.format(parsed.localDigits.slice(0, rule.maxDigits)), [parsed.localDigits, rule]);

  const emit = (c: CountryOption, raw: string) => {
    const r = getPhoneFormatRule(c.code);
    let d = raw.replace(/\D/g, '');
    if (r.stripLeadingZero && d.startsWith('0') && d.length > 1) d = d.replace(/^0+/, '');
    d = d.slice(0, r.maxDigits);
    if (!d) { onChange(''); return; }
    onChange(`${c.dialCode || '+1'} ${r.format(d)}`);
  };
  const onLocal = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    if (raw.trim().startsWith('+') && countries.length > 0) {
      const det = parseInternationalPhone(raw, countries, selected.code);
      if (det.country) { setManualIso(det.country.code); emit(det.country, det.localDigits); return; }
    }
    emit(selected, raw);
  };
  const pick = (c: CountryOption) => {
    setManualIso(c.code);
    setOpen(false);
    if (parsed.localDigits) emit(c, parsed.localDigits);
    input.current?.focus();
  };

  return (
    <div className="atc-ctl" ref={wrap}>
      <div className="atc-phone">
        <button
          type="button" className="dial" aria-haspopup="listbox" aria-expanded={open}
          aria-label={`Country code: ${selected.name} ${selected.dialCode}`} onClick={() => setOpen((o) => !o)}
        >
          <CountryFlag code={selected.code} flag={selected.flag} name={selected.name} />
          <span>{selected.dialCode}</span>
          <ChevronDown size={14} />
        </button>
        <input
          ref={input} id={id} type="tel" inputMode="tel" autoComplete="tel-national"
          value={formattedLocal} onChange={onLocal} placeholder={rule.placeholder}
          aria-invalid={status === 'taken' || status === 'invalid' || undefined}
        />
        <span className="state" aria-live="polite">
          {checking ? <Loader2 size={16} className="animate-spin" style={{ color: 'var(--muted)' }} />
            : status === 'available' ? <span className="atc-badge"><Check size={13} /> Valid</span>
            : status === 'taken' ? <span className="atc-badge err">In use</span>
            : null}
        </span>
      </div>
      {open && (
        <CountryList countries={countries} selectedCode={selected.code} showDial onPick={pick} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}
