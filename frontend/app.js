// Frontend logic: plain JavaScript, no framework, no build step.
// All environment-specific values come from config.js (window.APP_CONFIG).

const config = window.APP_CONFIG || {};
const $ = (id) => document.getElementById(id);
const show = (id, visible = true) => { $(id).hidden = !visible; };

// ---------------------------------------------------------------------------
// AWS services table.
// ---------------------------------------------------------------------------
const SERVICES = [
  { name: 'API Gateway (REST)', role: 'HTTPS endpoints, CORS, stage-level throttling, and a Cognito authorizer that checks the JWT before any Lambda runs', domain: 'Development', live: true },
  { name: 'Lambda', role: 'One small Node.js 22 function per route, plus an SQS consumer; the redirect function is served through a versioned alias', domain: 'Development', live: true },
  { name: 'DynamoDB', role: 'Stores links; conditional writes prevent duplicate codes; TTL expires links; a GSI lists links per user with Query', domain: 'Development', live: true },
  { name: 'Cognito', role: 'User Pool for sign-up, email verification and sign-in; issues the JWTs sent to the API', domain: 'Security', live: true },
  { name: 'IAM', role: 'A separate least-privilege role per function (write-only vs read-only)', domain: 'Security', live: true },
  { name: 'S3', role: 'Hosts this page as a static website', domain: 'Testing & Deployment', live: true },
  { name: 'SAM / CloudFormation', role: 'All infrastructure defined as code in one template', domain: 'Testing & Deployment', live: true },
  { name: 'CloudWatch Logs', role: 'Structured JSON logs from every function', domain: 'Troubleshooting & Optimization', live: true },
  { name: 'SQS + DLQ', role: 'Each redirect queues a click event; a consumer Lambda counts them in batches; repeated failures go to a dead-letter queue', domain: 'Development', live: true },
  { name: 'CloudWatch Alarms', role: 'Alarms when messages land in the dead-letter queue, and when the redirect function errors (triggers rollback)', domain: 'Troubleshooting & Optimization', live: true },
  { name: 'X-Ray', role: 'Traces each request across API Gateway, Lambda, DynamoDB and SQS', domain: 'Troubleshooting & Optimization', live: true },
  { name: 'CodeDeploy', role: 'Canary releases of the redirect function: 10% of traffic for 5 minutes, automatic rollback on errors. Defined in the template but switched off: not available on Free plan accounts', domain: 'Testing & Deployment', live: false },
];

function renderServices() {
  const body = $('services-body');
  for (const service of SERVICES) {
    const row = body.insertRow();
    row.insertCell().textContent = service.name;
    row.insertCell().textContent = service.role;
    row.insertCell().textContent = service.domain;

    const badge = document.createElement('span');
    badge.className = service.live ? 'badge live' : 'badge planned';
    badge.textContent = service.live ? 'Live' : 'Off';
    row.insertCell().appendChild(badge);
  }
}

// ---------------------------------------------------------------------------
// Auth (Amazon Cognito User Pool via amazon-cognito-identity-js)
//
// The library signs in with SRP (the password itself is never sent), stores
// the tokens in localStorage, and refreshes them when they expire.
// ---------------------------------------------------------------------------
let userPool = null;

const cognitoUser = (email) =>
  new AmazonCognitoIdentity.CognitoUser({ Username: email, Pool: userPool });

function authMessage(text, isError = false) {
  $('auth-message').textContent = text;
  $('auth-message').className = isError ? 'notice error' : 'notice';
  show('auth-message', Boolean(text));
}

// Resolves with the current ID token, or null when nobody is signed in.
// getSession() transparently uses the refresh token if the ID token expired.
function getIdToken() {
  return new Promise((resolve) => {
    const user = userPool?.getCurrentUser();
    if (!user) return resolve(null);
    user.getSession((err, session) => {
      resolve(err || !session?.isValid() ? null : session.getIdToken().getJwtToken());
    });
  });
}

// Switch the whole page between its signed-in and signed-out states.
async function refreshAuthState() {
  const token = await getIdToken();
  const signedIn = Boolean(token);

  show('auth-signed-out', !signedIn);
  show('auth-signed-in', signedIn);
  show('shorten-locked', !signedIn);
  show('shorten-form', signedIn);
  show('links-locked', !signedIn);
  show('links-panel', signedIn);

  if (signedIn) {
    // The ID token's payload is base64url JSON; read the email claim for display.
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    $('user-email').textContent = JSON.parse(atob(payload)).email || '';
    show('confirm-form', false);
    loadLinks();
  } else {
    show('shorten-result', false);
  }
}

function onSignIn(event) {
  event.preventDefault();
  const email = $('email-input').value.trim();
  const password = $('password-input').value;
  authMessage('Signing in...');

  const details = new AmazonCognitoIdentity.AuthenticationDetails({ Username: email, Password: password });
  cognitoUser(email).authenticateUser(details, {
    onSuccess: () => {
      $('password-input').value = '';
      authMessage('');
      refreshAuthState();
    },
    onFailure: (err) => {
      if (err.code === 'UserNotConfirmedException') {
        show('confirm-form');
        authMessage('Your email is not confirmed yet. Enter the code we emailed you.', true);
      } else {
        authMessage(err.message || 'Sign in failed', true);
      }
    },
  });
}

