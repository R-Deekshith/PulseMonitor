import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
} from 'firebase/auth';
import { auth, signInWithGoogle } from '../lib/firebase.ts';
import { LegalModal, type LegalDocument } from './LegalModal.tsx';

interface AuthViewProps {
  initialMode: 'signin' | 'signup';
  onBack: () => void;
}

function getAuthErrorMessage(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account already exists for this email. Sign in instead.';
    case 'auth/invalid-email':
      return 'Enter a valid email address.';
    case 'auth/weak-password':
      return 'Choose a stronger password (at least 6 characters).';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Email or password is incorrect.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a little and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/password sign-in is not enabled for this Firebase project.';
    case 'auth/network-request-failed':
      return 'Network error. Check your connection and try again.';
    default:
      return error instanceof Error ? error.message : 'Authentication failed. Please try again.';
  }
}

export function AuthView({ initialMode, onBack }: AuthViewProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [agreedTerms, setAgreedTerms] = useState(false);
  const [legalDocument, setLegalDocument] = useState<LegalDocument | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const switchMode = (nextMode: 'signin' | 'signup') => {
    setMode(nextMode);
    setError(null);
    setNotice(null);
  };

  const handleGoogleAuth = async () => {
    setError(null);
    setNotice(null);
    if (mode === 'signup' && !agreedTerms) {
      setError('Please confirm the monitoring terms before creating your account.');
      return;
    }

    setLoading(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      if (msg.includes('popup-closed-by-user')) {
        setError('Sign-in window was closed before completing authentication.');
      } else if (msg.includes('popup-blocked')) {
        setError('Browser blocked the sign-in popup. Please allow popups for this site and try again.');
      } else {
        setError(getAuthErrorMessage(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleEmailPasswordAuth = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setNotice(null);

    if (mode === 'signup' && !agreedTerms) {
      setError('Please confirm the monitoring terms before creating your account.');
      return;
    }
    if (password.length < 6) {
      setError('Password must contain at least 6 characters.');
      return;
    }

    setLoading(true);
    try {
      if (mode === 'signup') {
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
        try {
          await sendEmailVerification(credential.user);
        } finally {
          await signOut(auth);
        }
        setPassword('');
        setNotice('Account created. Check your inbox for the Firebase verification email, verify your address, then sign in.');
      } else {
        const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
        if (!credential.user.emailVerified) {
          try {
            await sendEmailVerification(credential.user);
          } finally {
            await signOut(auth);
          }
          setNotice('Your email is not verified yet. We sent a new verification email; verify it before signing in.');
        }
      }
    } catch (err) {
      setError(getAuthErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordReset = async () => {
    setError(null);
    setNotice(null);
    if (!email.trim()) {
      setError('Enter your email address first, then choose Forgot password.');
      return;
    }
    setLoading(true);
    try {
      await sendPasswordResetEmail(auth, email.trim());
      setNotice('If an account exists for that address, Firebase has sent a password reset email.');
    } catch (err) {
      setError(getAuthErrorMessage(err));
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
          <span>Back to StatusPulse</span>
        </button>

        <div className="bg-white border border-slate-200 rounded-xl p-8">
          <div className="mb-6">
            <h1 className="font-display text-2xl font-bold text-slate-900">
              {mode === 'signin' ? 'Sign in to StatusPulse' : 'Create your StatusPulse account'}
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
              onClick={() => switchMode('signin')}
              className={`py-2 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                mode === 'signin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => switchMode('signup')}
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
          {notice && (
            <div role="status" className="mb-5 p-3.5 rounded-lg border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">
              {notice}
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

          <form onSubmit={(event) => void handleEmailPasswordAuth(event)} className="space-y-3">
            <label className="block text-xs font-medium text-slate-700">
              Email address
              <input
                type="email"
                autoComplete="email"
                required
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Password
              <input
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
                minLength={6}
                maxLength={128}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least 6 characters"
                className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-2.5 text-sm text-slate-900 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-100"
              />
            </label>
            <button
              type="submit"
              disabled={loading || (mode === 'signup' && !agreedTerms)}
              className="w-full flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 transition-colors cursor-pointer"
            >
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              {loading ? 'Please wait...' : mode === 'signin' ? 'Sign in with email' : 'Create account with email'}
            </button>
          </form>

          {mode === 'signin' && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void handlePasswordReset()}
              className="mt-3 text-xs font-medium text-blue-700 hover:text-blue-900 disabled:opacity-60"
            >
              Forgot password?
            </button>
          )}

          <div className="relative my-5">
            <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-slate-200" /></div>
            <div className="relative flex justify-center"><span className="bg-white px-3 text-xs text-slate-400">OR</span></div>
          </div>

          <button
            type="button"
            disabled={loading || (mode === 'signup' && !agreedTerms)}
            onClick={() => void handleGoogleAuth()}
            className="w-full flex items-center justify-center gap-2.5 px-4 py-3 text-sm font-semibold text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-60 transition-colors cursor-pointer"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            {loading ? 'Connecting...' : mode === 'signin' ? 'Continue with Google' : 'Sign Up with Google'}
          </button>

          <div className="mt-6 pt-5 border-t border-slate-200 flex items-start gap-2.5 text-xs text-slate-500">
            <ShieldCheck className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              StatusPulse verifies Firebase email addresses before granting access. Google accounts use Google's verified identity.
            </p>
          </div>

          <div className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-500">
            <button type="button" onClick={() => setLegalDocument('terms')} className="underline hover:text-blue-700">
              Demo Terms
            </button>
            <button type="button" onClick={() => setLegalDocument('privacy')} className="underline hover:text-blue-700">
              Project Privacy Notice
            </button>
          </div>
        </div>
      </div>
      <LegalModal document={legalDocument} onClose={() => setLegalDocument(null)} />
    </div>
  );
}
