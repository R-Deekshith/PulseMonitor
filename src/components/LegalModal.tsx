import { X } from 'lucide-react';

export type LegalDocument = 'privacy' | 'terms';

interface LegalModalProps {
  document: LegalDocument | null;
  onClose: () => void;
}

export function LegalModal({ document, onClose }: LegalModalProps) {
  if (!document) return null;

  const isPrivacy = document === 'privacy';

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/50 p-4">
      <button
        type="button"
        aria-label="Close legal information"
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default"
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="legal-modal-title"
        className="relative z-10 max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-8"
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div>
            <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-blue-700">
              StatusPulse project information
            </p>
            <h2 id="legal-modal-title" className="font-display text-xl font-bold text-slate-900">
              {isPrivacy ? 'Project Privacy Notice' : 'Demo Terms'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {isPrivacy ? (
          <div className="space-y-4 text-sm leading-6 text-slate-600">
            <p>
              This notice explains the information processed by this StatusPulse educational project.
              It is a project notice, not a claim of certification or a substitute for a jurisdiction-specific privacy policy.
            </p>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Information processed</h3>
              <p>
                Google sign-in provides account identifiers, email address, and profile information.
                Monitor names, target URLs, check settings, configured request headers, incidents,
                alert settings, audit events, and status-page settings are processed to provide the monitoring features.
                If someone subscribes to a public status page, their email address and subscription state are processed.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Service providers</h3>
              <p>
                The project integrates Firebase Authentication, PostgreSQL hosting, application hosting,
                Cloudflare scheduled requests, and Resend email delivery. Information required for a feature
                may be processed by the relevant provider under that provider's own terms and privacy practices.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Retention and public information</h3>
              <p>
                Raw monitor-check history uses the server-configured retention period (7 days by default).
                Account and configuration records may remain until removed by the project operator.
                Published status pages are intended to be public; do not include confidential information in
                their titles, descriptions, or other public-facing content.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Protect your credentials</h3>
              <p>
                Do not enter passwords, private keys, or unnecessary personal information. Custom request
                headers are stored as monitor configuration and may contain credentials; only configure
                headers needed for targets you are authorized to monitor.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-4 text-sm leading-6 text-slate-600">
            <p>
              StatusPulse is an educational and demonstration project for website and API monitoring.
              It is provided as-is for learning, testing, and demonstration.
            </p>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Authorized monitoring only</h3>
              <p>
                You may add only websites, APIs, and endpoints that you own or have explicit permission
                to monitor. Do not use the service to probe private networks, evade access controls,
                overload services, or interfere with another party's systems.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Availability and alerts</h3>
              <p>
                Monitoring, notifications, status pages, and third-party integrations may be delayed,
                interrupted, inaccurate, or unavailable. This project does not provide a service-level
                agreement and must not be your sole mechanism for protecting a production system.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Your responsibility</h3>
              <p>
                You are responsible for the targets you configure, the request headers you provide,
                the recipients you notify, and the information you publish. Do not submit secrets or
                personal information unless it is necessary for a feature and you understand how it is used.
              </p>
            </div>
            <div>
              <h3 className="mb-1 font-semibold text-slate-900">Third-party services</h3>
              <p>
                Sign-in, hosting, database, scheduling, and email features depend on external providers
                and are subject to their availability and terms.
              </p>
            </div>
          </div>
        )}

        <div className="mt-7 flex justify-end border-t border-slate-200 pt-5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
          >
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
