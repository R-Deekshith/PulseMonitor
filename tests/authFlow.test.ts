import assert from 'node:assert/strict';
import test from 'node:test';
import { getGoogleAuthModeError } from '../src/lib/authFlow.ts';

test('Google Sign In rejects a newly-created Firebase account', () => {
  assert.equal(getGoogleAuthModeError('signin', true), 'account-not-found');
});

test('Google Sign In accepts an existing Firebase account', () => {
  assert.equal(getGoogleAuthModeError('signin', false), null);
});

test('Google Create Account accepts a newly-created Firebase account', () => {
  assert.equal(getGoogleAuthModeError('signup', true), null);
});

test('Google Create Account rejects an existing Firebase account', () => {
  assert.equal(getGoogleAuthModeError('signup', false), 'account-already-exists');
});
