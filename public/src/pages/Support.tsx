import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  LifeBuoy,
  MessageSquare,
  ArrowRight,
  ShieldCheck,
  Clock,
  Mail,
  Phone,
  ChevronDown,
  Server,
  KeyRound,
  CreditCard,
  HelpCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

interface FaqItem {
  question: string;
  answer: string;
}

const FAQS: FaqItem[] = [
  {
    question: 'How do I open a technical support ticket?',
    answer:
      'Sign in to your ATC Customer Dashboard and open the Support tab. Every ticket is linked directly to your account and infrastructure so our engineering team can investigate and respond quickly.',
  },
  {
    question: 'Can I track replies and ticket history in one place?',
    answer:
      'Yes. All open and resolved tickets — along with full reply history and status updates — are available anytime inside your Customer Dashboard under Support.',
  },
  {
    question: 'How do I connect to my Linux or Windows VPS?',
    answer:
      'From your Customer Dashboard, click any active instance to view its IP address, credentials, SSH key options, or launch the built-in Web Terminal / Remote Desktop directly in your browser.',
  },
  {
    question: 'Where can I find my invoices and billing details?',
    answer:
      'Invoices, payment history, and subscription details are all available inside your Customer Dashboard under the Billing section. If you have a billing question, open a ticket under the Billing category.',
  },
  {
    question: 'I am not a customer yet — how can I reach someone?',
    answer:
      'Use our Contact page or reach out directly via email at info@atechconsult.com or phone at +1 630-696-7721 for pre-sales questions, custom VPS sizing, or enterprise consultations.',
  },
];

