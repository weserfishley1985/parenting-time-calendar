(() => {
  'use strict';

  const config = window.PersonalCalendarConfig || {};
  const listeners = new Set();
  const maxPdfBytes = 15 * 1024 * 1024;
  const pkceMaxAge = 15 * 60 * 1000;
  let session = null;
  let generation = 0;
  let refresh = null;

  function configuredOrigin() {
    try {
      const url = new URL(config.url);
      if (url.protocol !== 'https:' || url.origin !== config.url.replace(/\/$/, '')) return '';
      if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(config.publishableKey)) return '';
      return url.origin;
    } catch {
      return '';
    }
  }

  const origin = configuredOrigin();
  const pkceStorageKey = 'ptc-google-pkce:' + origin + location.pathname;

  function failure(code, message) {
    return Object.assign(new Error(message), {code});
  }

  function notify(user) {
    for (const callback of listeners) callback(user);
  }

  function clearSession() {
    generation++;
    session = null;
    refresh = null;
    notify(null);
  }

  function requireSession(gen) {
    if (!session || gen !== generation) {
      throw failure('SIGNED_OUT', 'Sign in again to open this calendar.');
    }
  }

  async function request(path, body, token) {
    if (!origin) throw failure('UNCONFIGURED', 'Private account setup is pending.');
    const headers = {apikey: config.publishableKey, 'Content-Type': 'application/json'};
    if (token) headers.Authorization = 'Bearer ' + token;
    let response;
    try {
      response = await fetch(origin + path, {
        method: 'POST', headers, body: JSON.stringify(body), credentials: 'omit',
        cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer'
      });
    } catch {
      throw failure('OFFLINE', 'Could not reach the private account service. Check the connection and try again.');
    }
    if (response.status === 409) {
      throw failure('CONFLICT', 'The calendar changed on another device. Reload the saved calendar before updating.');
    }
    if (response.status === 429) throw failure('RATE_LIMITED', 'Please wait before trying again.');
    if (response.status === 413) throw failure('TOO_LARGE', 'This upload exceeds the account service’s size limit.');
    if (!response.ok) {
      const err = failure('SERVICE_ERROR', 'The private account service could not complete this request.');
      err.status = response.status;
      throw err;
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }

  function parseSession(data) {
    if (!data?.access_token || !data.refresh_token || !data.user?.id || !data.user.email) {
      throw failure('INVALID_SESSION', 'The sign-in response was incomplete. Try Google sign-in again.');
    }
    return {
      access: data.access_token, refresh: data.refresh_token,
      expires: Date.now() + Number(data.expires_in || 3600) * 1000,
      user: Object.freeze({id: data.user.id, email: data.user.email})
    };
  }

  function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  async function signInWithGoogle() {
    if (!origin) throw failure('UNCONFIGURED', 'Private account setup is pending.');
    if (!window.crypto?.subtle) throw failure('SECURE_CONTEXT', 'Open the calendar over HTTPS to sign in.');
    const verifier = base64url(window.crypto.getRandomValues(new Uint8Array(32)));
    const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    try {
      sessionStorage.setItem(pkceStorageKey, JSON.stringify({verifier, createdAt: Date.now()}));
    } catch {
      throw failure('BROWSER_STORAGE', 'Allow browser storage for this site to continue with Google.');
    }
    const authorize = new URL('/auth/v1/authorize', origin);
    authorize.search = new URLSearchParams({
      provider: 'google', redirect_to: location.origin + location.pathname,
      code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: 's256',
      prompt: 'select_account'
    }).toString();
    location.assign(authorize.href);
  }

  function readCallback() {
    const url = new URL(location.href);
    const query = url.searchParams;
    const fragment = new URLSearchParams(url.hash.slice(1));
    const errorCode = query.get('error') || fragment.get('error');
    const code = query.get('code');
    const authParams = ['code', 'error', 'error_code', 'error_description', 'access_token', 'refresh_token',
      'provider_token', 'provider_refresh_token', 'token_type', 'expires_at', 'expires_in'];
    const hasAuthQuery = authParams.some(name => query.has(name));
    const hasAuthFragment = authParams.some(name => fragment.has(name));
    if (!hasAuthQuery && !hasAuthFragment) return null;
    for (const name of authParams) {
      query.delete(name);
      fragment.delete(name);
    }
    if (hasAuthFragment) url.hash = fragment.toString();
    history.replaceState(history.state, '', url.href);
    return {code, errorCode};
  }

  async function ready() {
    let error = '';
    const callback = readCallback();
    if (callback) {
      try {
        const raw = sessionStorage.getItem(pkceStorageKey);
        sessionStorage.removeItem(pkceStorageKey);
        if (callback.errorCode === 'access_denied') throw failure('CANCELED', 'Google sign-in was canceled.');
        const pending = raw ? JSON.parse(raw) : null;
        const age = Date.now() - pending?.createdAt;
        if (!callback.code || callback.errorCode || !/^[\w-]{43}$/.test(pending?.verifier) ||
            !Number.isFinite(age) || age < 0 || age > pkceMaxAge) {
          throw failure('INVALID_CALLBACK', 'Google sign-in could not be completed. Start again in this tab.');
        }
        const gen = generation;
        const data = await request('/auth/v1/token?grant_type=pkce', {
          auth_code: callback.code, code_verifier: pending.verifier
        });
        if (gen === generation) session = parseSession(data);
      } catch (failure) {
        error = ['CANCELED', 'INVALID_CALLBACK', 'UNCONFIGURED', 'OFFLINE', 'RATE_LIMITED'].includes(failure?.code)
          ? failure.message : 'Google sign-in could not be completed. Try again.';
      }
    }
    return {configured: Boolean(origin), user: session?.user || null, error};
  }

  async function renew(gen) {
    requireSession(gen);
    if (!refresh) {
      const originalUser = session.user.id;
      refresh = request('/auth/v1/token?grant_type=refresh_token', {refresh_token: session.refresh})
        .then(data => {
          requireSession(gen);
          const next = parseSession(data);
          if (next.user.id !== originalUser) throw failure('INVALID_SESSION', 'Sign in again.');
          session = next;
        })
        .catch(err => {
          if (gen === generation && ([400,401,403].includes(err.status) || err.code === 'INVALID_SESSION')) clearSession();
          throw err;
        })
        .finally(() => { if (gen === generation) refresh = null; });
    }
    await refresh;
    requireSession(gen);
  }

  async function rpc(name, args, gen) {
    requireSession(gen);
    if (session.expires <= Date.now() + 30000) await renew(gen);
    requireSession(gen);
    const token = session.access;
    const path = '/rest/v1/rpc/' + name;
    let result;
    try {
      result = await request(path, args, token);
    } catch (err) {
      if (err.status !== 401) throw err;
      requireSession(gen);
      if (token === session.access) await renew(gen);
      requireSession(gen);
      result = await request(path, args, session.access);
    }
    requireSession(gen);
    return result;
  }

  async function signOut() {
    const token = session?.access;
    clearSession();
    if (token) await request('/auth/v1/logout?scope=local', {}, token);
  }

  async function load() {
    const data = await rpc('ptc_load_v1', {}, generation);
    if (!data) return null;
    const raw = atob(data.pdf_base64);
    const bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
    return {
      version: data.version, filename: data.filename, pdf: new Blob([bytes], {type: 'application/pdf'}),
      rules: data.rules, review: data.review
    };
  }

  async function matchImport(pdf) {
    const gen = generation;
    requireSession(gen);
    const digest = await crypto.subtle.digest('SHA-256', await pdf.arrayBuffer());
    const sha256 = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
    try {
      return await rpc('ptc_match_import_v1', {p_pdf_sha256:sha256}, gen);
    } catch (error) {
      // A deployment that has not installed the optional profile lookup
      // still supports the ordinary text-based importer.
      if (error.status === 404) return null;
      throw error;
    }
  }

  async function save({expectedVersion, filename, pdf, rules, review}) {
    const gen = generation;
    requireSession(gen);
    if (!(pdf instanceof Blob) || pdf.size < 5 || pdf.size > maxPdfBytes) {
      throw failure('INVALID_PDF', 'Use a PDF up to 15 MiB.');
    }
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') {
      throw failure('INVALID_PDF', 'Choose a PDF document.');
    }
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || !Array.isArray(rules) || !Array.isArray(review)) {
      throw failure('INVALID_IMPORT', 'Review the imported calendar before saving.');
    }
    // Chunks are divisible by three, so only the final base64 chunk can have padding.
    const chunks = [];
    const size = 3 * 8192;
    for (let i = 0; i < bytes.length; i += size) {
      chunks.push(btoa(String.fromCharCode(...bytes.subarray(i, i + size))));
    }
    return rpc('ptc_save_v1', {
      p_expected_version: expectedVersion, p_filename: filename, p_pdf: chunks.join(''),
      p_rules: rules, p_review: review
    }, gen);
  }

  window.PersonalAPI = Object.freeze({
    ready,
    onAuthChange(callback) { listeners.add(callback); return () => listeners.delete(callback); },
    signInWithGoogle, signOut, load, matchImport, save
  });
})();
