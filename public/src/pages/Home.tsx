import { useState, useEffect } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import {
  ArrowRight,
  Server,
  Cpu,
  Check,
  Zap,
  ShieldCheck,
  ChevronRight,
  Star,
  ExternalLink,
  Camera,
  HardDrive,
  KeyRound,
  SquareTerminal,
  Users,
  Globe,
  Boxes,
  Network,
  MemoryStick,
  Gauge,
  Lock,
  Activity,
  Layers,
  Monitor,
  Rocket,
  Clock,
  Fingerprint,
  Cloud,
  Building2,
} from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { fetchVpsPlans } from '../services/pricingApi';
import AnimatedCloudTerminal from '../components/AnimatedCloudTerminal';
import { TopologyIllustration, DataCenterIllustration } from '../components/home/InfraIllustrations';

const GOOGLE_REVIEWS_URL = "https://www.google.com/maps/place/Analytical+Technical+Consulting/@41.6493404,-88.1755207,17z/data=!3m1!4b1!4m6!3m5!1s0x258bf3e100baa53b:0xdad95528ab037483!8m2!3d41.6493364!4d-88.1729458!16s%2Fg%2F11y56zr_t0?entry=ttu&g_ep=EgoyMDI2MTAyMC4wIKXMDSoASAFQAw%3D%3D";

const MONO: CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace",
};

const DEFAULT_HOME_PLANS = [
  {
    planId: 1, name: 'VPS Basic', cpu: '2 Cores', cpuCores: 2, ram: '4 GB RAM', ramGb: 4,
    storage: '120 GB SSD', storageGb: 120, storageType: 'SSD', snapshots: '1 Included Snapshot', maxSnapshots: 1,
    price: 6.99, monthlyPrice: 6.99, regularPriceMonthly: 6.99, promoPriceMonthly: 6.64, yearlyTotalPrice: 79.68,
    popular: false, tag: undefined, color: 'from-blue-500 to-cyan-500',
  },
  {
    planId: 2, name: 'VPS Pro', cpu: '4 Cores', cpuCores: 4, ram: '8 GB RAM', ramGb: 8,
    storage: '250 GB SSD', storageGb: 250, storageType: 'SSD', snapshots: '2 Included Snapshots', maxSnapshots: 2,
    price: 14.98, monthlyPrice: 14.98, regularPriceMonthly: 14.98, promoPriceMonthly: 14.23, yearlyTotalPrice: 170.76,
    popular: true, tag: 'BESTSELLER', color: 'from-blue-600 to-blue-700',
  },
  {
    planId: 3, name: 'VPS Enterprise', cpu: '8 Cores', cpuCores: 8, ram: '16 GB RAM', ramGb: 16,
    storage: '250 GB SSD', storageGb: 250, storageType: 'SSD', snapshots: '3 Included Snapshots', maxSnapshots: 3,
    price: 29.99, monthlyPrice: 29.99, regularPriceMonthly: 29.99, promoPriceMonthly: 28.49, yearlyTotalPrice: 341.88,
    popular: false, tag: 'BEST VALUE', color: 'from-slate-700 to-slate-800',
  },
  {
    planId: 4, name: 'VPS Ultra Compute', cpu: '16 Cores', cpuCores: 16, ram: '32 GB RAM', ramGb: 32,
    storage: '500 GB SSD', storageGb: 500, storageType: 'SSD', snapshots: '5 Included Snapshots', maxSnapshots: 5,
    price: 59.99, monthlyPrice: 59.99, regularPriceMonthly: 59.99, promoPriceMonthly: 56.99, yearlyTotalPrice: 683.88,
    popular: false, tag: 'HIGH COMPUTE', color: 'from-indigo-600 to-purple-600',
  },
];

const IMAGES = [
  { name: 'Ubuntu 24.04 LTS', category: 'Linux', icon: '🐧' },
  { name: 'Debian 12', category: 'Linux', icon: '🌀' },
  { name: 'AlmaLinux 9', category: 'Enterprise Linux', icon: '🛡️' },
  { name: 'Windows Server 2025', category: 'Windows', icon: '🪟' },
  { name: 'Docker Compose', category: 'Containers', icon: '🐳' },
  { name: 'aaPanel', category: 'Control panel', icon: '⚡' },
  { name: 'Nginx', category: 'Web server', icon: '🚀' },
  { name: 'Node.js LTS', category: 'Runtime', icon: '🟢' },
  { name: 'PostgreSQL', category: 'Database', icon: '🐘' },
];