export default function Support() {
  const { isAuthenticated, user } = useAuth();
  const isLoggedIn = Boolean(isAuthenticated && user);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const ticketTarget = isLoggedIn
    ? '/dashboard?tab=support'
    : `/login?redirect=${encodeURIComponent('/dashboard?tab=support')}`;

  return (
    <div className="min-h-screen bg-white text-slate-900 font-sans">
      {/* HERO SECTION */}
      <section className="relative overflow-hidden bg-gradient-to-b from-slate-50 to-white border-b border-slate-200/80 py-16 sm:py-20 px-6">
        <div className="max-w-5xl mx-auto text-center">
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-blue-50 border border-blue-100 text-blue-700 text-xs font-bold uppercase tracking-wider mb-5">
            <LifeBuoy className="w-3.5 h-3.5" />
            ATC Customer Support
          </div>
          <h1 className="text-3xl sm:text-5xl font-extrabold text-blue-950 font-poppins tracking-tight">
            Need Support? We&apos;re Here to Help.
          </h1>
          <p className="mt-4 max-w-2xl mx-auto text-slate-600 text-sm sm:text-base leading-relaxed">
            Get direct assistance from our engineering team for VPS troubleshooting, account setup,
            or pre-sales guidance.
          </p>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <Link
              to={ticketTarget}
              className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full bg-blue-600 text-white font-semibold text-sm shadow-lg shadow-blue-600/20 hover:bg-blue-700 transition-all"
            >
              <MessageSquare className="w-4 h-4" />
              {isLoggedIn ? 'Open Support Tickets' : 'Sign In to Open a Ticket'}
              <ArrowRight className="w-4 h-4" />
            </Link>
            <Link
              to="/contact"
              className="inline-flex items-center gap-2 px-6 py-3.5 rounded-full border border-slate-200 bg-white text-blue-950 font-semibold text-sm hover:border-blue-600 hover:text-blue-600 transition-all"
            >
              General / Pre-Sales Inquiry
            </Link>
          </div>
        </div>
      </section>

      {/* SUPPORT CHANNELS */}
      <section className="max-w-5xl mx-auto px-6 py-14">
        <div className="grid md:grid-cols-2 gap-6">
          {/* Existing Customers Card */}
          <div className="rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50/60 to-white p-8 shadow-sm flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-blue-600 text-white flex items-center justify-center shadow-md shadow-blue-600/20 mb-5">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <span className="text-xs font-bold uppercase tracking-wider text-blue-600">
                Existing Customers
              </span>
              <h2 className="text-2xl font-bold text-blue-950 mt-1 font-poppins">
                Dashboard Support Tickets
              </h2>
              <p className="text-sm text-slate-600 mt-3 leading-relaxed">
                For the fastest resolution, submit and manage support tickets directly inside your
                authenticated Customer Dashboard. Your servers and account context are securely
                linked so we can help right away.
              </p>

              <ul className="mt-5 space-y-2.5 text-xs text-slate-600">
                <li className="flex items-center gap-2.5">
                  <Server className="w-4 h-4 text-blue-600 shrink-0" />
                  VPS performance, networking, OS, and console issues
                </li>
                <li className="flex items-center gap-2.5">
                  <KeyRound className="w-4 h-4 text-blue-600 shrink-0" />
                  Account security, SSH keys, and access assistance
                </li>
                <li className="flex items-center gap-2.5">
                  <CreditCard className="w-4 h-4 text-blue-600 shrink-0" />
                  Billing questions, invoices, and plan upgrades
                </li>
              </ul>
            </div>

            <div className="mt-8 pt-5 border-t border-blue-100">
              <Link
                to={ticketTarget}
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-blue-600 text-white font-semibold text-sm hover:bg-blue-700 transition-all shadow-sm"
              >
                {isLoggedIn ? 'Go to My Support Tickets' : 'Sign In & Open a Ticket'}
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </div>

          {/* Pre-Sales / Direct Contact Card */}
          <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm flex flex-col justify-between">
            <div>
              <div className="w-12 h-12 rounded-2xl bg-slate-900 text-white flex items-center justify-center shadow-md mb-5">
                <Clock className="w-6 h-6" />
              </div>
              <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Need Someone to Talk To?
              </span>
              <h2 className="text-2xl font-bold text-blue-950 mt-1 font-poppins">
                Pre-Sales &amp; Direct Contact
              </h2>
              <p className="text-sm text-slate-600 mt-3 leading-relaxed">
                Not a customer yet, need help choosing the right VPS plan, or have a general
                consultation question? Reach our team directly without needing an account.
              </p>

              <div className="mt-6 space-y-3">
                <a
                  href="mailto:info@atechconsult.com"
                  className="flex items-center gap-3 p-3.5 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/40 transition-all"
                >
                  <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                    <Mail className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Email Support
                    </div>
                    <div className="text-sm font-semibold text-blue-950">info@atechconsult.com</div>
                  </div>
                </a>

                <a
                  href="tel:+16306967721"
                  className="flex items-center gap-3 p-3.5 rounded-xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50/40 transition-all"
                >
                  <div className="w-9 h-9 rounded-lg bg-blue-50 text-blue-600 flex items-center justify-center shrink-0">
                    <Phone className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Phone
                    </div>
                    <div className="text-sm font-semibold text-blue-950">+1 630-696-7721</div>
                  </div>
                </a>
              </div>
            </div>

            <div className="mt-8 pt-5 border-t border-slate-100">
              <Link
                to="/contact"
                className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-slate-300 text-blue-950 font-semibold text-sm hover:border-blue-600 hover:text-blue-600 transition-all"
              >
                Send a Message via Contact Form
                <ArrowRight className="w-4 h-4" />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* QUICK FAQ */}
      <section className="max-w-4xl mx-auto px-6 pb-20">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-blue-600 mb-2">
            <HelpCircle className="w-3.5 h-3.5" />
            Quick Answers
          </div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-blue-950 font-poppins">
            Frequently Asked Support Questions
          </h2>
        </div>

        <div className="space-y-3">
          {FAQS.map((item, idx) => {
            const isOpen = openFaq === idx;
            return (
              <div
                key={item.question}
                className="rounded-2xl border border-slate-200 bg-white overflow-hidden transition-all"
              >
                <button
                  type="button"
                  onClick={() => setOpenFaq(isOpen ? null : idx)}
                  className="w-full px-6 py-4 text-left flex items-center justify-between gap-4 hover:bg-slate-50 transition-colors"
                >
                  <span className="font-semibold text-sm sm:text-base text-blue-950">
                    {item.question}
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200 ${
                      isOpen ? 'rotate-180 text-blue-600' : ''
                    }`}
                  />
                </button>
                {isOpen && (
                  <div className="px-6 pb-5 text-sm text-slate-600 leading-relaxed border-t border-slate-100 pt-3">
                    {item.answer}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
