import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { fetchVpsPlans, type VPSPlan, getRatesForPlan, calculatePlanCustomPrice } from '../services/pricingApi';
import { ArrowRight, Camera, Check, ChevronRight, Cpu, HardDrive, MemoryStick, ShieldCheck } from 'lucide-react';
import { CtaBand, Faq, MONO, PHI_SPLIT, PageHero, SECTION_Y, SectionHeader } from '../components/marketing/Marketing';

interface ExtendedPlan extends VPSPlan {
  tag?: string;
  promoSaveText?: string;
  promoPriceMonthly?: number;
  regularPriceMonthly?: number;
  yearlyTotalPrice?: number;
}

// Helper to format and enrich database plans for frontend presentation
const enrichDbPlan = (plan: VPSPlan): ExtendedPlan => {
  const regular = Number(plan.monthlyPrice) || 0;
  const promo = Number((regular * 0.95).toFixed(2)); // 5% discount for 1-year billing
  const yearlyTotal = Number((promo * 12).toFixed(2));

  let tag: string | undefined;
  if (plan.planId === 2) tag = 'BESTSELLER';
  else if (plan.planId === 3) tag = 'BEST VALUE';
  else if (plan.planId === 4) tag = 'HIGH COMPUTE';

  // Resolve snapshot count accurately based on plan tier (Basic: 1, Pro: 2, Enterprise: 3, Ultra: 5)
  let resolvedSnapshots = plan.maxSnapshots;
  if (!resolvedSnapshots || resolvedSnapshots <= 1) {
    const n = (plan.name || '').toLowerCase();
    if (n.includes('ultra') || plan.planId === 4) resolvedSnapshots = 5;
    else if (n.includes('enterprise') || plan.planId === 3) resolvedSnapshots = 3;
    else if (n.includes('pro') || plan.planId === 2) resolvedSnapshots = 2;
    else resolvedSnapshots = 1;
  }

  return {
    ...plan,
    maxSnapshots: resolvedSnapshots,
    monthlyPrice: regular,
    regularPriceMonthly: regular,
    promoPriceMonthly: promo,
    yearlyTotalPrice: yearlyTotal,
    promoSaveText: 'Save 5%',
    tag,
  };
};

// Standard Database Fallback if Network/API is offline
const DEFAULT_FALLBACK_PLANS: ExtendedPlan[] = [
  enrichDbPlan({
    planId: 1,
    name: 'VPS Basic',
    cpuCores: 2,
    ramGb: 4,
    storageGb: 120,
    storageType: 'SSD',
    bandwidthMbps: 1000,
    ipv4Addresses: 1,
    backupEnabled: false,
    snapshotEnabled: true,
    maxSnapshots: 1,
    monthlyPrice: 6.99,
    currency: 'USD',
    isActive: true,
  }),
  enrichDbPlan({
    planId: 2,
    name: 'VPS Pro',
    cpuCores: 4,
    ramGb: 8,
    storageGb: 250,
    storageType: 'SSD',
    bandwidthMbps: 2000,
    ipv4Addresses: 1,
    backupEnabled: true,
    snapshotEnabled: true,
    maxSnapshots: 2,
    monthlyPrice: 14.98,
    currency: 'USD',
    isActive: true,
  }),
  enrichDbPlan({
    planId: 3,
    name: 'VPS Enterprise',
    cpuCores: 8,
    ramGb: 16,
    storageGb: 250,
    storageType: 'SSD',
    bandwidthMbps: 5000,
    ipv4Addresses: 2,
    backupEnabled: true,
    snapshotEnabled: true,
    maxSnapshots: 3,
    monthlyPrice: 29.99,
    currency: 'USD',
    isActive: true,
  }),
  enrichDbPlan({
    planId: 4,
    name: 'VPS Ultra Compute',
    cpuCores: 16,
    ramGb: 32,
    storageGb: 500,
    storageType: 'SSD',
    bandwidthMbps: 10000,
    ipv4Addresses: 2,
    backupEnabled: true,
    snapshotEnabled: true,
    maxSnapshots: 5,
    monthlyPrice: 59.99,
    currency: 'USD',
    isActive: true,
  }),
];

