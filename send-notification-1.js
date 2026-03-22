// netlify/functions/send-notification.js
// Broadcasts a push notification to all FCM tokens stored in JSONbin.
// Called by admin panel → POST /.netlify/functions/send-notification

const https = require('https');

// ── CONFIG — set these in Netlify Dashboard → Environment Variables ──
const FIREBASE_PROJECT_ID   = process.env.FIREBASE_PROJECT_ID   || 'funaab-cup';
const FIREBASE_CLIENT_EMAIL = process.env.FIREBASE_CLIENT_EMAIL || '';
const FIREBASE_PRIVATE_KEY  = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
const JSONBIN_BIN_ID        = process.env.JSONBIN_BIN_ID        || '69a32436ae596e708f52c8f4';
const JSONBIN_API_KEY       = process.env.JSONBIN_API_KEY       || '$2a$10$7P7BU2SqnDSRtT3zMwItIuR.VpFWI663Im/L5GgTF6ZPFpTG48L0C';

// ── Minimal JWT signer (no external deps) ──
function base64urlEncode(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

async function getAccessToken() {
  const now = Math.floor(Date.now() / 1000);
  const header  = base64urlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64urlEncode(JSON.stringify({
    iss:   FIREBASE_CLIENT_EMAIL,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud:   'https://oauth2.googleapis.com/token',
    iat:   now,
    exp:   now + 3600
  }));

  const crypto = require('crypto');
  const sign = crypto.createSign('RSA-SHA256');
  sign.update(header + '.' + payload);
  const signature = base64urlEncode(sign.sign(FIREBASE_PRIVATE_KEY));
  const jwt = header + '.' + payload + '.' + signature;

  // Exchange JWT for access token
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    }).toString();

    const req = https.request({
      hostname: 'oauth2.googleapis.com',
      path: '/token',
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body)
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (json.access_token) resolve(json.access_token);
          else reject(new Error('No access_token: ' + data));
        } catch(e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ── Fetch all FCM tokens from JSONbin ──
async function getTokens() {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.jsonbin.io',
      path: '/v3/b/' + JSONBIN_BIN_ID + '/latest',
      method: 'GET',
      headers: {
        'X-Master-Key': JSONBIN_API_KEY,
        'X-Bin-Meta': 'false'
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(Array.isArray(json.fcmTokens) ? json.fcmTokens : []);
        } catch(e) { resolve([]); }
      });
    });
    req.on('error', () => resolve([]));
    req.end();
  });
}

// ── Send one FCM message ──
function sendFCM(token, title, body, type, page, accessToken) {
  return new Promise((resolve) => {
    const iconMap = {
      'goal':     'https://img.icons8.com/color/96/football2.png',
      'red-card': 'https://img.icons8.com/color/96/red-card.png',
      'match':    'https://img.icons8.com/color/96/stadium.png',
      'info':     'https://img.icons8.com/color/96/megaphone.png'
    };

    const message = {
      message: {
        token: token,
        notification: { title, body },
        data: { type: type || 'info', page: page || '' },
        webpush: {
          notification: {
            icon: iconMap[type] || iconMap['info'],
            badge: 'https://img.icons8.com/color/96/football2.png',
            vibrate: [200, 100, 200]
          },
          fcm_options: { link: page ? '/?page=' + page : '/' }
        },
        android: {
          priority: (type === 'goal' || type === 'red-card') ? 'high' : 'normal',
          notification: { sound: 'default', channel_id: 'funaab_alerts' }
        },
        apns: {
          payload: { aps: { sound: 'default', badge: 1 } }
        }
      }
    };

    const payload = JSON.stringify(message);
    const req = https.request({
      hostname: 'fcm.googleapis.com',
      path: '/v1/projects/' + FIREBASE_PROJECT_ID + '/messages:send',
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    }, res => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('error', e => resolve({ status: 0, data: e.message }));
    req.write(payload);
    req.end();
  });
}

// ── Netlify Handler ──
exports.handler = async function(event) {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Content-Type': 'application/json'
  };

  if (event.httpMethod === 'OPTIONS') {
    return { statusCode: 200, headers, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers, body: JSON.stringify({ error: 'Method not allowed' }) };
  }

  try {
    const { title, body, type, page } = JSON.parse(event.body || '{}');
    if (!title || !body) {
      return { statusCode: 400, headers, body: JSON.stringify({ error: 'title and body required' }) };
    }

    // Get Firebase access token
    const accessToken = await getAccessToken();

    // Get all subscriber tokens
    const tokens = await getTokens();
    if (!tokens.length) {
      return { statusCode: 200, headers, body: JSON.stringify({ ok: true, sent: 0, message: 'No subscribers yet' }) };
    }

    // Send to all tokens (in parallel, max 100 at a time)
    let sent = 0, failed = 0;
    const chunks = [];
    for (let i = 0; i < tokens.length; i += 100) chunks.push(tokens.slice(i, i + 100));

    for (const chunk of chunks) {
      const results = await Promise.all(
        chunk.map(token => sendFCM(token, title, body, type, page, accessToken))
      );
      results.forEach(r => r.status === 200 ? sent++ : failed++);
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ ok: true, sent, failed, total: tokens.length })
    };

  } catch (err) {
    console.error('send-notification error:', err);
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: err.message })
    };
  }
};