const BUILDING_BLOCKS = [
  {
    icon: Server, group: 'Compute', title: 'Cloud Instances',
    desc: 'KVM-class virtual machines with dedicated vCPU, ECC memory and full root or Administrator access.',
    meta: '2 – 16 vCPU',
  },
  {
    icon: HardDrive, group: 'Storage', title: 'Block Storage Volumes',
    desc: 'Attach extra SSD volumes to any instance and resize as your data grows, independent of compute.',
    meta: 'SSD-backed',
  },
  {
    icon: Camera, group: 'Storage', title: 'Snapshots & Backups',
    desc: 'Point-in-time snapshots included with every plan. Roll back a bad deploy in a couple of clicks.',
    meta: 'Up to 5 included',
  },
  {
    icon: ShieldCheck, group: 'Networking', title: 'Cloud Firewall',
    desc: 'Stateful inbound and outbound rules per instance, managed from the console instead of iptables.',
    meta: 'Per-instance rules',
  },
  {
    icon: Network, group: 'Networking', title: 'Dedicated Public IPv4',
    desc: 'Every instance gets its own public address from our IP pool, ready for DNS the moment it boots.',
    meta: '1 IPv4 included',
  },
  {
    icon: KeyRound, group: 'Access', title: 'SSH Key Management',
    desc: 'Store ED25519 and RSA keys once and inject them into new instances automatically at provision time.',
    meta: 'ED25519 / RSA',
  },
  {
    icon: SquareTerminal, group: 'Access', title: 'Browser Console & Desktop',
    desc: 'Out-of-band terminal and remote desktop in the browser. Recover a locked-out server without SSH.',
    meta: 'No client needed',
  },
  {
    icon: Users, group: 'Governance', title: 'Teams & Audit Logs',
    desc: 'Invite teammates into a shared workspace, with role-based access and a full activity trail.',
    meta: 'Role-based access',
  },
  {
    icon: Globe, group: 'Platform', title: 'Managed Websites',
    desc: 'Host sites on your own instances with domains, SSL and web stacks handled from the same portal.',
    meta: 'Auto SSL',
  },
];

const STACK_LAYERS = [
  { label: 'Your workloads', detail: 'Apps · APIs · databases · CI runners', icon: Boxes, tone: 'bg-blue-600 text-white border-blue-500' },
  { label: 'Images & 1-click stacks', detail: 'Ubuntu · Debian · AlmaLinux · Windows · Docker', icon: Layers, tone: 'bg-white text-slate-900 border-slate-200 dark:bg-slate-900 dark:text-white dark:border-slate-700' },
  { label: 'Compute · Storage · Network', detail: 'vCPU · ECC RAM · SSD volumes · IPv4 · firewall', icon: Cpu, tone: 'bg-white text-slate-900 border-slate-200 dark:bg-slate-900 dark:text-white dark:border-slate-700' },
  { label: 'Virtualization layer', detail: 'Hardware-isolated hypervisor with automated provisioning', icon: Server, tone: 'bg-white text-slate-900 border-slate-200 dark:bg-slate-900 dark:text-white dark:border-slate-700' },
  { label: 'ATC data center', detail: 'Redundant power · monitored hardware · physical security', icon: Building2, tone: 'bg-[#0b1a3d] text-white border-[#0b1a3d] dark:bg-black' },
];

const DEPLOY_STEPS = [
  { n: '01', title: 'Choose an image', desc: 'Pick a Linux or Windows image, or a 1-click stack like Docker or aaPanel.', icon: Layers },
  { n: '02', title: 'Size the instance', desc: 'Select vCPU, memory and SSD. Add volumes, SSH keys and firewall rules.', icon: Gauge },
  { n: '03', title: 'Deploy & connect', desc: 'Your server boots with a public IP in under a minute. SSH in or open the web console.', icon: Rocket },
];

