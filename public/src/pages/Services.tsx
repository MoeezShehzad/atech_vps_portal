import { Link } from 'react-router-dom';
import { ArrowRight, Check, Cpu, Database, HardDrive, Server, Settings, Shield } from 'lucide-react';
import { TopologyIllustration } from '../components/home/InfraIllustrations';
import {
  CtaBand, GhostButton, MONO, PageHero, PrimaryButton, SECTION_Y, SectionHeader,
} from '../components/marketing/Marketing';

const SERVICES = [
  {
    icon: Shield,
    title: 'Infrastructure & network security',
    description: 'Log auditing, perimeter firewall defense, access security and continuous storage integrity verification.',
  },
  {
    icon: HardDrive,
    title: 'Backup & disaster recovery plans',
    description: 'Automated multi-site backup policies, 30-day retention schedules and fast emergency recovery.',
  },
  {
    icon: Cpu,
    title: 'Hardware sizing & optimization',
    description: 'Utilization analysis to optimize CPU, memory and SSD storage allocations across cloud clusters.',
  },
  {
    icon: Database,
    title: 'Database systems support',
    description: 'Deployment, automated maintenance and backup scripts for core relational databases.',
  },
  {
    icon: Settings,
    title: 'System automation & scripting',
    description: 'Automated workflows and management scripts for routine operations, health checks and state transitions.',
  },
];

const STEPS = [
  { n: '01', title: 'Assess', desc: 'We review what you run today, how it performs and where the risks are.' },
  { n: '02', title: 'Design', desc: 'You get an architecture sized to your workloads, with security and recovery built in.' },
  { n: '03', title: 'Implement', desc: 'Our engineers build and migrate, with backups and rollbacks ready at every step.' },
  { n: '04', title: 'Operate', desc: 'Monitoring, maintenance and automation keep the platform healthy after go-live.' },
];