function onSignUp() {
  // Reuse the browser's own validation of the email/password fields.
  if (!$('auth-form').reportValidity()) return;
  const email = $('email-input').value.trim();
  const password = $('password-input').value;

  userPool.signUp(email, password, [], null, (err) => {
    if (err) return authMessage(err.message || 'Sign up failed', true);
    show('confirm-form');
    authMessage(`Account created. We emailed a confirmation code to ${email}.`);
  });
}

function onConfirm(event) {
  event.preventDefault();
  const email = $('email-input').value.trim();
  if (!email) return authMessage('Enter your email above first.', true);

  cognitoUser(email).confirmRegistration($('code-input').value.trim(), true, (err) => {
    if (err) return authMessage(err.message || 'Confirmation failed', true);
    show('confirm-form', false);
    $('code-input').value = '';
    authMessage('Email confirmed. You can sign in now.');
  });
}

function onResend() {
  const email = $('email-input').value.trim();
  if (!email) return authMessage('Enter your email above first.', true);

  cognitoUser(email).resendConfirmationCode((err) => {
    authMessage(err ? err.message : `A new code was sent to ${email}.`, Boolean(err));
  });
}

function onSignOut() {
  userPool.getCurrentUser()?.signOut();
  authMessage('');
  refreshAuthState();
}

// ---------------------------------------------------------------------------
// API helper: adds the ID token so API Gateway's Cognito authorizer lets us in.
// ---------------------------------------------------------------------------
async function callApi(path, options = {}) {
  const token = await getIdToken();
  if (!token) {
    refreshAuthState();
    throw new Error('Your session has expired. Please sign in again.');
  }

  let response;
  try {
    response = await fetch(`${config.apiUrl}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', Authorization: token },
    });
  } catch {
    // Network errors and CORS failures both end up here.
    throw new Error('Could not reach the API. Check config.js and your connection.');
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || `Request failed (HTTP ${response.status})`);
  }
  return data;
}

// ---------------------------------------------------------------------------
// Shorten form
// ---------------------------------------------------------------------------
async function onShortenSubmit(event) {
  event.preventDefault();
  show('shorten-error', false);
  show('shorten-result', false);

  const button = $('shorten-button');
  button.disabled = true;
  button.textContent = 'Shortening...';

  try {
    const data = await callApi('/shorten', {
      method: 'POST',
      body: JSON.stringify({
        url: $('url-input').value.trim(),
        expiresInDays: Number($('expiry-select').value),
      }),
    });

    $('short-link').textContent = data.shortUrl;
    $('short-link').href = data.shortUrl;
    $('copy-button').textContent = 'Copy';
    show('shorten-result');
    $('url-input').value = '';
    loadLinks();
  } catch (err) {
    $('shorten-error').textContent = err.message;
    show('shorten-error');
  } finally {
    button.disabled = false;
    button.textContent = 'Shorten';
  }
}

async function onCopyClick() {
  const text = $('short-link').textContent;
  try {
    // navigator.clipboard only exists on HTTPS / localhost. S3 website
    // endpoints are plain HTTP, so fall back to the older copy command.
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
    } else {
      const helper = document.createElement('textarea');
      helper.value = text;
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      helper.remove();
    }
    $('copy-button').textContent = 'Copied!';
  } catch {
    $('copy-button').textContent = 'Copy failed';
  }
}

// ---------------------------------------------------------------------------
// My Links table
// ---------------------------------------------------------------------------
async function loadLinks() {
  show('links-error', false);
  $('refresh-button').disabled = true;

  try {
    const { links } = await callApi('/my-links');
    const body = $('links-body');
    body.replaceChildren();

    for (const link of links) {
      const row = body.insertRow();

      const codeLink = document.createElement('a');
      codeLink.href = link.shortUrl;
      codeLink.textContent = link.code;
      codeLink.target = '_blank';
      codeLink.rel = 'noopener';
      row.insertCell().appendChild(codeLink);

      // textContent (never innerHTML): the URL is user input.
      row.insertCell().textContent = link.url;
      row.insertCell().textContent = link.clicks;
      row.insertCell().textContent = new Date(link.expiresAt).toLocaleDateString(undefined, {
        year: 'numeric', month: 'short', day: 'numeric',
      });
    }

    show('links-table', links.length > 0);
    show('links-empty', links.length === 0);
  } catch (err) {
    $('links-error').textContent = err.message;
    show('links-error');
  } finally {
    $('refresh-button').disabled = false;
  }
}

// ---------------------------------------------------------------------------
// Start-up
// ---------------------------------------------------------------------------
renderServices();

const configured = config.apiUrl && config.userPoolId && config.userPoolClientId;

if (!configured || !window.AmazonCognitoIdentity) {
  show('config-warning');
  show('auth-signed-out', false);
} else {
  userPool = new AmazonCognitoIdentity.CognitoUserPool({
    UserPoolId: config.userPoolId,
    ClientId: config.userPoolClientId,
  });

  $('auth-form').addEventListener('submit', onSignIn);
  $('signup-button').addEventListener('click', onSignUp);
  $('confirm-form').addEventListener('submit', onConfirm);
  $('resend-button').addEventListener('click', onResend);
  $('signout-button').addEventListener('click', onSignOut);
  $('shorten-form').addEventListener('submit', onShortenSubmit);
  $('copy-button').addEventListener('click', onCopyClick);
  $('refresh-button').addEventListener('click', loadLinks);

  refreshAuthState();
}