export default function Pricing() {
  const navigate = useNavigate();
  const [plans, setPlans] = useState<ExtendedPlan[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('yearly');

  // Selected base plan for the custom calculator
  const [selectedBasePlanId, setSelectedBasePlanId] = useState<number>(2); // Default to VPS Pro

  // Custom Builder States
  const [cpu, setCpu] = useState<number>(4);
  const [ram, setRam] = useState<number>(8);
  const [storage, setStorage] = useState<number>(250);

  const activeBasePlan = plans.find((p) => p.planId === selectedBasePlanId) || plans[0] || DEFAULT_FALLBACK_PLANS[1];

  // Sync builder sliders when user selects a different base plan
  const handleChooseBasePlan = (plan: ExtendedPlan) => {
    setSelectedBasePlanId(plan.planId);
    setCpu(plan.cpuCores);
    setRam(plan.ramGb);
    setStorage(plan.storageGb);
  };

  useEffect(() => {
    const loadPlans = async () => {
      try {
        const data = await fetchVpsPlans();
        if (Array.isArray(data) && data.length > 0) {
          const enriched = data.map(enrichDbPlan);
          setPlans(enriched);
          const defaultPlan = enriched.find((p) => p.planId === selectedBasePlanId) || enriched[0];
          if (defaultPlan) {
            setCpu(defaultPlan.cpuCores);
            setRam(defaultPlan.ramGb);
            setStorage(defaultPlan.storageGb);
          }
        } else {
          setPlans(DEFAULT_FALLBACK_PLANS);
        }
      } catch {
        setPlans(DEFAULT_FALLBACK_PLANS);
      } finally {
        setLoading(false);
      }
    };

    loadPlans();
  }, []);

  const customCalc = calculatePlanCustomPrice(activeBasePlan, {
    cpuCores: cpu,
    ramGb: ram,
    storageGb: storage,
  });

  const calculateCustomMonthly = () => customCalc.totalMonthlyPrice;

  const handleSelectPreset = (plan: ExtendedPlan) => {
    navigate('/configure', {
      state: {
        selectedPlan: plan,
        initialTerm: billingCycle === 'monthly' ? '1m' : '12m',
      },
    });
  };

  const handleSelectCustom = () => {
    const isCustomized = cpu > activeBasePlan.cpuCores || ram > activeBasePlan.ramGb || storage > activeBasePlan.storageGb;
    const customMonthly = calculateCustomMonthly();
    const customPlan: ExtendedPlan = {
      ...activeBasePlan,
      name: isCustomized ? `${activeBasePlan.name} (Customized)` : activeBasePlan.name,
      cpuCores: cpu,
      ramGb: ram,
      storageGb: storage,
      storageType: 'SSD',
      monthlyPrice: customMonthly,
      regularPriceMonthly: customMonthly,
      promoPriceMonthly: Number((customMonthly * 0.95).toFixed(2)),
      currency: 'USD',
      isActive: true,
      tag: isCustomized ? 'CUSTOM' : activeBasePlan.tag,
    };
    navigate('/configure', { state: { selectedPlan: customPlan } });
  };

  const secondaryStorage = (plan: ExtendedPlan) => {
    const secGb =
      plan.planId === 4 ? 1000 :
      plan.planId === 3 ? 500 :
      plan.planId === 2 ? 250 :
      plan.planId === 1 ? 125 :
      plan.storageGb;
    return secGb >= 1000 ? '1 TB' : `${secGb} GB`;
  };

  const storageLabel = (gb: number) =>
    gb >= 1000 ? `${(gb / 1000).toFixed(gb % 1000 === 0 ? 0 : 1)} TB` : `${gb} GB`;

  const badgeLabel = (tag?: string) =>
    tag === 'BESTSELLER' ? 'Most popular' : tag === 'BEST VALUE' ? 'Best value' : tag === 'HIGH COMPUTE' ? 'Most compute' : tag;

  const customTotal = billingCycle === 'yearly' ? calculateCustomMonthly() * 0.95 : calculateCustomMonthly();

  const billingToggle = (
    <div role="group" aria-label="Billing period" className="inline-flex rounded-full border border-white/15 bg-white/5 p-1 backdrop-blur">
      {(['monthly', 'yearly'] as const).map((cycle) => (
        <button
          key={cycle}
          type="button"
          aria-pressed={billingCycle === cycle}
          onClick={() => setBillingCycle(cycle)}
          className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-full px-5 text-sm font-semibold transition-colors ${
            billingCycle === cycle ? 'bg-white text-[#0b1a3d] shadow' : 'text-blue-100/80 hover:text-white'
          }`}
        >
          {cycle === 'monthly' ? 'Monthly' : '1-year term'}
          {cycle === 'yearly' && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${billingCycle === 'yearly' ? 'bg-[#f6d407] text-[#0b1a3d]' : 'bg-white/10 text-[#f6d407]'}`}>
              Save 5%
            </span>
          )}
        </button>
      ))}
    </div>
  );

  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100 font-sans selection:bg-blue-600 selection:text-white">
      <PageHero
        badge="Pricing"
        title="Simple, predictable"
        accent="VPS pricing."
        actions={billingToggle}
      >
        Full virtualization, dedicated resources and high-speed SSD storage. A public IPv4, firewall and browser
        console come with every plan.
      </PageHero>

      {/* ───────── Plans, pulled up over the hero ───────── */}
      <section className="relative z-20 -mt-[34px] pb-[55px] sm:-mt-[55px] sm:pb-[89px]">
        <div className="mx-auto max-w-7xl px-6">
          {loading ? (
            <div className="flex min-h-[420px] items-center justify-center rounded-3xl border border-slate-200 bg-white shadow-xl dark:border-slate-800 dark:bg-slate-950">
              <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
            </div>
          ) : (
            <div className="grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {plans.map((plan) => {
                const isSelected = selectedBasePlanId === plan.planId;
                const displayPrice = billingCycle === 'yearly' ? plan.promoPriceMonthly : plan.regularPriceMonthly;
                const badge = badgeLabel(plan.tag);

                return (
                  <div
                    key={plan.planId}
                    onClick={() => handleChooseBasePlan(plan)}
                    className={`relative flex cursor-pointer select-none flex-col rounded-2xl p-6 transition-all duration-200 ${
                      isSelected
                        ? 'border border-[#0b1a3d] bg-[#0b1a3d] text-white shadow-2xl shadow-blue-900/30 lg:-translate-y-2 dark:border-blue-500'
                        : 'border border-slate-200 bg-white shadow-xl shadow-slate-900/5 hover:border-slate-400 dark:border-slate-800 dark:bg-slate-950 dark:hover:border-slate-600'
                    }`}
                  >
                    <div className="flex min-h-[22px] items-center justify-between gap-2">
                      <span className={`text-[11px] ${isSelected ? 'text-blue-200/70' : 'text-slate-500'}`} style={MONO}>
                        atc.c{plan.cpuCores}-m{plan.ramGb}
                      </span>
                      {badge && (
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold tracking-wide ${
                            isSelected ? 'bg-[#f6d407] text-[#0b1a3d]' : 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300'
                          }`}
                        >
                          {badge}
                        </span>
                      )}
                    </div>

                    <h3 className={`mt-3 text-lg font-semibold ${isSelected ? 'text-white' : 'text-slate-950 dark:text-white'}`}>{plan.name}</h3>

                    <div className="mt-4 flex items-baseline gap-1">
                      <span className="text-4xl font-semibold tracking-tight">${Number(displayPrice).toFixed(2)}</span>
                      <span className={`text-xs ${isSelected ? 'text-slate-400' : 'text-slate-500'}`}>/ mo</span>
                    </div>
                    <p className={`mt-1 text-[11px] ${billingCycle === 'yearly' ? 'text-emerald-500' : isSelected ? 'text-slate-400' : 'text-slate-500'}`}>
                      {billingCycle === 'yearly'
                        ? `Billed annually ($${Number(plan.yearlyTotalPrice).toFixed(2)}/yr), save 5%`
                        : 'Billed monthly, cancel anytime'}
                    </p>

                    <dl className={`mt-6 grid grid-cols-2 gap-px overflow-hidden rounded-lg text-xs ${isSelected ? 'bg-white/10' : 'bg-slate-200 dark:bg-slate-800'}`}>
                      {[
                        { k: 'vCPU', v: plan.cpuCores, icon: Cpu },
                        { k: 'Memory', v: `${plan.ramGb} GB`, icon: MemoryStick },
                        { k: 'Root SSD', v: '100 GB', icon: HardDrive },
                        { k: 'Snapshots', v: plan.maxSnapshots || 1, icon: Camera },
                      ].map(({ k, v, icon: Icon }) => (
                        <div key={k} className={`p-3 ${isSelected ? 'bg-[#10234f]' : 'bg-white dark:bg-slate-950'}`}>
                          <dt className={`flex items-center gap-1 text-[10px] uppercase tracking-wider ${isSelected ? 'text-slate-400' : 'text-slate-500'}`}>
                            <Icon className="h-3 w-3" /> {k}
                          </dt>
                          <dd className="mt-1 text-sm font-semibold" style={MONO}>{v}</dd>
                        </div>
                      ))}
                    </dl>

                    <ul className={`mt-5 space-y-2 text-xs ${isSelected ? 'text-slate-300' : 'text-slate-600 dark:text-slate-400'}`}>
                      <li className="flex items-center gap-2">
                        <Check className="h-3.5 w-3.5 stroke-[3] text-emerald-500" />
                        + {secondaryStorage(plan)} secondary block storage
                      </li>
                      <li className="flex items-center gap-2">
                        <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" /> Full root access
                      </li>
                      <li className="flex items-center gap-2">
                        <Check className="h-3.5 w-3.5 stroke-[3] text-emerald-500" /> Public IPv4 and cloud firewall
                      </li>
                    </ul>

                    <div className="mt-auto pt-6">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectPreset(plan);
                        }}
                        className={`flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg py-3 text-xs font-semibold transition-colors ${
                          isSelected
                            ? 'bg-blue-600 text-white hover:bg-blue-500'
                            : 'bg-slate-100 text-slate-900 hover:bg-slate-200 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700'
                        }`}
                      >
                        Add to cart <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <p className="mt-[21px] text-center text-xs text-slate-500">
            Select a plan card to use it as the starting point for the custom calculator below.
          </p>
        </div>
      </section>

      {/* ───────── Custom calculator, split 1.618 : 1 ───────── */}
      <section className={`border-y border-slate-200 bg-[#f4f7fc] dark:border-slate-800 dark:bg-slate-900/40 ${SECTION_Y}`}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="Custom VPS calculator" title="Need more? Scale any plan up.">
            Start from {activeBasePlan.name} and add cores, memory or storage. You only pay for what you add.
          </SectionHeader>

          <div className={`grid gap-[21px] ${PHI_SPLIT}`}>
            <div className="rounded-3xl border border-slate-200 bg-white p-[34px] dark:border-slate-800 dark:bg-slate-950">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-[21px] dark:border-slate-800">
                <div className="text-sm text-slate-600 dark:text-slate-400">
                  Based on <span className="font-semibold text-blue-600 dark:text-blue-400">{activeBasePlan.name}</span>{' '}
                  (${billingCycle === 'yearly' ? activeBasePlan.promoPriceMonthly : Number(activeBasePlan.monthlyPrice).toFixed(2)}/mo base)
                </div>
                <div className="flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                  <Camera className="h-3.5 w-3.5 text-blue-600" />
                  Includes <strong>{activeBasePlan.maxSnapshots || 1} snapshot{(activeBasePlan.maxSnapshots || 1) > 1 ? 's' : ''}</strong>
                </div>
              </div>

              <div className="mt-[34px] space-y-[34px]">
                {[
                  {
                    id: 'calc-cpu', label: 'vCore CPU', value: `${cpu} cores`, min: activeBasePlan.cpuCores, max: 32, step: 1,
                    v: cpu, set: setCpu, rate: `+$${customCalc.rates.cpuPerCoreMonth.toFixed(2)} per core / mo`,
                  },
                  {
                    id: 'calc-ram', label: 'RAM memory', value: `${ram} GB`, min: activeBasePlan.ramGb, max: 64, step: 1,
                    v: ram, set: setRam, rate: `+$${customCalc.rates.ramPerGbMonth.toFixed(3)} per GB / mo`,
                  },
                  {
                    id: 'calc-ssd', label: 'SSD storage', value: storageLabel(storage), min: activeBasePlan.storageGb, max: 2000, step: 10,
                    v: storage, set: setStorage, rate: `+$${customCalc.rates.storagePerGbMonth.toFixed(3)} per GB / mo`,
                  },
                ].map((s) => (
                  <div key={s.id}>
                    <div className="mb-3 flex items-baseline justify-between gap-4">
                      <label htmlFor={s.id} className="font-semibold text-slate-900 dark:text-white">{s.label}</label>
                      <span className="text-lg font-semibold text-blue-600 dark:text-blue-400" style={MONO}>{s.value}</span>
                    </div>
                    <input
                      id={s.id}
                      type="range"
                      min={s.min}
                      max={s.max}
                      step={s.step}
                      value={s.v}
                      onChange={(e) => s.set(Number(e.target.value))}
                      className="w-full cursor-pointer accent-blue-600"
                    />
                    <div className="mt-1.5 flex justify-between text-[11px] text-slate-500" style={MONO}>
                      <span>{s.rate}</span>
                      <span>max {s.id === 'calc-ssd' ? '2 TB' : s.max}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <aside className="relative flex flex-col overflow-hidden rounded-3xl bg-[linear-gradient(160deg,#0a1633_0%,#0d2150_55%,#0b1a3d_100%)] p-[34px] text-white">
              <div className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-[#3f88ca]/30 blur-3xl" />
              <div className="relative">
                <div className="text-xs font-semibold uppercase tracking-[0.18em] text-blue-300">Total estimate</div>
                <div className="mt-3 flex items-baseline gap-1.5">
                  <span className="text-5xl font-semibold tracking-tight" style={MONO}>${customTotal.toFixed(2)}</span>
                  <span className="text-sm text-blue-100/70">/ mo</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {billingCycle === 'yearly' && (
                    <span className="rounded-full bg-[#f6d407] px-2.5 py-0.5 text-[11px] font-bold text-[#0b1a3d]">Save 5%</span>
                  )}
                  {customCalc.diffMonthly > 0 && (
                    <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-0.5 text-[11px] font-semibold">
                      +${(billingCycle === 'yearly' ? customCalc.diffMonthly * 0.95 : customCalc.diffMonthly).toFixed(2)} for custom specs
                    </span>
                  )}
                </div>

                <dl className="mt-[34px] space-y-3 border-t border-white/10 pt-[21px] text-sm">
                  {[
                    ['vCPU', `${cpu} cores`],
                    ['Memory', `${ram} GB`],
                    ['SSD', storageLabel(storage)],
                    ['Snapshots', `${activeBasePlan.maxSnapshots || 1} included`],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-4">
                      <dt className="text-blue-100/70">{k}</dt>
                      <dd className="font-semibold" style={MONO}>{v}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              <button
                type="button"
                onClick={handleSelectCustom}
                className="relative mt-[34px] flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#f6d407] px-6 py-3.5 text-sm font-semibold text-[#0b1a3d] shadow-lg shadow-black/20 transition-colors hover:bg-[#ffe234] lg:mt-auto"
              >
                Deploy custom plan <ArrowRight className="h-4 w-4" />
              </button>
            </aside>
          </div>
        </div>
      </section>

      {/* ───────── Included + FAQ, split 1 : 1.618 ───────── */}
      <section className={SECTION_Y}>
        <div className="mx-auto grid max-w-7xl gap-[55px] px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.618fr)]">
          <div>
            <SectionHeader eyebrow="On every plan" title="Included, never extra." />
            <ul className="-mt-[13px] space-y-3.5 sm:-mt-[34px]">
              {[
                'Dedicated public IPv4',
                'Cloud firewall per instance',
                'Browser console and remote desktop',
                'Point-in-time snapshots',
                'Full root or Administrator access',
                '100% SSD-backed storage',
              ].map((f) => (
                <li key={f} className="flex items-center gap-3 text-slate-700 dark:text-slate-300">
                  <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-blue-600 text-white">
                    <Check className="h-3.5 w-3.5 stroke-[3]" />
                  </span>
                  {f}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <SectionHeader eyebrow="Questions" title="Pricing, answered." />
            <div className="-mt-[13px] sm:-mt-[34px]">
              <Faq
                items={[
                  {
                    q: 'How much does the 1-year term save?',
                    a: 'Choosing the 1-year term takes 5% off the monthly price of every plan. The yearly total is shown on each plan card.',
                  },
                  {
                    q: 'Can I pay monthly instead?',
                    a: 'Yes. Monthly billing is available on every plan, and you can cancel any time.',
                  },
                  {
                    q: 'What if a plan is almost right?',
                    a: 'Use the custom calculator above: pick the closest plan, then add vCPU, memory or SSD. You only pay for the extra resources.',
                  },
                  {
                    q: 'Which operating systems can I run?',
                    a: 'Linux images such as Ubuntu, Debian and AlmaLinux, Windows Server, and 1-click stacks like Docker and aaPanel. You choose on the next screen.',
                  },
                ]}
              />
            </div>
          </div>
        </div>
      </section>

      <CtaBand
        title={<>Need dedicated hardware <span className="text-[#f6d407]">or a private cluster?</span></>}
        primary={{ to: '/contact', label: 'Contact the infrastructure team' }}
        secondary={{ to: '/services', label: 'See our services' }}
      >
        Our engineers build custom configurations beyond these plans, from multi-node clusters to dedicated servers.
      </CtaBand>
    </div>
  );
}
