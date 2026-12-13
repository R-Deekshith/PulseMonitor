import { useState } from 'react';
import { ArrowLeft, Loader2, ShieldCheck } from 'lucide-react';
import type { User } from 'firebase/auth';
import { signInWithGoogle } from '../lib/firebase.ts';

interface AuthViewProps {
  initialMode: 'signin' | 'signup';
  onBack: () => void;
  onAuthenticated: (user: User) => void;
}

export function AuthView({ initialMode, onBack, onAuthenticated }: AuthViewProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>(initialMode);
  const [agreedTerms, setAgreedTerms] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleAuth = async () => {
    setError(null);
    if (mode === 'signup' && !agreedTerms) {
      setError('Please confirm the monitoring terms before creating your account.');
      return;
    }

    setLoading(true);
    try {
      const credential = await signInWithGoogle(mode);
      onAuthenticated(credential.user);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      if (msg === 'ACCOUNT_NOT_FOUND') {
        setError('No account was found for this Google account. Select Create Account to register.');
      } else if (msg === 'ACCOUNT_ALREADY_EXISTS') {
        setError('An account with this Google account already exists. Select Sign In instead.');
      } else if (msg === 'AUTH_STATUS_UNAVAILABLE') {
        setError('Firebase could not verify this account status. Please try again.');
      } else if (msg === 'ACCOUNT_NOT_FOUND_CLEANUP_FAILED') {
        setError('This Google account is not registered. Firebase could not safely finish sign-in cleanup; please try again or contact support.');
      } else if (msg.includes('popup-closed-by-user')) {
        setError('Sign-in window was closed before completing authentication.');
      } else if (msg.includes('popup-blocked')) {
        setError('Browser blocked the sign-in popup. Please allow popups for this site and try again.');
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center px-6 py-12">
      <div className="max-w-md w-full mx-auto">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 mb-6 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to PulseMonitor</span>
        </button>

        <div className="bg-white border border-slate-200 rounded-xl p-8">
          <div className="mb-6">
            <h1 className="font-display text-2xl font-bold text-slate-900">
              {mode === 'signin' ? 'Sign in to PulseMonitor' : 'Create your PulseMonitor account'}
            </h1>
            <p className="text-sm text-slate-600 mt-1.5">
              {mode === 'signin'
                ? 'Access your monitors, incidents, and public status pages.'
                : 'Start monitoring up to 10 endpoints every 5 minutes on the free plan.'}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                mode === 'signin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                mode === 'signup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Create Account
            </button>
          </div>

          {error && (
            <div role="alert" className="mb-5 p-3.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-800">
              {error}
            </div>
          )}

          {mode === 'signup' && (
            <label className="flex items-start gap-2.5 text-xs text-slate-600 mb-5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={agreedTerms}
                onChange={(e) => setAgreedTerms(e.target.checked)}
                className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>
                I confirm I will only monitor websites and APIs I own or have permission to check.
              </span>
            </label>
          )}

          <button
            type="button"
            disabled={loading}
            onClick={handleGoogleAuth}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Connecting...</span>
              </>
            ) : (
              <span>{mode === 'signin' ? 'Continue with Google' : 'Sign Up with Google'}</span>
            )}
          </button>

          <div className="mt-6 pt-5 border-t border-slate-200 flex items-start gap-2.5 text-xs text-slate-500">
            <ShieldCheck className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              PulseMonitor uses verified Google authentication via Firebase. Session tokens remain strictly isolated to your account resources.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