const mapPlans = (dbPlans: any[]) =>
  dbPlans.map((p, idx) => {
    const reg = Number(p.monthlyPrice) || 6.99;
    const promo = Number((reg * 0.95).toFixed(2));
    const yearlyTotal = Number((promo * 12).toFixed(2));

    let tag: string | undefined = undefined;
    if (p.name.includes('Pro')) tag = 'BESTSELLER';
    else if (p.name.includes('Enterprise')) tag = 'BEST VALUE';
    else if (p.name.includes('Ultra')) tag = 'HIGH COMPUTE';

    const snapCount = (p.maxSnapshots && p.maxSnapshots > 1)
      ? p.maxSnapshots
      : p.name?.includes('Ultra') ? 5
      : p.name?.includes('Enterprise') ? 3
      : p.name?.includes('Pro') ? 2
      : (idx === 3 ? 5 : idx === 2 ? 3 : idx === 1 ? 2 : 1);

    return {
      planId: p.planId,
      name: p.name,
      cpu: `${p.cpuCores} Cores`,
      cpuCores: p.cpuCores,
      ram: `${p.ramGb} GB RAM`,
      ramGb: p.ramGb,
      storage: p.storageGb >= 1000 ? `${p.storageGb >= 1024 && p.storageGb % 1024 === 0 ? p.storageGb / 1024 : Math.round(p.storageGb / 1000)} TB SSD` : `${p.storageGb} GB SSD`,
      storageGb: p.storageGb,
      storageType: p.storageType || 'SSD',
      snapshots: `${snapCount} Included Snapshot${snapCount > 1 ? 's' : ''}`,
      maxSnapshots: snapCount,
      price: reg,
      monthlyPrice: reg,
      regularPriceMonthly: reg,
      promoPriceMonthly: promo,
      yearlyTotalPrice: yearlyTotal,
      popular: idx === 1 || p.name.toLowerCase().includes('pro'),
      tag,
      color: idx === 0 ? 'from-blue-500 to-cyan-500' : idx === 1 ? 'from-blue-600 to-blue-700' : idx === 2 ? 'from-slate-700 to-slate-800' : 'from-indigo-600 to-purple-600',
    };
  });

/** Short machine-style identifier shown on each plan card, e.g. "atc.c4-m8". */
const instanceType = (plan: any) => `atc.c${plan.cpuCores}-m${plan.ramGb}`;

function SectionEyebrow({ children }: { children: ReactNode }) {
  return (
    <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-blue-600 dark:text-blue-400">
      <span className="h-0.5 w-6 rounded-full bg-[#e0be04]" />
      {children}
    </div>
  );
}

