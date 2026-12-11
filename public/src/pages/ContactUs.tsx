import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, LifeBuoy, Loader2, Mail, MapPin, Send, Server } from 'lucide-react';
import { PHI_SPLIT, SECTION_Y, SectionHeader } from '../components/marketing/Marketing';
import { API_BASE_URL } from '../services/api';

export default function ContactUs() {
  const [formData, setFormData] = useState({
    fullName: '',
    email: '',
    message: '',
  });
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');

    try {
      const response = await fetch(`${API_BASE_URL}/contact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Failed to send message');
      }

      setSubmitted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setLoading(false);
    }
  };

  const field =
    'w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 transition-colors placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none focus:ring-4 focus:ring-blue-600/10 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:focus:bg-slate-950';

  return (
    <div className="min-h-screen bg-white text-slate-900 dark:bg-slate-950 dark:text-slate-100 font-sans selection:bg-blue-600 selection:text-white">
      {/* ───────── Hero with the form, split 1 : 1.618 (form gets the larger share) ───────── */}
      <section className="relative overflow-hidden bg-[linear-gradient(160deg,#0a1633_0%,#0d2150_55%,#0b1a3d_100%)] text-white">
        <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgba(148,163,184,0.08)_1px,transparent_1px),linear-gradient(to_bottom,rgba(148,163,184,0.08)_1px,transparent_1px)] bg-[size:48px_48px] [mask-image:radial-gradient(ellipse_80%_70%_at_50%_0%,#000_55%,transparent_100%)]" />
        <div className="pointer-events-none absolute -top-40 left-1/2 h-[500px] w-[900px] -translate-x-1/2 rounded-full bg-[#3f88ca]/30 blur-[120px]" />
        <div className="pointer-events-none absolute top-1/2 -right-40 h-[420px] w-[420px] rounded-full bg-[#f6d407]/10 blur-[110px]" />

        <div className={`relative z-10 mx-auto grid max-w-7xl items-start gap-[55px] px-6 py-[55px] sm:py-[89px] ${PHI_SPLIT}`}>
          <div className="min-w-0 space-y-[21px] lg:pt-[34px]">
            <span className="inline-flex items-center gap-2.5 rounded-full border border-white/10 bg-white/5 py-1 pr-4 pl-1.5 text-xs text-slate-300">
              <span className="rounded-full bg-[#f6d407] px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-[#0b1a3d]">ATC</span>
              Get in touch
            </span>
            <h1 className="text-4xl font-semibold leading-[1.08] tracking-tight sm:text-5xl xl:text-[4.236rem]">
              Let’s talk about{' '}
              <span className="bg-gradient-to-r from-sky-300 via-blue-200 to-amber-200 bg-clip-text text-transparent">
                your infrastructure.
              </span>
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-blue-100/70 sm:text-lg">
              Reach out to our engineering team for consultations, infrastructure design or technical assistance.
            </p>

            <ul className="grid gap-3 pt-[13px] sm:grid-cols-2">
              <li>
                <a
                  href="mailto:info@atechconsult.com"
                  className="flex items-center gap-4 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-4 transition-colors hover:border-white/20 hover:bg-white/[0.07]"
                >
                  <span className="flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-white/10 text-[#f6d407] ring-1 ring-white/15">
                    <Mail className="h-5 w-5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-xs text-blue-100/60">Email</span>
                    <span className="block truncate font-semibold">info@atechconsult.com</span>
                  </span>
                </a>
              </li>
              <li className="flex items-center gap-4 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-4">
                <span className="flex h-11 w-11 flex-none items-center justify-center rounded-xl bg-white/10 text-[#f6d407] ring-1 ring-white/15">
                  <MapPin className="h-5 w-5" />
                </span>
                <span>
                  <span className="block text-xs text-blue-100/60">Location</span>
                  <span className="block font-semibold">Illinois, United States</span>
                </span>
              </li>
            </ul>
          </div>

          {/* FORM */}
          <div className="relative min-w-0">
            <div className="absolute -inset-4 rounded-[28px] bg-gradient-to-tr from-blue-600/20 via-transparent to-cyan-400/10 blur-2xl" />
            <div className="relative rounded-3xl border border-white/10 bg-white p-[34px] text-slate-900 shadow-2xl shadow-black/40 dark:bg-slate-950 dark:text-slate-100">
              {submitted ? (
                <div className="py-[34px] text-center" role="status">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400">
                    <CheckCircle2 className="h-7 w-7" />
                  </div>
                  <h2 className="mt-[21px] text-2xl font-semibold">Message sent</h2>
                  <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">Thank you for reaching out. We will respond shortly.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setSubmitted(false);
                      setFormData({ fullName: '', email: '', message: '' });
                    }}
                    className="mt-[21px] cursor-pointer text-sm font-semibold text-blue-600 underline underline-offset-4 dark:text-blue-400"
                  >
                    Send another message
                  </button>
                </div>
              ) : (
                <form onSubmit={handleSubmit} className="space-y-[21px]">
                  <div>
                    <h2 className="text-xl font-semibold">Send us a message</h2>
                    <p className="mt-1 text-sm text-slate-500">All fields are required.</p>
                  </div>

                  {error && (
                    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
                      {error}
                    </div>
                  )}

                  <div className="grid gap-[21px] sm:grid-cols-2">
                    <div>
                      <label htmlFor="contact-name" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Full name</label>
                      <input id="contact-name" required type="text" name="fullName" autoComplete="name" value={formData.fullName} onChange={handleChange} className={field} placeholder="John Doe" />
                    </div>
                    <div>
                      <label htmlFor="contact-email" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Email address</label>
                      <input id="contact-email" required type="email" name="email" autoComplete="email" value={formData.email} onChange={handleChange} className={field} placeholder="john@example.com" />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="contact-message" className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-300">Message</label>
                    <textarea id="contact-message" required rows={5} name="message" value={formData.message} onChange={handleChange} className={field} placeholder="Tell us about your technical needs..." />
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-blue-600 py-3.5 text-sm font-semibold text-white shadow-lg shadow-blue-600/30 transition-colors hover:bg-blue-500 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {loading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" /> Sending...
                      </>
                    ) : (
                      <>
                        <Send className="h-4 w-4" /> Send message
                      </>
                    )}
                  </button>
                </form>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ───────── Other ways to reach us ───────── */}
      <section className={SECTION_Y}>
        <div className="mx-auto max-w-7xl px-6">
          <SectionHeader eyebrow="Other ways to reach us" title="Pick the fastest route.">
            Existing customers get the quickest answers through a support ticket.
          </SectionHeader>

          <div className="grid gap-[21px] md:grid-cols-3">
            {[
              { icon: LifeBuoy, title: 'Support center', desc: 'Fixes for common issues and how to open a ticket.', to: '/support', cta: 'Visit support' },
              { icon: Server, title: 'Deploy a server', desc: 'Compare plans and launch a cloud instance in under a minute.', to: '/pricing', cta: 'See pricing' },
              { icon: Mail, title: 'Partnerships and projects', desc: 'Dedicated hardware, private clusters or a full infrastructure project.', to: '/services', cta: 'Explore services' },
            ].map(({ icon: Icon, title, desc, to, cta }) => (
              <Link
                key={title}
                to={to}
                className="group flex flex-col rounded-3xl border border-slate-200 bg-white p-[34px] transition-colors hover:border-blue-300 dark:border-slate-800 dark:bg-slate-950 dark:hover:border-blue-500/50"
              >
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50 text-blue-600 ring-1 ring-blue-100 transition-colors group-hover:bg-blue-600 group-hover:text-white dark:bg-blue-500/10 dark:text-blue-400 dark:ring-blue-500/20">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="mt-[21px] text-lg font-semibold text-slate-950 dark:text-white">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">{desc}</p>
                <span className="mt-auto inline-flex items-center gap-2 pt-[21px] text-sm font-semibold text-blue-600 transition-all group-hover:gap-3 dark:text-blue-400">
                  {cta} <ArrowRight className="h-4 w-4" />
                </span>
              </Link>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
