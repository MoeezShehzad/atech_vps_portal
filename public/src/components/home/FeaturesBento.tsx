import { useState } from 'react';
import { Lock } from 'lucide-react';

/**
 * Home page "building blocks" section: a bento grid where each card shows a
 * small piece of the real panel instead of an icon.
 * Sample values (IP, volume size, key names, activity) are illustrative.
 */

const VCPU_OPTIONS = [2, 4, 8, 16] as const;

const card =
  'flex min-w-0 flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-950';
const title = 'text-base font-semibold text-slate-950 dark:text-white';
const body = 'text-sm leading-relaxed text-slate-600 dark:text-slate-400';
const chip = 'rounded-lg bg-slate-100 px-2.5 py-2 dark:bg-slate-900';
const focus =
  'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';

const FIREWALL_RULES = [
  { port: 'TCP 22', from: 'your office IP', allow: true },
  { port: 'TCP 443', from: 'anywhere', allow: true },
  { port: 'TCP 3306', from: 'anywhere', allow: false },
];

export default function FeaturesBento() {
  const [vcpu, setVcpu] = useState<number>(4);

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <style>{`
        @keyframes fb-blink { 50% { opacity: 0 } }
        .fb-cursor { animation: fb-blink 1.1s steps(1) infinite }
        @media (prefers-reduced-motion: reduce) { .fb-cursor { animation: none } }
      `}</style>

      {/* Cloud instances: the one interactive card */}
      <article className={`${card} gap-5 rounded-3xl p-6 sm:col-span-2 sm:p-8`}>
        <h3 className="text-xl font-semibold text-slate-950 dark:text-white">Cloud Instances</h3>
        <p className={`${body} max-w-md`}>
          KVM-class virtual machines with dedicated vCPU, ECC memory and full root or Administrator access.
        </p>
        <div role="group" aria-label="vCPU count" className="flex flex-wrap gap-2">
          {VCPU_OPTIONS.map((v) => {
            const on = v === vcpu;
            return (
              <button
                key={v}
                type="button"
                aria-pressed={on}
                onClick={() => setVcpu(v)}
                className={`min-h-11 cursor-pointer rounded-full border px-4 text-sm font-medium transition-colors ${focus} ${
                  on
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 bg-white text-slate-800 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:border-slate-600'
                }`}
              >
                {v} vCPU
              </button>
            );
          })}
        </div>
        <div className="mt-auto flex flex-wrap items-center gap-6 rounded-xl bg-slate-50 p-5 dark:bg-slate-900">
          <div aria-hidden="true" className="grid grid-cols-[repeat(8,16px)] gap-1.5">
            {Array.from({ length: 16 }, (_, i) => (
              <span
                key={i}
                className={`size-4 rounded transition-colors duration-200 ${
                  i < vcpu ? 'bg-blue-600 dark:bg-blue-500' : 'bg-slate-200 dark:bg-slate-800'
                }`}
              />
            ))}
          </div>
          <div className="font-mono text-[13px] leading-relaxed text-slate-900 dark:text-slate-100">
            <div>{vcpu} dedicated cores</div>
            <div className="text-slate-500 dark:text-slate-400">ECC memory, full root</div>
          </div>
        </div>
      </article>

      {/* Browser console: navy in both themes */}
      <article className="flex min-w-0 flex-col gap-4 rounded-3xl bg-[#0b1a3d] p-6 text-white sm:col-span-2 sm:p-8">
        <h3 className="text-xl font-semibold">Browser Console &amp; Desktop</h3>
        <p className="max-w-md text-sm leading-relaxed text-blue-100/75">
          Out-of-band terminal and remote desktop in the browser. Recover a locked-out server without SSH.
        </p>
        <div className="mt-auto overflow-x-auto rounded-xl border border-white/10 bg-[#060f26] p-5 font-mono text-[13px] leading-[1.75]">
          <div className="text-slate-400">$ ssh root@203.0.113.24</div>
          <div className="text-[#ff9b7a]">port 22: Connection refused</div>
          <div className="text-slate-500">console attached over the browser</div>
          <div>root@web-01:~# ufw allow 22/tcp</div>
          <div className="text-emerald-300">Rule added</div>
          <div>
            root@web-01:~#{' '}
            <span className="fb-cursor inline-block h-[15px] w-2 bg-[#e0be04] align-[-2px]" />
          </div>
        </div>
      </article>

      {/* Firewall */}
      <article className={`${card} sm:col-span-2`}>
        <h3 className={title}>Cloud Firewall</h3>
        <p className={body}>Stateful inbound and outbound rules per instance, managed from the console instead of iptables.</p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse font-mono text-[13px] text-slate-800 dark:text-slate-200">
            <caption className="sr-only">Example firewall rules</caption>
            <tbody>
              {FIREWALL_RULES.map((r) => (
                <tr key={r.port} className="border-y border-slate-100 dark:border-slate-800">
                  <td className="py-2.5 pr-3">In</td>
                  <td className="pr-3">{r.port}</td>
                  <td className="pr-3 text-slate-500 dark:text-slate-400">{r.from}</td>
                  <td className={`text-right ${r.allow ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
                    {r.allow ? 'Allow' : 'Deny'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>

      {/* IPv4 */}
      <article className={card}>
        <h3 className={title}>Dedicated Public IPv4</h3>
        <p className={body}>Every instance gets its own address, ready for DNS the moment it boots.</p>
        <div className="mt-auto font-mono text-xl font-medium tracking-tight text-blue-600 dark:text-blue-400">
          203.0.113.24
        </div>
      </article>

      {/* Snapshots */}
      <article className={card}>
        <h3 className={title}>Snapshots &amp; Backups</h3>
        <p className={body}>Up to 5 included. Roll back a bad deploy in a couple of clicks.</p>
        <ol className="mt-auto flex flex-col gap-2 text-[13px]">
          <li className="flex items-center justify-between gap-2">
            <span className="font-mono text-slate-900 dark:text-slate-100">Today 09:12</span>
            <button
              type="button"
              className={`min-h-8 cursor-pointer rounded-lg border border-slate-200 bg-white px-3 text-[13px] font-medium text-slate-800 hover:border-slate-300 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 ${focus}`}
            >
              Restore
            </button>
          </li>
          <li className="font-mono text-slate-500 dark:text-slate-400">Yesterday 22:40</li>
          <li className="font-mono text-slate-500 dark:text-slate-400">Mon 18:05</li>
        </ol>
      </article>

      {/* Block storage */}
      <article className={card}>
        <h3 className={title}>Block Storage Volumes</h3>
        <p className={body}>Attach extra SSD volumes and resize them as your data grows.</p>
        <div className="mt-auto">
          <div className="mb-2 flex justify-between font-mono text-[13px] text-slate-900 dark:text-slate-100">
            <span>vol-data</span>
            <span className="text-slate-500 dark:text-slate-400">120 / 200 GB</span>
          </div>
          <div
            role="progressbar"
            aria-label="vol-data usage"
            aria-valuenow={60}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-2.5 rounded-full bg-slate-100 dark:bg-slate-800"
          >
            <div className="h-full w-3/5 rounded-full bg-blue-600 dark:bg-blue-500" />
          </div>
        </div>
      </article>

      {/* SSH keys */}
      <article className={card}>
        <h3 className={title}>SSH Key Management</h3>
        <p className={body}>Store ED25519 and RSA keys once and they go into every new instance.</p>
        <div className="mt-auto flex flex-col gap-1.5 font-mono text-[12.5px] text-slate-900 dark:text-slate-100">
          {[
            ['laptop', 'ED25519'],
            ['ci-runner', 'RSA 4096'],
          ].map(([name, type]) => (
            <div key={name} className={`flex justify-between ${chip}`}>
              <span>{name}</span>
              <span className="text-slate-500 dark:text-slate-400">{type}</span>
            </div>
          ))}
        </div>
      </article>

      {/* Teams */}
      <article className={card}>
        <h3 className={title}>Teams &amp; Audit Logs</h3>
        <p className={body}>Role-based access and a record of every change.</p>
        <ul className="mt-auto flex flex-col gap-2 text-[13px] text-slate-800 dark:text-slate-200">
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="grid size-6 flex-none place-items-center rounded-full bg-blue-100 text-[11px] font-semibold text-blue-700 dark:bg-blue-500/20 dark:text-blue-300">SA</span>
            <span>Sara restarted <span className="font-mono">web-01</span></span>
          </li>
          <li className="flex items-center gap-2">
            <span aria-hidden="true" className="grid size-6 flex-none place-items-center rounded-full bg-amber-100 text-[11px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">IM</span>
            <span>Imran opened port 443</span>
          </li>
        </ul>
      </article>

      {/* Websites */}
      <article className={card}>
        <h3 className={title}>Managed Websites</h3>
        <p className={body}>Domains, SSL and web stacks on your own instances, from the same portal.</p>
        <div className="mt-auto flex items-center gap-2 rounded-full border border-slate-200 px-3.5 py-2 text-[13px] text-slate-900 dark:border-slate-700 dark:text-slate-100">
          <Lock aria-hidden="true" className="size-3.5 flex-none text-emerald-600 dark:text-emerald-400" />
          <span className="truncate font-mono">shop.example.com</span>
        </div>
      </article>
    </div>
  );
}