export default function Home() {
  const navigate = useNavigate();
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'annually'>('annually');
  const [plans, setPlans] = useState<any[]>(DEFAULT_HOME_PLANS);
  const [selectedPlanId, setSelectedPlanId] = useState<number>(2);

  useEffect(() => {
    fetchVpsPlans()
      .then((dbPlans) => {
        if (Array.isArray(dbPlans) && dbPlans.length > 0) setPlans(mapPlans(dbPlans));
      })
      .catch((err) => {
        console.warn('Could not load live plans for home page, using defaults:', err?.message);
      });
  }, []);

  const handleConfigure = (plan: any) => {
    setSelectedPlanId(plan.planId);
    navigate('/configure', {
      state: {
        selectedPlan: plan,
        initialTerm: billingCycle === 'monthly' ? '1m' : '12m',
      },
    });
  };

  return (
    <div className="min-h-screen bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans selection:bg-blue-600 selection:text-white">

      {/* ───────────────────────── 1. HERO ───────────────────────── */}
      <section className="relative overflow-hidden bg-[linear-gradient(160deg,#0a1633_0%,#0d2150_55%,#0b1a3d_100%)] text-white">
        {/* blueprint grid */}
        <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.08)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.08)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_0%,#000_55%,transparent_100%)] pointer-events-none" />
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[900px] h-[500px] bg-[#3f88ca]/30 rounded-full blur-[120px] pointer-events-none" />
        <div className="absolute top-1/2 -right-40 w-[420px] h-[420px] bg-[#f6d407]/10 rounded-full blur-[110px] pointer-events-none" />
        <div className="absolute bottom-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-blue-500/50 to-transparent" />

        <div className="max-w-7xl mx-auto px-6 relative z-10 pt-16 sm:pt-24 pb-20 sm:pb-28 grid lg:grid-cols-12 gap-14 lg:gap-10 items-center">
          <div className="lg:col-span-6 space-y-8 text-center lg:text-left">
            <Link
              to="/pricing"
              className="group inline-flex items-center gap-2.5 rounded-full border border-white/10 bg-white/5 pl-1.5 pr-4 py-1 text-xs text-slate-300 hover:border-blue-400/50 transition-colors"
            >
              <span className="rounded-full bg-[#f6d407] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#0b1a3d]">IaaS</span>
              <span>Compute, storage &amp; networking on demand</span>
              <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:translate-x-0.5 transition-transform" />
            </Link>

            <h1 className="text-4xl sm:text-5xl xl:text-[3.5rem] font-semibold leading-[1.08] tracking-tight">
              Cloud infrastructure{' '}
              <span className="bg-gradient-to-r from-sky-300 via-blue-200 to-amber-200 bg-clip-text text-transparent">
                for everything you run.
              </span>
            </h1>

            <p className="text-blue-100/70 text-base sm:text-lg max-w-xl mx-auto lg:mx-0 leading-relaxed">
              Provision cloud instances, attach block storage, lock down networking and manage your whole fleet from one console.
              Pay a predictable monthly price for dedicated resources, with no surprise egress or hidden fees.
            </p>

            <div className="flex flex-col sm:flex-row items-center justify-center lg:justify-start gap-3">
              <Link
                to="/configure"
                className="w-full sm:w-auto px-7 py-3.5 rounded-lg bg-blue-600 text-white font-semibold text-sm shadow-lg shadow-blue-600/30 hover:bg-blue-500 transition-colors flex items-center justify-center gap-2 group"
              >
                Deploy an instance
                <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
              </Link>
              <Link
                to="/contact"
                className="w-full sm:w-auto px-7 py-3.5 rounded-lg border border-white/15 bg-white/5 text-sm font-semibold text-white hover:bg-white/10 transition-colors text-center"
              >
                Talk to an engineer
              </Link>
            </div>

            <div className="flex flex-wrap items-center justify-center lg:justify-start gap-x-6 gap-y-3 text-xs text-slate-400">
              {['Provisioned in < 60 seconds', 'Full root & Administrator access', 'Cancel any time'].map((t) => (
                <span key={t} className="flex items-center gap-2">
                  <Check className="w-3.5 h-3.5 text-emerald-400 stroke-[3]" /> {t}
                </span>
              ))}
            </div>
          </div>

          {/* Right: live console */}
          <div className="lg:col-span-6">
            <div className="relative">
              <div className="absolute -inset-4 bg-gradient-to-tr from-blue-600/20 via-transparent to-cyan-400/10 rounded-[28px] blur-2xl" />
              <div className="relative rounded-2xl border border-white/10 bg-[#0b1a3d]/70 backdrop-blur p-3 shadow-2xl shadow-black/40">
                {/* window chrome */}
                <div className="flex items-center justify-between px-2 pb-3">
                  <div className="flex items-center gap-2 text-[11px] text-slate-400" style={MONO}>
                    <Activity className="w-3.5 h-3.5 text-emerald-400" />
                    console.atc / instances / us-01
                  </div>
                  <a
                    href={GOOGLE_REVIEWS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 text-[11px] text-slate-300 hover:text-white transition-colors"
                    title="View Analytical Technical Consulting on Google Reviews"
                  >
                    <span className="flex">
                      {[...Array(5)].map((_, i) => (
                        <Star key={i} className="w-3 h-3 fill-amber-400 text-amber-400" />
                      ))}
                    </span>
                    <span className="font-semibold">5.0</span>
                    <span className="text-slate-500">Google</span>
                    <ExternalLink className="w-3 h-3 text-slate-500" />
                  </a>
                </div>

                <AnimatedCloudTerminal />

                {/* telemetry tiles */}
                <div className="grid grid-cols-3 gap-2 mt-3">
                  {[
                    { k: 'vCPU', v: '4 cores', icon: Cpu },
                    { k: 'Memory', v: '8 GB ECC', icon: MemoryStick },
                    { k: 'Disk', v: '250 GB SSD', icon: HardDrive },
                  ].map(({ k, v, icon: Icon }) => (
                    <div key={k} className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5">
                      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-slate-500">
                        <Icon className="w-3 h-3" /> {k}
                      </div>
                      <div className="mt-1 text-sm font-semibold text-white" style={MONO}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* platform facts strip */}
        <div className="relative z-10 border-t border-white/10 bg-[#081430]/40">
          <div className="max-w-7xl mx-auto px-6 grid grid-cols-2 lg:grid-cols-4 lg:divide-x divide-white/10">
            {[
              { v: '99.9%', k: 'Uptime SLA' },
              { v: '< 60s', k: 'Instance provisioning' },
              { v: '100%', k: 'SSD-backed storage' },
              { v: '24/7', k: 'Infrastructure monitoring' },
            ].map((s) => (
              <div key={s.k} className="py-6 px-4 sm:px-8 text-center lg:text-left">
                <div className="h-0.5 w-6 rounded-full bg-[#f6d407] mb-3 mx-auto lg:mx-0" />
                <div className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">{s.v}</div>
                <div className="text-xs text-blue-100/60 mt-1">{s.k}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ───────────────────────── 2. BUILDING BLOCKS ───────────────────────── */}
      <section className="py-24 sm:py-28">
        <div className="max-w-7xl mx-auto px-6">
          <div className="grid lg:grid-cols-12 gap-10 items-center mb-14">
            <div className="lg:col-span-5 space-y-4 min-w-0">
              <SectionEyebrow>Infrastructure primitives</SectionEyebrow>
              <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight">
                Every building block you need to run production.
              </h2>
              <p className="text-slate-600 dark:text-slate-400 leading-relaxed">
                Compute, storage, networking and access control are separate, composable services. Start with one instance and
                add volumes, firewall rules, keys and teammates as your stack grows.
              </p>
            </div>
            <div className="lg:col-span-7 min-w-0">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-3 sm:p-4 shadow-[0_20px_60px_-30px_rgba(46,117,181,0.45)]">
                <TopologyIllustration className="w-full h-auto" />
              </div>
            </div>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-px bg-slate-200 dark:bg-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
            {BUILDING_BLOCKS.map(({ icon: Icon, group, title, desc, meta }) => (
              <div
                key={title}
                className="group relative p-7 bg-white dark:bg-slate-950 hover:bg-slate-50 dark:hover:bg-slate-900/60 transition-colors"
              >
                <div className="flex items-start justify-between">
                  <div className="w-10 h-10 rounded-lg bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center ring-1 ring-blue-100 dark:ring-blue-500/20 group-hover:bg-blue-600 group-hover:text-white transition-colors">
                    <Icon className="w-5 h-5" />
                  </div>
                  <span className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">{group}</span>
                </div>
                <h3 className="mt-5 text-base font-semibold text-slate-950 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 leading-relaxed">{desc}</p>
                <div className="mt-5 inline-flex items-center gap-1.5 rounded-md bg-slate-100 dark:bg-slate-800 px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300" style={MONO}>
                  {meta}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ───────────────────────── 3. ARCHITECTURE + DEPLOY FLOW ───────────────────────── */}
      <section className="bg-[#f4f7fc] dark:bg-slate-900/40 border-y border-slate-200 dark:border-slate-800 py-24 sm:py-28">
        <div className="max-w-7xl mx-auto px-6 grid lg:grid-cols-2 gap-16 items-center">
          {/* stack diagram */}
          <div className="min-w-0">
            <SectionEyebrow>How it fits together</SectionEyebrow>
            <h2 className="mt-4 text-3xl sm:text-4xl font-semibold tracking-tight">
              We run the hardware. You run the software.
            </h2>
            <p className="mt-4 text-slate-600 dark:text-slate-400 leading-relaxed max-w-lg">
              ATC owns and operates everything from the data center floor up to the hypervisor. You get clean,
              isolated virtual hardware and complete control from the operating system upward.
            </p>

            <div className="mt-10 space-y-2.5">
              {STACK_LAYERS.map(({ label, detail, icon: Icon, tone }, i) => (
                <div
                  key={label}
                  className={`flex items-center gap-4 rounded-xl border px-5 py-4 shadow-xs ${tone}`}
                  style={{ marginLeft: `${i * 8}px`, marginRight: `${(STACK_LAYERS.length - 1 - i) * 8}px` }}
                >
                  <Icon className="w-5 h-5 shrink-0 opacity-80" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold">{label}</div>
                    <div className="text-xs opacity-70 truncate">{detail}</div>
                  </div>
                  <span className="ml-auto text-[10px] font-semibold uppercase tracking-wider opacity-60 hidden sm:block">
                    {i < 2 ? 'You manage' : 'ATC manages'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* deploy steps */}
          <div className="min-w-0 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 p-6 sm:p-10 shadow-xl shadow-slate-900/5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
              <Clock className="w-4 h-4 text-blue-600" /> From sign-up to SSH in about a minute
            </div>
            <ol className="mt-8 relative">
              <span className="absolute left-[19px] top-2 bottom-2 w-px bg-slate-200 dark:bg-slate-800" />
              {DEPLOY_STEPS.map(({ n, title, desc, icon: Icon }) => (
                <li key={n} className="relative flex gap-5 pb-8 last:pb-0">
                  <div className="relative z-10 w-10 h-10 shrink-0 rounded-full bg-white dark:bg-slate-950 border-2 border-blue-600 text-blue-600 flex items-center justify-center">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold text-slate-400" style={MONO}>STEP {n}</div>
                    <div className="text-base font-semibold text-slate-950 dark:text-white mt-0.5">{title}</div>
                    <p className="text-sm text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">{desc}</p>
                  </div>
                </li>
              ))}
            </ol>

            <div className="mt-8 rounded-lg bg-slate-950 border border-slate-800 p-4 text-[12px] leading-relaxed text-slate-300" style={MONO}>
              <div className="text-slate-500"># your instance is live</div>
              <div><span className="text-emerald-400">$</span> ssh root@&lt;your-public-ip&gt;</div>
              <div className="text-sky-300">Welcome to Ubuntu 24.04 LTS</div>
            </div>

            <Link
              to="/configure"
              className="mt-8 inline-flex items-center gap-2 text-sm font-semibold text-blue-600 dark:text-blue-400 hover:gap-3 transition-all"
            >
              Start configuring <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* ───────────────────────── 4. COMPUTE PRICING ───────────────────────── */}
      <section className="py-24 sm:py-28">
        <div className="max-w-7xl mx-auto px-6">
          <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-8 mb-12">
            <div className="space-y-4 max-w-2xl">
              <SectionEyebrow>Compute instances</SectionEyebrow>
              <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight">Predictable pricing per instance.</h2>
              <p className="text-slate-600 dark:text-slate-400">
                Dedicated vCPU, memory and SSD with snapshots and a public IPv4 included. Choose a size, then customise
                the image, volumes and term on the next screen.
              </p>
            </div>

            {/* billing switch */}
            <div className="inline-flex self-start lg:self-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 p-1">
              {(['monthly', 'annually'] as const).map((cycle) => (
                <button
                  key={cycle}
                  type="button"
                  onClick={() => setBillingCycle(cycle)}
                  className={`px-4 py-2 rounded-md text-xs font-semibold transition-colors cursor-pointer ${
                    billingCycle === cycle
                      ? 'bg-white dark:bg-slate-800 text-slate-950 dark:text-white shadow-xs'
                      : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {cycle === 'monthly' ? 'Monthly' : 'Annually'}
                  {cycle === 'annually' && (
                    <span className="ml-1.5 text-[10px] text-emerald-600 dark:text-emerald-400">−5%</span>
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 items-stretch">
            {plans.map((plan) => {
              const isSelected = selectedPlanId === plan.planId;
              const displayPrice = billingCycle === 'annually' ? plan.promoPriceMonthly : plan.regularPriceMonthly;

              return (
                <div
                  key={plan.planId ?? plan.name}
                  onClick={() => setSelectedPlanId(plan.planId)}
                  className={`relative flex flex-col rounded-2xl p-6 cursor-pointer select-none transition-all duration-200 ${
                    isSelected
                      ? 'bg-[#0b1a3d] text-white border border-[#0b1a3d] dark:border-blue-500 shadow-2xl shadow-blue-900/30 lg:-translate-y-2'
                      : 'bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between min-h-[22px]">
                    <span
                      className={`text-[11px] ${isSelected ? 'text-blue-200/70' : 'text-slate-500'}`}
                      style={MONO}
                    >
                      {instanceType(plan)}
                    </span>
                    {plan.tag && (
                      <span className={`text-[9px] font-bold tracking-wider uppercase px-2 py-0.5 rounded ${
                        isSelected ? 'bg-[#f6d407] text-[#0b1a3d]' : 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300'
                      }`}>
                        {plan.tag}
                      </span>
                    )}
                  </div>

                  <h3 className={`mt-3 text-lg font-semibold ${isSelected ? 'text-white' : 'text-slate-950 dark:text-white'}`}>
                    {plan.name}
                  </h3>

                  <div className="mt-4 flex items-baseline gap-1">
                    <span className="text-4xl font-semibold tracking-tight">${Number(displayPrice).toFixed(2)}</span>
                    <span className={`text-xs ${isSelected ? 'text-slate-400' : 'text-slate-500'}`}>/ mo</span>
                  </div>
                  <p className={`text-[11px] mt-1 ${billingCycle === 'annually' ? 'text-emerald-500' : isSelected ? 'text-slate-400' : 'text-slate-500'}`}>
                    {billingCycle === 'annually'
                      ? `Billed annually ($${Number(plan.yearlyTotalPrice).toFixed(2)}/yr)`
                      : 'Billed monthly, cancel anytime'}
                  </p>

                  <dl className={`mt-6 grid grid-cols-2 gap-px rounded-lg overflow-hidden text-xs ${isSelected ? 'bg-white/10' : 'bg-slate-200 dark:bg-slate-800'}`}>
                    {[
                      { k: 'vCPU', v: plan.cpuCores, icon: Cpu },
                      { k: 'Memory', v: `${plan.ramGb} GB`, icon: MemoryStick },
                      { k: 'SSD', v: plan.storage.replace(' SSD', ''), icon: HardDrive },
                      { k: 'Snapshots', v: plan.maxSnapshots, icon: Camera },
                    ].map(({ k, v, icon: Icon }) => (
                      <div key={k} className={`p-3 ${isSelected ? 'bg-[#10234f]' : 'bg-white dark:bg-slate-950'}`}>
                        <dt className={`flex items-center gap-1 text-[10px] uppercase tracking-wider ${isSelected ? 'text-slate-400' : 'text-slate-500'}`}>
                          <Icon className="w-3 h-3" /> {k}
                        </dt>
                        <dd className="mt-1 text-sm font-semibold" style={MONO}>{v}</dd>
                      </div>
                    ))}
                  </dl>

                  <ul className={`mt-5 space-y-2 text-xs ${isSelected ? 'text-slate-300' : 'text-slate-600 dark:text-slate-400'}`}>
                    {['Dedicated public IPv4', 'Full root access', 'Cloud firewall & web console'].map((f) => (
                      <li key={f} className="flex items-center gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-500 stroke-[3]" /> {f}
                      </li>
                    ))}
                  </ul>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleConfigure(plan);
                    }}
                    className={`mt-6 w-full py-3 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer ${
                      isSelected
                        ? 'bg-blue-600 text-white hover:bg-blue-500'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    Deploy this instance <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="mt-8 text-center">
            <Link to="/pricing" className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-300 hover:text-blue-600">
              Compare all plans and add-ons <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </section>

      {/* ───────────────────────── 5. IMAGES MARKETPLACE ───────────────────────── */}
      <section className="pb-24 sm:pb-28">
        <div className="max-w-7xl mx-auto px-6">
          <div className="rounded-3xl border border-slate-200 dark:border-slate-800 bg-gradient-to-br from-[#eef4fb] via-white to-[#fffbe6] dark:from-slate-900 dark:to-slate-950 p-8 sm:p-12 grid lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-4 space-y-4">
              <SectionEyebrow>Images &amp; 1-click stacks</SectionEyebrow>
              <h2 className="text-2xl sm:text-3xl font-semibold tracking-tight">Boot straight into the stack you need.</h2>
              <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                Start from a clean operating system or a pre-configured application image. Everything is patched and ready on first boot.
              </p>
            </div>
            <div className="lg:col-span-8 grid grid-cols-2 sm:grid-cols-3 gap-3">
              {IMAGES.map((img) => (
                <div
                  key={img.name}
                  className="flex items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 hover:border-blue-400 dark:hover:border-blue-500 transition-colors"
                >
                  <span className="text-xl leading-none">{img.icon}</span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{img.name}</div>
                    <div className="text-[11px] text-slate-500">{img.category}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ───────────────────────── 6. SECURITY & OPERATIONS ───────────────────────── */}
      <section className="bg-[linear-gradient(160deg,#0a1633_0%,#0d2150_55%,#0b1a3d_100%)] text-white py-24 sm:py-28 relative overflow-hidden">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.06)_1px,transparent_1px)] bg-[size:48px_48px] pointer-events-none" />
        <div className="max-w-7xl mx-auto px-6 relative">
          <div className="max-w-2xl space-y-4 mb-14">
            <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-blue-400">
              <span className="h-0.5 w-6 rounded-full bg-[#f6d407]" /> Security &amp; operations
            </div>
            <h2 className="text-3xl sm:text-4xl font-semibold tracking-tight">Secure by default, observable end to end.</h2>
            <p className="text-blue-100/70">
              Isolation, access control and audit trails are built into the platform, not sold as extras.
            </p>
          </div>

          <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-px bg-white/10 rounded-2xl overflow-hidden">
            {[
              { icon: Lock, title: 'Tenant isolation', desc: 'Every instance runs on hardware-isolated virtualization with segmented virtual networking.' },
              { icon: Fingerprint, title: 'Account protection', desc: 'Failed-login alerts with IP and device details, automatic lockout and re-authentication for sensitive actions.' },
              { icon: Activity, title: 'Audit & activity logs', desc: 'Every power action, config change and team event is recorded and searchable from the console.' },
              { icon: Zap, title: 'Encrypted checkout', desc: 'Payments are processed through a PCI-DSS Level 1 provider. Card data never touches our servers.' },
            ].map(({ icon: Icon, title, desc }) => (
              <div key={title} className="bg-[#0d1f4a] p-7 hover:bg-[#112757] transition-colors">
                <Icon className="w-5 h-5 text-[#f6d407]" />
                <h3 className="mt-5 font-semibold">{title}</h3>
                <p className="mt-2 text-sm text-blue-100/60 leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>

          <div className="mt-6 grid sm:grid-cols-3 gap-4">
            {[
              { icon: Monitor, t: 'Browser-based console & remote desktop' },
              { icon: Cloud, t: 'Snapshots before every risky change' },
              { icon: Users, t: 'Shared workspaces for your whole team' },
            ].map(({ icon: Icon, t }) => (
              <div key={t} className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-5 py-4 text-sm text-slate-300">
                <Icon className="w-4 h-4 text-blue-400 shrink-0" /> {t}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ───────────────────────── 7. CTA ───────────────────────── */}
      <section className="py-24 sm:py-28">
        <div className="max-w-7xl mx-auto px-6">
          <div className="relative overflow-hidden rounded-3xl bg-[linear-gradient(135deg,#0d2150_0%,#163a7a_60%,#1d4d94_100%)] text-white grid lg:grid-cols-2 items-center">
            <div className="absolute -bottom-32 -left-20 w-96 h-96 bg-[#f6d407]/10 rounded-full blur-3xl pointer-events-none" />
            <div className="relative p-10 sm:p-14 space-y-6 min-w-0">
              <div className="inline-flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#f6d407]">
                <span className="h-0.5 w-6 rounded-full bg-[#f6d407]" /> Get started
              </div>
              <h2 className="text-3xl sm:text-5xl font-semibold tracking-tight leading-tight">
                Your next server is <span className="text-[#f6d407]">60 seconds</span> away.
              </h2>
              <p className="text-blue-100/75 max-w-lg">
                Deploy a cloud instance now, or work with our infrastructure team on dedicated hardware,
                private multi-node clusters and custom configurations.
              </p>
              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <Link
                  to="/configure"
                  className="w-full sm:w-auto px-7 py-3.5 rounded-lg bg-[#f6d407] text-[#0b1a3d] font-semibold text-sm shadow-lg shadow-black/20 hover:bg-[#ffe234] transition-colors flex items-center justify-center gap-2"
                >
                  Deploy an instance <ArrowRight className="w-4 h-4" />
                </Link>
                <Link
                  to="/contact"
                  className="w-full sm:w-auto px-7 py-3.5 rounded-lg border border-white/25 text-sm font-semibold text-white hover:bg-white/10 transition-colors text-center"
                >
                  Contact infrastructure team
                </Link>
              </div>
            </div>
            <div className="relative min-w-0 px-6 pb-8 lg:p-8">
              <DataCenterIllustration className="w-full h-auto max-w-[560px] mx-auto" />
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
