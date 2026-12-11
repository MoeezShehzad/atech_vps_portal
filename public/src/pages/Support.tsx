import { Link } from 'react-router-dom';
import {
  ArrowRight, Camera, CreditCard, KeyRound, LifeBuoy, Mail, MessageSquare, ShieldCheck, SquareTerminal, Users,
} from 'lucide-react';
import { CtaBand, Faq, GhostButton, PageHero, PrimaryButton, SECTION_Y, SectionHeader } from '../components/marketing/Marketing';

const CHANNELS = [
  {
    icon: LifeBuoy,
    title: 'Open a support ticket',
    desc: 'Sign in and open the Support tab in your dashboard. Tickets reach our engineers with your account details attached.',
    to: '/dashboard',
    cta: 'Go to my dashboard',
    external: false,
  },
  {
    icon: MessageSquare,
    title: 'Send us a message',
    desc: 'Not a customer yet, or can’t sign in? Use the contact form and we’ll get back to you.',
    to: '/contact',
    cta: 'Open the contact form',
    external: false,
  },
  {
    icon: Mail,
    title: 'Email the team',
    desc: 'Write to us directly at info@atechconsult.com.',
    to: 'mailto:info@atechconsult.com',
    cta: 'info@atechconsult.com',
    external: true,
  },
];

const SELF_SERVICE = [
  {
    icon: SquareTerminal,
    title: 'Locked out of SSH?',
    desc: 'Open the browser console or remote desktop from your instance in the dashboard. It works even when SSH or RDP is down.',
  },
  {
    icon: Camera,
    title: 'Undo a bad change',
    desc: 'Restore a snapshot from your instance’s snapshot list to roll back to a known good state.',
  },
  {
    icon: ShieldCheck,
    title: 'A port won’t open',
    desc: 'Check the cloud firewall rules on the instance. Inbound traffic needs an allow rule for its port.',
  },
  {
    icon: KeyRound,
    title: 'Forgot your password',
    desc: 'Reset it from the sign-in page with the email address on your account.',
    to: '/forgot-password',
    cta: 'Reset my password',
  },
  {
    icon: CreditCard,
    title: 'Invoices and billing',
    desc: 'Download invoices and manage payment details in the Billing tab of your dashboard.',
  },
  {
    icon: Users,
    title: 'Give a teammate access',
    desc: 'Invite people into your workspace with role-based access from the Team section of your dashboard.',
  },
];

export default function Support() {
  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100 font-sans selection:bg-blue-600 selection:text-white">
      <PageHero
        badge="Support center"
        title="How can we"
        accent="help you today?"
        actions={
          <>
            <PrimaryButton to="/dashboard">Open a support ticket</PrimaryButton>
            <GhostButton to="/contact">Contact us</GhostButton>
          </>
        }
        aside={
          <div className="relative">
            <div className="absolute -inset-4 rounded-[28px] bg-gradient-to-tr from-blue-600/20 via-transparent to-cyan-400/10 blur-2xl" />
            <ul className="relative space-y-3 rounded-2xl border border-white/10 bg-[#0b1a3d]/70 p-3 shadow-2xl shadow-black/40 backdrop-blur">
              {CHANNELS.map(({ icon: Icon, title, cta, to, external }) => {
                const inner = (
                  <>
                    <span className="flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-white/10 text-[#f6d407] ring-1 ring-white/15">
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-white">{title}</span>
                      <span className="block truncate text-sm text-blue-100/60">{cta}</span>
                    </span>
                    <ArrowRight className="h-4 w-4 flex-none text-slate-400 transition-transform group-hover:translate-x-1 group-hover:text-white" />
                  </>
                );
                const cls = 'group flex items-center gap-4 rounded-xl border border-white/5 bg-white/[0.03] px-4 py-4 transition-colors hover:border-white/15 hover:bg-white/[0.06]';
                return (
                  <li key={title}>
                    {external ? <a href={to} className={cls}>{inner}</a> : <Link to={to} className={cls}>{inner}</Link>}
                  </li>
                );
              })}
            </ul>
          </div>
        }
      >
        Real engineers, not scripts. Open a ticket from your dashboard, send us a message, or fix common issues yourself
        in a couple of clicks.
      </PageHero>

      {/* ───────── Self-service ───────── */}
      <section className={SECTION_Y}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="Fix it yourself" title="Common issues, solved in minutes.">
            Most problems have a fast fix built into the console. Start here before opening a ticket.
          </SectionHeader>

          <div className="grid gap-px overflow-hidden rounded-2xl border border-slate-200 bg-slate-200 sm:grid-cols-2 lg:grid-cols-3 dark:border-slate-800 dark:bg-slate-800">
            {SELF_SERVICE.map(({ icon: Icon, title, desc, to, cta }) => (
              <article key={title} className="group flex flex-col bg-white p-[34px] transition-colors hover:bg-slate-50 dark:bg-slate-950 dark:hover:bg-slate-900/60">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-600 ring-1 ring-blue-100 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:bg-blue-500/10 dark:text-blue-400 dark:ring-blue-500/20">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-[21px] text-lg font-semibold text-slate-950 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{desc}</p>
                <Link
                  to={to ?? '/dashboard'}
                  className="mt-auto inline-flex items-center gap-2 pt-[21px] text-sm font-semibold text-blue-600 transition-all hover:gap-3 dark:text-blue-400"
                >
                  {cta ?? 'Open my dashboard'} <ArrowRight className="h-4 w-4" />
                </Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* ───────── FAQ, split 1 : 1.618 ───────── */}
      <section className={`border-y border-slate-200 bg-[#f4f7fc] dark:border-slate-800 dark:bg-slate-900/40 ${SECTION_Y}`}>
        <div className="mx-auto grid max-w-7xl gap-[55px] px-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.618fr)]">
          <div className="space-y-4">
            <SectionHeader eyebrow="FAQ" title="Questions we hear most.">
              Can’t find your answer? Open a ticket and an engineer will pick it up.
            </SectionHeader>
          </div>
          <Faq
            items={[
              {
                q: 'How quickly is a new server ready?',
                a: 'Instances are provisioned in under 60 seconds and boot with a public IPv4, ready for SSH or the browser console.',
              },
              {
                q: 'Do I get full root access?',
                a: 'Yes. Every instance comes with full root access on Linux or Administrator access on Windows.',
              },
              {
                q: 'How do snapshots work?',
                a: 'Every plan includes point-in-time snapshots (from 1 on Basic up to 5 on Ultra Compute). Take one before a risky change and restore it in a couple of clicks.',
              },
              {
                q: 'Is my data isolated from other customers?',
                a: 'Each instance runs on hardware-isolated virtualization with segmented virtual networking.',
              },
              {
                q: 'Can I upgrade my plan later?',
                a: (
                  <>
                    Yes. Open a ticket from your dashboard, or use the{' '}
                    <Link to="/pricing" className="font-semibold text-blue-600 underline-offset-4 hover:underline dark:text-blue-400">custom calculator</Link>{' '}
                    to see what a bigger configuration costs.
                  </>
                ),
              },
            ]}
          />
        </div>
      </section>

      <CtaBand
        eyebrow="Still stuck?"
        title={<>Talk to a real engineer <span className="text-[#f6d407]">about your setup.</span></>}
        primary={{ to: '/contact', label: 'Contact support' }}
        secondary={{ to: '/dashboard', label: 'Open a ticket' }}
      >
        Tell us what you’re seeing and what you’ve tried. We’ll take it from there.
      </CtaBand>
    </div>
  );
}
