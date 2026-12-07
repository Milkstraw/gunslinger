// The link between the two phones: a WebRTC data channel set up through
// PeerJS's free public matchmaking server. Once the phones find each other,
// messages go straight between them (or through PeerJS's relay when a network
// blocks a direct link). Add ?local to the address to test with two browser
// tabs on one computer instead; that uses a BroadcastChannel and no network.
//
// Both ends take the same callbacks: onReady(code), onConnect(), onMessage(m),
// onClose(), onError(kind). The PeerJS script tag puts `Peer` on window.

const PREFIX = 'quickdraw-v1-';
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ';           // no I, L or O to misread
const CONNECT_TIMEOUT_MS = 15000;

export function makeCode() {
  let s = '';
  for (let i = 0; i < 4; i++) s += LETTERS[Math.floor(Math.random() * LETTERS.length)];
  return s;
}

export const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);

// Drop undefined values and anything that isn't plain data.
const clean = m => JSON.parse(JSON.stringify(m));

export function hostRoom(code, cb, local) {
  if (local) return localLink('host', code, cb);
  if (!window.Peer) { setTimeout(() => cb.onError?.('no-peerjs'), 0); return { send() {}, close() {} }; }
  const peer = new window.Peer(PREFIX + code, { debug: 1 });
  let conn = null;
  peer.on('open', () => cb.onReady?.(code));
  peer.on('connection', c => {
    if (conn) {                                    // a third phone: say the table is full
      c.on('open', () => { c.send({ t: 'busy' }); setTimeout(() => c.close(), 800); });
      return;
    }
    conn = c;
    c.on('open', () => cb.onConnect?.());
    c.on('data', m => cb.onMessage?.(m));
    c.on('close', () => { if (conn === c) { conn = null; cb.onClose?.(); } });
    c.on('error', () => cb.onError?.('link'));
  });
  // Losing the matchmaking server doesn't drop a duel already under way.
  peer.on('disconnected', () => { if (!peer.destroyed) setTimeout(() => !peer.destroyed && peer.reconnect(), 1500); });
  peer.on('error', e => cb.onError?.(e?.type || 'error'));
  return {
    send: m => { if (conn?.open) conn.send(clean(m)); },
    close: () => { try { conn?.close(); peer.destroy(); } catch {} },
  };
}

export function joinRoom(code, cb, local) {
  if (local) return localLink('guest', code, cb);
  if (!window.Peer) { setTimeout(() => cb.onError?.('no-peerjs'), 0); return { send() {}, close() {} }; }
  const peer = new window.Peer({ debug: 1 });
  let conn = null, opened = false;
  const giveUp = setTimeout(() => { if (!opened) cb.onError?.('timeout'); }, CONNECT_TIMEOUT_MS);
  peer.on('open', () => {
    conn = peer.connect(PREFIX + code, { reliable: true });
    conn.on('open', () => { opened = true; clearTimeout(giveUp); cb.onConnect?.(); });
    conn.on('data', m => (m?.t === 'busy' ? cb.onError?.('busy') : cb.onMessage?.(m)));
    conn.on('close', () => { if (opened) cb.onClose?.(); });
    conn.on('error', () => cb.onError?.('link'));
  });
  peer.on('error', e => { clearTimeout(giveUp); cb.onError?.(e?.type || 'error'); });
  return {
    send: m => { if (conn?.open) conn.send(clean(m)); },
    close: () => { clearTimeout(giveUp); try { conn?.close(); peer.destroy(); } catch {} },
  };
}

// Two tabs on one computer. Each tab has its own clock, so sync still gets tested.
function localLink(role, code, cb) {
  const ch = new BroadcastChannel('quickdraw-' + code);
  const other = role === 'host' ? 'guest' : 'host';
  let open = false, retry = null;
  const post = (kind, data) => ch.postMessage({ from: role, kind, data });
  ch.onmessage = e => {
    const { from, kind, data } = e.data || {};
    if (from !== other) return;
    if (kind === 'hi' && role === 'host') {
      post('hi-back');
      if (!open) { open = true; cb.onConnect?.(); }
    } else if (kind === 'hi-back' && role === 'guest' && !open) {
      open = true; clearInterval(retry); cb.onConnect?.();
    } else if (kind === 'msg' && open) {
      cb.onMessage?.(data);
    } else if (kind === 'bye' && open) {
      open = false; cb.onClose?.();
    }
  };
  const bye = () => post('bye');
  addEventListener('pagehide', bye);
  if (role === 'host') setTimeout(() => cb.onReady?.(code), 0);
  else { post('hi'); retry = setInterval(() => post('hi'), 500); }
  return {
    send: m => { if (open) post('msg', clean(m)); },
    close: () => { bye(); clearInterval(retry); removeEventListener('pagehide', bye); ch.close(); },
  };
}