export default function Services() {
  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100 font-sans selection:bg-blue-600 selection:text-white">
      <PageHero
        badge="Expertise & solutions"
        title="IT infrastructure, designed"
        accent="and run by engineers."
        actions={
          <>
            <PrimaryButton to="/contact">Talk to an engineer</PrimaryButton>
            <GhostButton to="/pricing">See VPS pricing</GhostButton>
          </>
        }
        aside={
          <div className="relative">
            <div className="absolute -inset-4 rounded-[28px] bg-gradient-to-tr from-blue-600/20 via-transparent to-cyan-400/10 blur-2xl" />
            <div className="relative rounded-2xl border border-white/10 bg-white p-3 shadow-2xl shadow-black/40 sm:p-4 dark:bg-slate-950">
              <TopologyIllustration className="h-auto w-full" />
            </div>
          </div>
        }
      >
        Tailored IT solutions built around your business goals, from data center architecture to the scripts that keep
        it healthy at 3 a.m.
      </PageHero>

      {/* ───────── Services ───────── */}
      <section className={SECTION_Y}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="What we do" title="Comprehensive IT services.">
            Six practices that cover the full life of your infrastructure. Use one, or let us run all of it.
          </SectionHeader>

          <div className="grid gap-[21px] md:grid-cols-2 lg:grid-cols-3">
            {/* featured: spans two columns */}
            <article className="relative overflow-hidden rounded-3xl bg-[linear-gradient(160deg,#0a1633_0%,#0d2150_55%,#0b1a3d_100%)] p-[34px] text-white md:col-span-2 sm:p-[55px]">
              <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.07)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.07)_1px,transparent_1px)] bg-[size:48px_48px]" />
              <div className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-[#3f88ca]/30 blur-3xl" />
              <div className="relative grid gap-[34px] sm:grid-cols-[minmax(0,1.618fr)_minmax(0,1fr)] sm:items-end">
                <div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/10 text-[#f6d407] ring-1 ring-white/15">
                    <Server className="h-6 w-6" />
                  </div>
                  <h3 className="mt-[21px] text-2xl font-semibold sm:text-[1.618rem]">Data center design & management</h3>
                  <p className="mt-3 max-w-md leading-relaxed text-blue-100/75">
                    Architecture and management of highly available hosting platforms, private cloud clusters and
                    virtual private servers.
                  </p>
                </div>
                <ul className="space-y-2.5 text-sm text-slate-200">
                  {['High-availability hosting', 'Private cloud clusters', 'Virtual private servers'].map((p) => (
                    <li key={p} className="flex items-center gap-2.5 rounded-lg border border-white/10 bg-white/[0.04] px-3.5 py-2.5">
                      <Check className="h-4 w-4 flex-none stroke-[3] text-[#f6d407]" /> {p}
                    </li>
                  ))}
                </ul>
              </div>
            </article>

            {SERVICES.map(({ icon: Icon, title, description }) => (
              <article
                key={title}
                className="group flex flex-col rounded-3xl border border-slate-200 bg-white p-[34px] transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-950 dark:hover:border-blue-500/50"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-100 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:bg-blue-500/10 dark:text-blue-400 dark:ring-blue-500/20">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-[21px] text-lg font-semibold text-slate-950 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{description}</p>
              </article>
            ))}

            {/* fills the last row: cloud VPS for people who need servers, not a project */}
            <article className="flex flex-col justify-between gap-[21px] rounded-3xl border border-slate-200 bg-gradient-to-br from-[#eef4fb] via-white to-[#fffbe6] p-[34px] lg:col-span-2 lg:flex-row lg:items-center dark:border-slate-800 dark:from-slate-900 dark:to-slate-950">
              <div className="min-w-0 space-y-2">
                <h3 className="text-xl font-semibold text-slate-950 dark:text-white">Need servers, not a project?</h3>
                <p className="max-w-md text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  Deploy a cloud VPS on the same infrastructure we run for our clients, ready in under a minute.
                </p>
              </div>
              <Link
                to="/pricing"
                className="flex flex-none items-center justify-center gap-2 rounded-lg bg-blue-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition-colors hover:bg-blue-500"
              >
                Compare VPS plans <ArrowRight className="h-4 w-4" />
              </Link>
            </article>
          </div>
        </div>
      </section>

      {/* ───────── How an engagement works ───────── */}
      <section className={`border-y border-slate-200 bg-[#f4f7fc] dark:border-slate-800 dark:bg-slate-900/40 ${SECTION_Y}`}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="How we work" title="From first call to a platform that runs itself.">
            A clear, four-stage engagement, so you always know what happens next.
          </SectionHeader>

          <ol className="relative grid gap-[21px] md:grid-cols-2 lg:grid-cols-4">
            <span aria-hidden="true" className="absolute top-5 right-[12%] left-[12%] hidden h-px bg-slate-300 lg:block dark:bg-slate-700" />
            {STEPS.map((s) => (
              <li key={s.n} className="relative rounded-2xl border border-slate-200 bg-white p-[34px] pt-[21px] dark:border-slate-800 dark:bg-slate-950 lg:border-0 lg:bg-transparent lg:p-0 lg:dark:bg-transparent">
                <div className="relative z-10 flex h-10 w-10 items-center justify-center rounded-full border-2 border-blue-600 bg-white text-sm font-semibold text-blue-600 dark:bg-slate-950" style={MONO}>
                  {s.n}
                </div>
                <h3 className="mt-[21px] text-lg font-semibold text-slate-950 dark:text-white">{s.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{s.desc}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <CtaBand
        title={<>Tell us what you run. <span className="text-[#f6d407]">We’ll make it run better.</span></>}
        primary={{ to: '/contact', label: 'Book a consultation' }}
        secondary={{ to: '/about', label: 'About ATC' }}
      >
        Our infrastructure team works on dedicated hardware, private multi-node clusters and custom configurations.
      </CtaBand>
    </div>
  );
}
