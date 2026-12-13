import { initializeApp, getApps, getApp } from 'firebase/app';
import { deleteUser, getAdditionalUserInfo, getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import { getGoogleAuthModeError, type GoogleAuthMode } from './authFlow.ts';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleAuthProvider = new GoogleAuthProvider();
googleAuthProvider.setCustomParameters({ prompt: 'select_account' });

let googleAuthFlowPending = false;

export function isGoogleAuthFlowPending(): boolean {
  return googleAuthFlowPending;
}

export async function signInWithGoogle(mode: GoogleAuthMode) {
  googleAuthFlowPending = true;
  try {
    const credential = await signInWithPopup(auth, googleAuthProvider);
    const additionalInfo = getAdditionalUserInfo(credential);
    if (!additionalInfo) {
      await signOut(auth);
      throw new Error('AUTH_STATUS_UNAVAILABLE');
    }

    const modeError = getGoogleAuthModeError(mode, additionalInfo.isNewUser);
    if (modeError === 'account-not-found') {
      try {
        // Google popup sign-in creates a Firebase user automatically. Remove that
        // newly-created user when the person explicitly chose Sign In.
        await deleteUser(credential.user);
      } catch {
        await signOut(auth);
        throw new Error('ACCOUNT_NOT_FOUND_CLEANUP_FAILED');
      }
      throw new Error('ACCOUNT_NOT_FOUND');
    }

    if (modeError === 'account-already-exists') {
      await signOut(auth);
      throw new Error('ACCOUNT_ALREADY_EXISTS');
    }

    return credential;
  } finally {
    googleAuthFlowPending = false;
  }
}
export const logOut = () => signOut(auth);

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await auth.authStateReady();
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}
