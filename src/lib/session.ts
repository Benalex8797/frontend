import { setTokenProvider, setUnauthorizedHandler } from '../api/http.js';

type Subscriber<T> = (value: T) => void;
interface Readable<T> { subscribe: (subscriber: Subscriber<T>) => () => void }
function writable<T>(initial: T) {
  let value = initial;
  const subscribers = new Set<Subscriber<T>>();
  return {
    set(next: T) { value = next; subscribers.forEach((subscriber) => subscriber(value)); },
    subscribe(subscriber: Subscriber<T>) {
      subscribers.add(subscriber);
      subscriber(value);
      return () => { subscribers.delete(subscriber); };
    },
  };
}

const SESSION_STORAGE_KEY = 'session_token';
const ACTIVE_WALLET_STORAGE_KEY = 'synapsvault-wallet';
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface SessionToken {
  token: string;
  expiresAt: number;
  /** Wallet address that authenticated this session, when known. */
  address?: string;
}

export interface AuthState {
  authenticated: boolean;
  token: string | null;
  expiresAt: number | null;
  address: string | null;
}

let currentSession: SessionToken | null = null;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
let authGeneration = 0;

const authStore = writable<AuthState>({
  authenticated: false,
  token: null,
  expiresAt: null,
  address: null,
});

function isExpired(session: SessionToken): boolean {
  return !Number.isFinite(session.expiresAt) || Date.now() >= session.expiresAt;
}

function persistSession(session: SessionToken | null): void {
  if (typeof sessionStorage === 'undefined') return;
  try {
    if (session) {
      sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
    } else {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (e.g. quota, privacy mode).
  }
}

function readActiveWalletAddress(): string | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const stored = localStorage.getItem(ACTIVE_WALLET_STORAGE_KEY);
    return stored && stored.trim() ? stored.trim() : null;
  } catch {
    return null;
  }
}

function loadPersistedSession(): SessionToken | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SessionToken;
    if (
      !parsed ||
      typeof parsed.token !== 'string' ||
      !parsed.token.trim() ||
      typeof parsed.expiresAt !== 'number' ||
      typeof parsed.address !== 'string' ||
      !parsed.address.trim()
    ) {
      return null;
    }
    if (isExpired(parsed)) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    const activeWallet = readActiveWalletAddress();
    if (activeWallet && activeWallet !== parsed.address) {
      sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function syncStore(): void {
  if (currentSession && !isExpired(currentSession)) {
    authStore.set({
      authenticated: true,
      token: currentSession.token,
      expiresAt: currentSession.expiresAt,
      address: currentSession.address ?? null,
    });
  } else {
    authStore.set({
      authenticated: false,
      token: null,
      expiresAt: null,
      address: null,
    });
  }
}

export function getSessionToken(): string | null {
  if (!currentSession) return null;
  if (isExpired(currentSession)) {
    clearSession();
    return null;
  }
  return currentSession.token;
}

function scheduleExpiry(): void {
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = undefined;
  if (!currentSession) return;
  const remaining = currentSession.expiresAt - Date.now();
  if (!Number.isFinite(remaining) || remaining <= 0) {
    clearSession();
    return;
  }
  expiryTimer = setTimeout(() => {
    expiryTimer = undefined;
    if (!currentSession) return;
    if (Date.now() >= currentSession.expiresAt) {
      clearSession();
      return;
    }
    // Delays beyond the 32-bit timer cap are rescheduled until the real expiry.
    scheduleExpiry();
  }, Math.min(remaining, MAX_TIMEOUT_MS));
}

export function setSession(session: SessionToken): void {
  if (!session.token.trim() || isExpired(session)) throw new SessionAuthError("Invalid or expired session");
  const address = typeof session.address === 'string' && session.address.trim() ? session.address.trim() : undefined;
  const normalized: SessionToken = address
    ? { token: session.token, expiresAt: session.expiresAt, address }
    : { token: session.token, expiresAt: session.expiresAt };
  currentSession = normalized;
  persistSession(normalized);
  syncStore();
  scheduleExpiry();
}

export function clearSession(): void {
  authGeneration += 1;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = undefined;
  currentSession = null;
  persistSession(null);
  syncStore();
}

export function isAuthenticated(): boolean {
  return getSessionToken() !== null;
}

/** Wallet address that authenticated the active session, if recorded. */
export function getSessionAddress(): string | null {
  if (!getSessionToken()) return null;
  return currentSession?.address ?? null;
}

/**
 * Whether the active session may be used with the given active wallet account.
 * Sessions bound to another account require fresh authentication.
 */
export function isSessionCompatibleWithWallet(address: string | null | undefined): boolean {
  if (!getSessionToken()) return false;
  const boundAddress = currentSession?.address;
  if (!boundAddress || !address) return true;
  return boundAddress === address;
}

export const authState: Readable<AuthState> = {
  subscribe: authStore.subscribe,
};

export interface ChallengeResponse {
  challenge: string;
  expiresAt: number;
}

export interface SessionExchangeRequest {
  address: string;
  challenge: string;
  signature: string;
}

export interface SessionExchangeResponse {
  token: string;
  expiresAt: number;
}

export interface SessionApi {
  requestChallenge(address: string): Promise<ChallengeResponse>;
  exchangeSignature(
    request: SessionExchangeRequest
  ): Promise<SessionExchangeResponse>;
}

export class SessionAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SessionAuthError';
  }
}

export async function authenticateWithWallet(
  address: string,
  signChallenge: (challenge: string) => Promise<string>,
  api: SessionApi
): Promise<SessionToken> {
  const generation = authGeneration;
  const ensureStillSigningIn = () => {
    if (generation !== authGeneration) {
      throw new SessionAuthError('Sign-in was cancelled because you signed out.');
    }
  };

  const challengeResponse = await api.requestChallenge(address);
  ensureStillSigningIn();
  if (!challengeResponse?.challenge || !Number.isFinite(challengeResponse.expiresAt) || challengeResponse.expiresAt <= Date.now()) {
    throw new SessionAuthError('Failed to obtain authentication challenge');
  }

  const signature = await signChallenge(challengeResponse.challenge);
  ensureStillSigningIn();

  // The wallet prompt can stay open past the challenge's lifetime. Never spend
  // an expired one-time challenge: ask for a fresh sign-in instead.
  if (Date.now() >= challengeResponse.expiresAt) {
    throw new SessionAuthError('Sign-in challenge expired while waiting for your wallet. Sign in again to get a fresh challenge.');
  }

  if (!signature) {
    throw new SessionAuthError('Wallet signature was rejected');
  }

  const exchangeResponse = await api.exchangeSignature({
    address,
    challenge: challengeResponse.challenge,
    signature,
  });
  ensureStillSigningIn();

  if (
    !exchangeResponse ||
    typeof exchangeResponse.token !== 'string' ||
    typeof exchangeResponse.expiresAt !== 'number'
  ) {
    throw new SessionAuthError('Invalid session response from server');
  }

  const session: SessionToken = {
    token: exchangeResponse.token,
    expiresAt: exchangeResponse.expiresAt,
    address,
  };

  setSession(session);
  return session;
}

// Restore any persisted session on module load.
currentSession = loadPersistedSession();
if (currentSession) setSession(currentSession);
else syncStore();

setTokenProvider(getSessionToken);
// A 401 from the API means the server no longer accepts the session: clear it
// so the gated page prompts for authentication while keeping its route/state.
setUnauthorizedHandler(() => {
  if (currentSession) clearSession();
});
