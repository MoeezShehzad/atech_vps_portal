import { Link } from 'react-router-dom';
import { ArrowRight, Check, Eye, Gauge, LifeBuoy, Server, Settings2, ShieldCheck, Target, Wrench } from 'lucide-react';
import { DataCenterIllustration } from '../components/home/InfraIllustrations';
import {
  CtaBand, FactsStrip, GhostButton, PHI_SPLIT, PageHero, PrimaryButton, SECTION_Y, SectionHeader,
} from '../components/marketing/Marketing';

const COMMITMENTS = [
  {
    icon: Gauge,
    title: 'Precision hardware sizing',
    desc: 'Resources are allocated from real utilization, so you pay for what your workloads need and nothing they don’t.',
  },
  {
    icon: LifeBuoy,
    title: 'Disaster recovery and continuity',
    desc: 'Enterprise-grade backup and recovery planning that keeps the business running when something goes wrong.',
  },
  {
    icon: ShieldCheck,
    title: 'Layered security and auditing',
    desc: 'Multi-layered system security with permission auditing, so every access is deliberate and recorded.',
  },
  {
    icon: Settings2,
    title: 'Consulting tailored to you',
    desc: 'End-to-end guidance for virtualized environments, shaped around your stack rather than a template.',
  },
];

export default function AboutUs() {
  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100 font-sans selection:bg-blue-600 selection:text-white">
      <PageHero
        badge="About Analytical Technical Consulting"
        title="Infrastructure engineers"
        accent="who keep your systems running."
        actions={
          <>
            <PrimaryButton to="/services">Explore our services</PrimaryButton>
            <GhostButton to="/contact">Talk to an engineer</GhostButton>
          </>
        }
        aside={
          <div className="relative">
            <div className="absolute -inset-4 rounded-[28px] bg-gradient-to-tr from-blue-600/20 via-transparent to-cyan-400/10 blur-2xl" />
            <div className="relative rounded-2xl border border-white/10 bg-white p-3 shadow-2xl shadow-black/40 sm:p-4 dark:bg-slate-950">
              <DataCenterIllustration className="h-auto w-full" />
            </div>
          </div>
        }
        footer={
          <FactsStrip
            facts={[
              { v: '99.9%', k: 'Uptime SLA' },
              { v: '< 60s', k: 'Instance provisioning' },
              { v: '100%', k: 'SSD-backed storage' },
              { v: '24/7', k: 'Infrastructure monitoring' },
            ]}
          />
        }
      >
        Analytical Technical Consulting (ATC) delivers IT solutions designed for maximum operational efficiency,
        reliability and security across data center infrastructures.
      </PageHero>

      {/* ───────── Mission & vision, split 1.618 : 1 ───────── */}
      <section className={SECTION_Y}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="Why we exist" title="Built for operational continuity.">
            We design, build and run the infrastructure behind modern businesses, from the data center floor to the
            servers your team logs into.
          </SectionHeader>

          <div className={`grid gap-[21px] ${PHI_SPLIT}`}>
            <article className="relative overflow-hidden rounded-3xl bg-[#0b1a3d] p-[34px] text-white sm:p-[55px]">
              <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.06)_1px,transparent_1px)] bg-[size:48px_48px]" />
              <div className="relative">
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/10 text-[#f6d407] ring-1 ring-white/15">
                  <Target className="h-6 w-6" />
                </div>
                <h3 className="mt-[34px] text-sm font-semibold uppercase tracking-[0.18em] text-blue-300">Our mission</h3>
                <p className="mt-4 text-2xl font-semibold leading-snug sm:text-[1.618rem]">
                  To deliver technical consulting and infrastructure engineering that maximizes efficiency and guarantees
                  operational continuity for modern enterprises.
                </p>
              </div>
            </article>

            <article className="rounded-3xl border border-slate-200 bg-[#f4f7fc] p-[34px] dark:border-slate-800 dark:bg-slate-900/40">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-100 dark:bg-blue-500/10 dark:text-blue-400 dark:ring-blue-500/20">
                <Eye className="h-6 w-6" />
              </div>
              <h3 className="mt-[34px] text-sm font-semibold uppercase tracking-[0.18em] text-blue-600 dark:text-blue-400">Our vision</h3>
              <p className="mt-4 text-lg font-medium leading-relaxed text-slate-800 dark:text-slate-200">
                To lead as a trusted global authority in server infrastructure design, data integrity and
                high-performance server architectures.
              </p>
            </article>
          </div>
        </div>
      </section>

      {/* ───────── Commitments ───────── */}
      <section className={`border-y border-slate-200 bg-[#f4f7fc] dark:border-slate-800 dark:bg-slate-900/40 ${SECTION_Y}`}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="Our commitments" title="What every client can count on.">
            Four promises that shape every engagement, whether you rent a single instance or hand us a whole data center.
          </SectionHeader>

          <div className="grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 sm:grid-cols-2 dark:border-slate-800 dark:bg-slate-800">
            {COMMITMENTS.map(({ icon: Icon, title, desc }) => (
              <div key={title} className="group bg-white p-[34px] transition-colors hover:bg-slate-50 dark:bg-slate-950 dark:hover:bg-slate-900/60">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-600 ring-1 ring-blue-100 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:bg-blue-500/10 dark:text-blue-400 dark:ring-blue-500/20">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-[21px] text-lg font-semibold text-slate-950 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ───────── Two ways to work with us ───────── */}
      <section className={SECTION_Y}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="Work with ATC" title="Two ways to work with us.">
            Run your own servers on our cloud, or bring our engineers in to design and operate your infrastructure.
          </SectionHeader>

          <div className="grid gap-[21px] md:grid-cols-2">
            {[
              {
                icon: Server,
                title: 'Cloud VPS',
                desc: 'Dedicated vCPU, ECC memory and SSD with a public IPv4, firewall and browser console on every plan.',
                points: ['Provisioned in under 60 seconds', 'Full root and Administrator access', 'Snapshots included'],
                to: '/pricing',
                cta: 'See plans and pricing',
              },
              {
                icon: Wrench,
                title: 'Infrastructure consulting',
                desc: 'Data center design, security, backup and disaster recovery, hardware sizing and automation.',
                points: ['Architecture and management', 'Security and log auditing', 'Backup and recovery plans'],
                to: '/services',
                cta: 'Explore our services',
              },
            ].map(({ icon: Icon, title, desc, points, to, cta }) => (
              <article
                key={title}
                className="group flex flex-col rounded-3xl border border-slate-200 bg-white p-[34px] shadow-[0_20px_60px_-30px_rgba(46,117,181,0.35)] transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-950 dark:hover:border-blue-500/50"
              >
                <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-blue-600 text-white">
                  <Icon className="h-6 w-6" />
                </div>
                <h3 className="mt-[21px] text-2xl font-semibold text-slate-950 dark:text-white">{title}</h3>
                <p className="mt-2 leading-relaxed text-slate-600 dark:text-slate-400">{desc}</p>
                <ul className="mt-[21px] space-y-2.5 text-sm text-slate-700 dark:text-slate-300">
                  {points.map((p) => (
                    <li key={p} className="flex items-center gap-2.5">
                      <Check className="h-4 w-4 flex-none stroke-[3] text-emerald-500" /> {p}
                    </li>
                  ))}
                </ul>
                <Link
                  to={to}
                  className="mt-[34px] inline-flex items-center gap-2 text-sm font-semibold text-blue-600 transition-all hover:gap-3 dark:text-blue-400"
                >
                  {cta} <ArrowRight className="h-4 w-4" />
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <CtaBand
        title={<>Let’s build infrastructure <span className="text-[#f6d407]">you never worry about.</span></>}
        primary={{ to: '/contact', label: 'Talk to an engineer' }}
        secondary={{ to: '/pricing', label: 'Deploy a cloud server' }}
      >
        Tell us what you run today and where it hurts. We’ll come back with a plan.
      </CtaBand>
    </div>
  );
}
