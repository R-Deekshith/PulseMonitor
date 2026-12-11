import { useState } from 'react';
import { ArrowRight, Check, Server, ShieldCheck } from 'lucide-react';
import type { PlanLimits } from '../types/statuspulse.ts';
import { LegalModal, type LegalDocument } from './LegalModal.tsx';

interface LandingPageProps {
  onOpenAuth: (mode: 'signin' | 'signup') => void;
  limits: PlanLimits;
}

export function LandingPage({ onOpenAuth, limits }: LandingPageProps) {
  const [heroImgError, setHeroImgError] = useState(false);
  const [hwImgError, setHwImgError] = useState(false);
  const [legalDocument, setLegalDocument] = useState<LegalDocument | null>(null);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="#top"
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            StatusPulse
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#features" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Features
            </a>
            <a href="#how-it-works" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#architecture" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Architecture
            </a>
            <a href="#free-plan" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
              Free Plan
            </a>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => onOpenAuth('signin')}
              className="px-4 py-2 text-xs font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero Split */}
        <section className="max-w-7xl mx-auto px-6 pt-12 pb-16 lg:pt-16 lg:pb-20">
          <div className="grid lg:grid-cols-12 gap-10 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-xs font-medium text-slate-500 mb-4">
                Website &amp; API Uptime Monitoring
              </p>
              <h1
                className="font-display font-bold tracking-tight text-slate-900 text-balance leading-[1.08] mb-5"
                style={{ fontSize: 'clamp(2.25rem, 4vw, 3.5rem)' }}
              >
                Detect service outages before your users report them.
              </h1>
              <p className="text-base text-slate-600 leading-relaxed max-w-xl mb-8">
                StatusPulse checks your websites and REST endpoints every five minutes, confirms failures across consecutive probes, notifies your team via email and webhooks, and publishes clear status pages.
              </p>

              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={() => onOpenAuth('signup')}
                  className="inline-flex items-center gap-2 px-5 py-3 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Start Monitoring Free</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <a
                  href="#how-it-works"
                  className="inline-flex items-center px-4 py-3 text-sm font-medium text-slate-700 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
                >
                  See how checks run
                </a>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[280px] rounded-xl overflow-hidden border border-slate-200 bg-slate-900">
                {!heroImgError ? (
                  <img
                    src="/src/assets/images/hero_infrastructure_datacenter_1796878037421.jpg"
                    alt="Modern server infrastructure corridor monitored by StatusPulse"
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgError(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-full min-h-[280px] flex flex-col items-center justify-center p-8 text-slate-300 bg-gradient-to-br from-slate-900 to-slate-800">
                    <Server className="w-10 h-10 mb-3 text-blue-400" />
                    <p className="text-sm font-medium">StatusPulse Monitoring Infrastructure</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* 4-Column Specification Strip below Hero Split */}
          <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 border border-slate-200 bg-white rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            <div className="p-6">
              <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {Math.round(limits.defaultIntervalSeconds / 60)} min
              </div>
              <div className="mt-1 text-xs text-slate-500">Scheduled check interval</div>
            </div>
            <div className="p-6">
              <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                288 / day
              </div>
              <div className="mt-1 text-xs text-slate-500">Automated probes per monitor</div>
            </div>
            <div className="p-6">
              <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {limits.freePlanMaxMonitors} monitors
              </div>
              <div className="mt-1 text-xs text-slate-500">Included on the free plan</div>
            </div>
            <div className="p-6">
              <div className="font-mono text-2xl font-semibold text-slate-900 tabular-nums">
                {limits.retentionDays} days
              </div>
              <div className="mt-1 text-xs text-slate-500">Detailed check history retention</div>
            </div>
          </div>
        </section>

        {/* Core Capabilities Bento */}
        <section id="features" className="border-t border-slate-200 bg-white py-16 lg:py-20">
          <div className="max-w-7xl mx-auto px-6">
            <div className="max-w-2xl mb-12">
              <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance mb-3">
                Built for accurate signal without alert fatigue.
              </h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                Every check runs against a hardened server-side probe engine that validates DNS, measures real response latency, confirms failures before paging, and logs full incident timelines.
              </p>
            </div>

            <div className="grid md:grid-cols-3 gap-6">
              <div className="md:col-span-2 border border-slate-200 rounded-xl p-8 bg-slate-50/60">
                <h3 className="font-display text-lg font-semibold text-slate-900 mb-2">
                  01. Hardened HTTP &amp; API Probing
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed mb-6 max-w-xl">
                  Supports GET, HEAD, and POST checks with custom expected HTTP status codes, non-secret request headers, strict 10-second timeouts, redirect verification, and automatic blocking of private or loopback network ranges.
                </p>
                <div className="grid sm:grid-cols-3 gap-4 border-t border-slate-200 pt-5 text-xs">
                  <div>
                    <div className="font-semibold text-slate-900 mb-1">DNS &amp; TLS Checks</div>
                    <div className="text-slate-600">Classifies DNS failures, TLS handshake errors, and timeouts distinctly.</div>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-900 mb-1">Latency Telemetry</div>
                    <div className="text-slate-600">Tracks exact millisecond round-trip duration across 24h, 7d, and 30d windows.</div>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-900 mb-1">SSRF Protection</div>
                    <div className="text-slate-600">Pins validated public IPs per request and re-checks every redirect hop.</div>
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white flex flex-col">
                <div className="aspect-[4/3] bg-slate-100 border-b border-slate-200 overflow-hidden">
                  {!hwImgError ? (
                    <img
                      src="/src/assets/images/network_telemetry_hardware_1796878038908.jpg"
                      alt="Precision network switch telemetry hardware"
                      referrerPolicy="no-referrer"
                      onError={() => setHwImgError(true)}
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-slate-100 text-slate-500">
                      <ShieldCheck className="w-8 h-8" />
                    </div>
                  )}
                </div>
                <div className="p-6 flex-1 flex flex-col justify-between">
                  <div>
                    <h3 className="font-display text-lg font-semibold text-slate-900 mb-2">
                      02. False-Positive Guard
                    </h3>
                    <p className="text-sm text-slate-600 leading-relaxed">
                      A single transient blip marks a service degraded instead of creating an incident. Incidents open only after your configured consecutive failure threshold is reached.
                    </p>
                  </div>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl p-7 bg-white">
                <h3 className="font-display text-lg font-semibold text-slate-900 mb-2">
                  03. Incident Timeline &amp; Recovery
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Automatically tracks outage start timestamps, operator notes, recovery detection, and total downtime duration without opening duplicate incident records.
                </p>
              </div>

              <div className="border border-slate-200 rounded-xl p-7 bg-white">
                <h3 className="font-display text-lg font-semibold text-slate-900 mb-2">
                  04. Resend &amp; Signed Webhooks
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Dispatches outage and recovery alerts via Resend transactional email and HMAC-SHA256 signed webhooks with bounded retries and delivery logs.
                </p>
              </div>

              <div className="border border-slate-200 rounded-xl p-7 bg-white">
                <h3 className="font-display text-lg font-semibold text-slate-900 mb-2">
                  05. Public Status Pages
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Publish clean customer-facing status pages at shareable links showing selected monitors, uptime percentages, and incident history with zero private URL exposure.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* How It Works */}
        <section id="how-it-works" className="border-t border-slate-200 bg-slate-50 py-16 lg:py-20">
          <div className="max-w-7xl mx-auto px-6">
            <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 mb-10">
              How five-minute monitoring works
            </h2>
            <div className="grid md:grid-cols-4 gap-6">
              {[
                {
                  step: '01. Register Endpoint',
                  body: 'Add a website URL or API route, select expected HTTP status codes, and set your failure confirmation threshold.',
                },
                {
                  step: '02. Scheduled Probe',
                  body: 'Every 5 minutes, the scheduler authenticates with the Node.js engine and runs bounded concurrent checks.',
                },
                {
                  step: '03. Evaluate & Record',
                  body: 'Response time, status code, and error category are saved with UTC timestamps and reflected in live uptime stats.',
                },
                {
                  step: '04. Alert & Publish',
                  body: 'Confirmed outages open an incident, notify configured channels once, and update any linked public status pages.',
                },
              ].map((item) => (
                <div key={item.step} className="bg-white border border-slate-200 rounded-xl p-6">
                  <h3 className="font-display text-base font-semibold text-slate-900 mb-2">{item.step}</h3>
                  <p className="text-sm text-slate-600 leading-relaxed">{item.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Architecture & Free Plan */}
        <section id="architecture" className="border-t border-slate-200 bg-white py-16 lg:py-20">
          <div className="max-w-7xl mx-auto px-6 grid lg:grid-cols-12 gap-10">
            <div className="lg:col-span-6">
              <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 mb-3">
                Transparent Architecture
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed mb-6">
                StatusPulse separates the React client, Express monitoring engine, Cloudflare Workers 5-minute cron trigger, and cloud persistence so each layer stays inspectable and resilient.
              </p>
              <div className="border border-slate-200 rounded-xl bg-slate-50 p-6 font-mono text-xs text-slate-700 space-y-2 leading-relaxed">
                <div>React SPA (Cloudflare Pages) &rarr; HTTPS REST API</div>
                <div>Node.js + Express Engine (Render) &rarr; SSRF-Safe HTTP Probes</div>
                <div>Cloudflare Workers Cron (*/5 * * * *) &rarr; Authenticated Trigger</div>
                <div>Resend + HMAC Webhooks &rarr; Down &amp; Recovery Alerts</div>
              </div>
            </div>

            <div id="free-plan" className="lg:col-span-6">
              <div className="border border-slate-200 rounded-xl p-8 bg-slate-50">
                <div className="flex items-baseline justify-between gap-4 mb-2">
                  <h2 className="font-display text-2xl font-bold text-slate-900">Free Plan</h2>
                  <span className="font-mono text-xl font-semibold text-slate-900 tabular-nums">$0 / month</span>
                </div>
                <p className="text-sm text-slate-600 mb-6">
                  Designed for indie builders and early-stage teams with clear, configurable infrastructure limits.
                </p>
                <ul className="space-y-3 text-sm text-slate-700 mb-8">
                  <li className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="tabular-nums">Up to {limits.freePlanMaxMonitors} active website &amp; API monitors</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="tabular-nums">5-minute check interval (288 checks/day per monitor)</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span className="tabular-nums">{limits.retentionDays}-day raw check retention with aggregated uptime</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Public status pages with email subscriber sign-ups</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    <Check className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Email (Resend) &amp; HMAC-signed webhook notifications</span>
                  </li>
                </ul>
                <button
                  type="button"
                  onClick={() => onOpenAuth('signup')}
                  className="w-full px-5 py-3 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors cursor-pointer"
                >
                  Create Free Account
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div>StatusPulse &middot; Website &amp; API Uptime Monitoring</div>
          <div className="flex flex-wrap items-center justify-center gap-4 sm:gap-6">
            <a href="#features" className="hover:text-slate-900 transition-colors">Features</a>
            <a href="#architecture" className="hover:text-slate-900 transition-colors">Architecture</a>
            <button type="button" onClick={() => setLegalDocument('privacy')} className="hover:text-slate-900 transition-colors cursor-pointer">
              Privacy Notice
            </button>
            <button type="button" onClick={() => setLegalDocument('terms')} className="hover:text-slate-900 transition-colors cursor-pointer">
              Demo Terms
            </button>
            <button
              type="button"
              onClick={() => onOpenAuth('signin')}
              className="hover:text-slate-900 transition-colors cursor-pointer"
            >
              Sign In
            </button>
          </div>
        </div>
      </footer>
      <LegalModal document={legalDocument} onClose={() => setLegalDocument(null)} />
    </div>
  );
}
