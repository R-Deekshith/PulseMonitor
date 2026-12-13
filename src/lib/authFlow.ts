export type GoogleAuthMode = 'signin' | 'signup';
export type GoogleAuthModeError = 'account-not-found' | 'account-already-exists';

/**
 * Enforces the UI's explicit Sign In / Create Account choice for Google Auth.
 * Firebase's Google popup can create a user on first sign-in, so callers must
 * inspect AdditionalUserInfo.isNewUser before accepting the session.
 */
export function getGoogleAuthModeError(
  mode: GoogleAuthMode,
  isNewUser: boolean,
): GoogleAuthModeError | null {
  if (mode === 'signin' && isNewUser) return 'account-not-found';
  if (mode === 'signup' && !isNewUser) return 'account-already-exists';
  return null;
}
