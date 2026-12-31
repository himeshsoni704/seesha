'use strict';
const el = id => document.getElementById(id);
const online = ['/send', '/watch'].includes(location.pathname);
const receiver = !!window.Mira || location.pathname === '/watch';
const Q = MiraQuality;
// Add #relay to the gateway address to test the TURN path on its own.
const relayOnly = location.hash === '#relay';
// Test mode (--no-pin) uses a public key, so the exchange stays the same but protects nothing.
const OPEN_CODE = '0'.repeat(32);
const MAX_DEVICES = 4;
let iceServers = [];
let openDesktop = false;
let current;
window.miraSamples = [];

const statusText = text => { el('status').textContent = text; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const bytes = text => new TextEncoder().encode(text);
const bridgeErrors = {
  'error:address': 'Enter the desktop\'s private Wi-Fi address, such as 192.168.1.20, without a port.',
  'error:unreachable': 'Cannot reach the desktop. Check the address, that both devices share one Wi-Fi network, and that the firewall allows TCP 8787.',
  'error:invitation': 'No open invitation. Choose the screen again on the desktop and connect within two minutes.'
};
const captureErrors = {
  NotAllowedError: 'Screen sharing was cancelled or blocked. Allow screen recording and try again.',
  NotFoundError: 'No screen or window is available to share.',
  NotReadableError: 'The system could not capture that surface. On Wayland, check the desktop portal and PipeWire.'
};
const remember = {
  get: () => { try { return localStorage.getItem('host') || ''; } catch { return ''; } },
  set: host => { try { localStorage.setItem('host', host); } catch { /* Not essential */ } }
};

async function control(path, body) {
  const response = await fetch('/' + path, {
    method: body === undefined ? 'GET' : 'POST', body,
    headers: {'X-Mira': '1'}, cache: 'no-store', keepalive: path === 'stop'
  });
  if (!response.ok) throw Error('Desktop service unavailable. Restart Mira.');
  return response.text();
}

async function importCode(code) {
  const hex = code.replace(/\s/g, '');
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw Error('Enter all 32 pairing digits.');
  const raw = Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function seal(key, type, sdp) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    {name: 'AES-GCM', iv, additionalData: bytes('mira/1/' + type)}, key, bytes(sdp));
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)));
}

async function unseal(key, type, data) {
  try {
    const packet = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const clear = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: packet.slice(0, 12), additionalData: bytes('mira/1/' + type)
    }, key, packet.slice(12));
    return {type, sdp: new TextDecoder().decode(clear)};
  } catch {
    throw Error('Pairing failed. Check the code and try again.');
  }
}

function connection() {
  return new RTCPeerConnection({iceServers, iceTransportPolicy: relayOnly ? 'relay' : 'all'});
}

async function description(pc, alive) {
  await pc.setLocalDescription();
  for (let i = 0; i < 100 && alive(); i++) {
    if (pc.iceGatheringState === 'complete') {
      const sdp = pc.localDescription.sdp;
      if (!sdp.includes('a=candidate:')) throw Error('No WebRTC network route. Check browser policy and Wi-Fi.');
      return sdp;
    }
    await delay(100);
  }
  throw Error('Network setup timed out. Check Wi-Fi and retry.');
}

// Data channel messages come from the other device, so treat every field as untrusted.
function post(channel, message) {
  if (channel?.readyState === 'open') channel.send(JSON.stringify(message));
}
function listen(channel, handle) {
  channel.onmessage = event => {
    if (typeof event.data !== 'string' || event.data.length > 20000) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.t === 'text' && typeof message.v === 'string') {
      el('received').textContent = message.v.slice(0, 4000);
      el('received').hidden = el('copy').hidden = false;
    } else handle(message);
  };
}

function resetPage(message) {
  el('stats').textContent = '';
  el('sound').hidden = true;
  el('share').hidden = true;
  el('video').muted = true;
  el('video').srcObject = null;
  el('video').hidden = true;
  document.body.classList.remove('live');
  el('options').hidden = receiver;
  el('secret').hidden = true;
  el('secret').textContent = '';
  el('code').value = '';
  el('start').disabled = false;
  el('stop').disabled = true;
  statusText(message);
}

function endCast(message = 'Stopped') {
  const s = current;
  if (!s) return;
  current = null;
  clearTimeout(s.timer);
  clearTimeout(s.lost);
  clearInterval(s.ticker);
  if (receiver) { saveSetting(s); s.pc?.close(); }
  else {
    for (const p of [...s.peers]) dropPeer(s, p, true);
    if (s.pending) closePeer(s.pending, false);
    s.stream?.getTracks().forEach(track => track.stop());
    control('stop', '').catch(() => statusText('Capture stopped. Service unreachable.'));
  }
  resetPage(message);
}
window.endCast = endCast;
window.addEventListener('pagehide', () => endCast());
el('stop').onclick = () => endCast();

// ---------------------------------------------------------------- Sender

function newPeer(s) {
  const p = {pc: connection(), rows: [], request: {}, rx: {}, device: s.nextDevice, applied: '', hits: 0};
  p.channel = p.pc.createDataChannel('mira');
  listen(p.channel, message => {
    if (message.t === 'stats') p.rx = Q.receiverColumns(message.v);
    if (message.t === 'want') {
      p.request = {
        mode: ['readable', 'smooth', 'balanced', 'latency'].includes(message.mode) ? message.mode : null,
        height: [540, 720].includes(message.height) ? message.height : 0
      };
      apply(s, p);
    }
  });
  // Each viewer gets its own track copy so that its encoder settings are independent.
  p.track = s.stream.getVideoTracks()[0].clone();
  const transceiver = p.pc.addTransceiver(p.track, {direction: 'sendonly', streams: [s.stream]});
  for (const sound of s.stream.getAudioTracks())
    p.pc.addTransceiver(sound, {direction: 'sendonly', streams: [s.stream]});
  p.sender = transceiver.sender;
  // Adapted from webrtc/samples change-codecs. See docs/WebRTC-Samples-LICENSE.txt.
  if (transceiver.setCodecPreferences) {
    const {codecs} = RTCRtpSender.getCapabilities('video');
    const rank = c => Number(c.mimeType.toLowerCase() !== 'video/' + s.codec.toLowerCase());
    transceiver.setCodecPreferences(codecs.sort((a, b) => rank(a) - rank(b)));
  }
  if (s.adaptive !== 'off') p.controller = new Q.Controller(s.fps);
  p.predictor = new MiraPredictor.Predictor(MiraModel);
  return p;
}

// Combine the chosen mode, the viewer's request and the adaptive step.
async function apply(s, p) {
  const params = p.sender.getParameters();
  if (!params.encodings?.length) return;
  const mode = p.request.mode || (s.optimise === 'auto' ? s.content : s.optimise);
  const preset = Q.preset(mode, s.fps);
  const step = p.controller ? p.controller.step : Q.ladder[0];
  const size = p.track.getSettings().height || s.height;
  // A sweep captures once at full size and scales down for each profile.
  const largest = Math.min(p.request.height || Infinity, s.plan ? s.height : Infinity);
  const limit = size > largest ? size / largest : 1;
  const encoding = {
    maxBitrate: Math.round(s.maxBitrate * preset.bitrate * step.bitrate),
    maxFramerate: Math.max(1, Math.round(preset.fps * step.fps)),
    scaleResolutionDownBy: Math.max(step.scale, limit)
  };
  const signature = JSON.stringify([encoding, preset.hint, preset.degradation]);
  if (signature === p.applied) return;
  p.track.contentHint = preset.hint;
  Object.assign(params.encodings[0], encoding);
  params.degradationPreference = preset.degradation;
  try {
    await p.sender.setParameters(params);
    p.applied = signature;
  } catch { /* Keep browser defaults */ }
}

function saveReport(s, p) {
  if (online || p.rows.length < 3) return;
  const name = Q.reportName(s.started, s.profile, s.codec, s.optimise, s.adaptive, p.device);
  control('report/' + name, Q.csv(p.rows))
    .then(path => { el('saved').textContent = 'Report saved to ' + path; })
    .catch(() => { el('saved').textContent = 'Could not save the report. Use the button instead.'; });
}

function closePeer(p, polite) {
  if (polite) post(p.channel, {t: 'bye'});
  p.track.stop();
  // Give the goodbye a moment to leave before the transport closes.
  setTimeout(() => p.pc.close(), polite ? 200 : 0);
}

function dropPeer(s, p, polite) {
  // The last setting of a sweep ends the cast, which says goodbye to the viewer.
  if (current === s && s.plan && s.peers.has(p) && s.step + 1 >= s.plan.length)
    return endCast('All ' + s.plan.length + ' settings tested. Reports are in reports/.');
  if (!s.peers.delete(p)) return;
  clearTimeout(p.lost);
  clearTimeout(p.sweep);
  if (current === s && s.plan) s.step++;
  saveReport(s, p);
  closePeer(p, polite);
  if (current !== s) return;
  if (!s.more && !s.peers.size) return endCast('Disconnected');
  showPeers(s);
  if (s.more) invite(s);
}

function showPeers(s) {
  const n = s.peers.size;
  statusText(n ? 'Sharing with ' + n + (n === 1 ? ' device' : ' devices')
    : openDesktop ? 'Open for connections…' : 'Waiting for Android…');
  el('share').hidden = !n;
  if (s.plan) {
    statusText('Test ' + (s.step + 1) + ' of ' + s.plan.length + ': ' + s.profile.replace(':', 'p') + ', ' +
      s.codec + ', ' + s.optimise + ', adaptation ' + s.adaptive + (n ? '' : ' (waiting for viewer)'));
  }
}

function watch(s, p) {
  p.pc.onconnectionstatechange = () => {
    if (current !== s || !s.peers.has(p)) return;
    const state = p.pc.connectionState;
    clearTimeout(p.lost);
    if (state === 'connected') {
      apply(s, p);
      showPeers(s);
      if (s.plan && !p.sweep) p.sweep = setTimeout(() => dropPeer(s, p), s.seconds * 1000);
    }
    else if (state === 'disconnected') p.lost = setTimeout(() => dropPeer(s, p), 5000);
    else if (state === 'failed') {
      if (!s.more && s.peers.size === 1)
        endCast('Connection failed. Check for guest or client isolation, a VPN or a firewall blocking UDP.');
      else dropPeer(s, p);
    } else if (state === 'closed') dropPeer(s, p);
  };
  p.channel.onclose = () => dropPeer(s, p);
  p.lost = setTimeout(() => dropPeer(s, p), 30000);
}

// Publish an invitation and wait for one viewer. Repeats while more are welcome.
async function invite(s) {
  if (s.inviting || current !== s) return;
  s.inviting = true;
  const alive = () => current === s;
  try {
    while (alive() && s.peers.size < (s.plan ? 1 : MAX_DEVICES)) {
      if (s.plan) use(s, s.plan[s.step]);
      const p = s.pending = newPeer(s);
      const offer = await seal(s.key, 'offer', await description(p.pc, alive));
      if (!alive()) return;
      await control('offer', offer);
      if (!alive()) return;
      if (!openDesktop) {
        el('secret').textContent = s.code.match(/..../g).join(' ');
        el('secret').hidden = false;
      }
      showPeers(s);
      const deadline = Date.now() + 110000;
      let answer;
      while (alive() && !answer && Date.now() < deadline) {
        await delay(350);
        if (!alive()) return;
        const data = await control('answer');
        if (data) try { answer = await unseal(s.key, 'answer', data); } catch { /* Wrong code */ }
      }
      if (!alive()) return;
      if (!answer) {
        closePeer(p, false);
        s.pending = null;
        if (s.more) continue;
        return endCast('Invitation expired. Start again.');
      }
      // On a LAN, start near the target bitrate. Online, let WebRTC probe gently.
      if (!online) answer.sdp = Q.startBitrate(answer.sdp, Math.min(s.maxBitrate, 6000000) / 1000);
      await control('stop', '');
      try { await p.pc.setRemoteDescription(answer); }
      catch { closePeer(p, false); s.pending = null; continue; }
      if (!alive()) return;
      s.pending = null;
      s.nextDevice++;
      s.peers.add(p);
      el('secret').hidden = true;
      el('secret').textContent = '';
      statusText('Connecting…');
      watch(s, p);
      await apply(s, p);
      if (!s.more || s.plan) return;
    }
  } catch (e) {
    if (alive()) endCast(e.message || 'Connection failed');
  } finally {
    s.inviting = false;
  }
}

function classify(s) {
  if (!s.preview.videoWidth) return;
  const {WIDTH, HEIGHT} = MiraContent;
  s.canvas.drawImage(s.preview, 0, 0, WIDTH, HEIGHT);
  const {data} = s.canvas.getImageData(0, 0, WIDTH, HEIGHT);
  const grey = new Uint8Array(WIDTH * HEIGHT);
  for (let i = 0; i < grey.length; i++)
    grey[i] = (data[i * 4] * 3 + data[i * 4 + 1] * 6 + data[i * 4 + 2]) / 10;
  s.content = s.classifier.update(grey);
}

async function measure(s, p) {
  if (p.pc.connectionState !== 'connected') return;
  const next = Q.sample(await p.pc.getStats(), false, p.previous);
  if (!next || current !== s) return;
  p.previous = next.raw;
  const v = next.values;
  let predicted = null;
  if (v.mbps != null) {
    predicted = p.predictor.update(v, s.maxBitrate / 1e6);
    p.controller?.update(v);
    // Act only after two confident seconds. Otherwise the prediction is just logged.
    p.hits = predicted > 0.7 ? p.hits + 1 : 0;
    if (s.adaptive === 'predict' && p.hits >= 2) p.controller?.preempt();
    await apply(s, p);
  }
  const level = p.controller ? p.controller.level : 0;
  const row = {seconds: p.rows.length + 1, device: p.device, profile: s.profile, codecRequested: s.codec,
    adaptive: s.adaptive, optimise: p.request.mode || s.optimise, content: s.content, level,
    predicted: predicted == null ? null : Math.round(predicted * 100) / 100,
    targetFps: s.fps, targetHeight: p.request.height || s.height, targetMbps: s.maxBitrate / 1e6,
    ...v, ...p.rx};
  row.delayMs = Q.delayMs(row);
  if (p.rows.length < 3600) p.rows.push(row);
  if (p === [...s.peers][0]) {
    window.miraSamples = p.rows;
    el('stats').textContent = Q.describe(v) + ' · ' + s.content + (level ? ' · Adapted, step ' + level : '');
    el('report').hidden = false;
  }
  if (p.rows.length % 30 === 0) saveReport(s, p);
}

function use(s, {profile, codec, optimise, adaptive}) {
  const [height, fps] = profile.split(':').map(Number);
  Object.assign(s, {profile, height, fps, maxBitrate: Q.profiles[profile], codec, optimise, adaptive,
    started: new Date()});
}

async function send(s) {
  Object.assign(s, {more: el('more').checked, content: 'mixed', classifier: new MiraContent.Classifier(),
    peers: new Set(), nextDevice: 1});
  use(s, {profile: el('profile').value, codec: el('codec').value, optimise: el('optimise').value,
    adaptive: el('adaptive').value});
  if (el('sweep').value) {
    const able = RTCRtpSender.getCapabilities('video').codecs.map(c => c.mimeType.split('/')[1]);
    s.plan = Q.sweep(el('sweep').value, ['H264', 'VP8', 'VP9', 'AV1'].filter(c => able.includes(c)));
    s.step = 0;
    s.seconds = Math.min(300, Math.max(5, Number(el('seconds').value) || 25));
    s.more = true;
  }
  const {plan} = s;
  const height = plan ? 1080 : s.height;
  const fps = plan ? 60 : s.fps;
  const audio = el('audio').checked;
  el('options').hidden = true;
  statusText('Choose what to share…');
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {width: {ideal: Math.round(height * 16 / 9)}, height: {ideal: height}, frameRate: {ideal: fps, max: fps}}, audio
  });
  if (current !== s) return stream.getTracks().forEach(t => t.stop());
  s.stream = stream;
  stream.getVideoTracks()[0].onended = () => { if (current === s) endCast(); };
  s.preview = document.createElement('video');
  s.preview.muted = true;
  s.preview.srcObject = stream;
  s.preview.play().catch(() => {});
  s.canvas = Object.assign(document.createElement('canvas'),
    {width: MiraContent.WIDTH, height: MiraContent.HEIGHT}).getContext('2d', {willReadFrequently: true});
  statusText('Preparing invitation…');
  s.code = openDesktop ? OPEN_CODE : Array.from(crypto.getRandomValues(new Uint8Array(16)),
    b => b.toString(16).padStart(2, '0')).join('');
  s.key = await importCode(s.code);
  let beats = 0;
  s.ticker = setInterval(async () => {
    classify(s);
    for (const p of s.peers) {
      if (p.pc.connectionState === 'closed') dropPeer(s, p);
      else measure(s, p).catch(() => {});
    }
    if (++beats % 3 === 0) {
      try { await control('health'); }
      catch { if (current === s) endCast('Desktop service stopped'); }
    }
  }, 1000);
  await invite(s);
}

// ---------------------------------------------------------------- Receiver

function want() {
  return {t: 'want', mode: el('want').value || null, height: Number(el('height').value)};
}

function retry(s, message) {
  if (current !== s || s.retrying) return;
  if (s.bye || !s.connected || s.attempts >= 10) return endCast(message);
  saveSetting(s);
  s.retrying = true;
  s.attempts++;
  s.previous = null;
  statusText('Reconnecting… attempt ' + s.attempts);
  clearTimeout(s.lost);
  s.pc.close();
  s.lost = setTimeout(async () => {
    if (current !== s) return;
    s.retrying = false;
    try { await receive(s); }
    catch { retry(s, message); }
  }, 2000);
}

// A sender running a sweep names its current setting. The computer watching it with
// --view saves one report for each. Every value comes from the other device.
function noteSetting(s, m) {
  const numbers = [m.height, m.fps, m.mbps].every(n => Number.isFinite(n) && n > 0 && n < 10000);
  if (!numbers || !['H264', 'VP8'].includes(m.codec) || s.setting?.label === m.label) return;
  saveSetting(s);
  s.setting = {label: m.label, height: m.height, fps: m.fps, mbps: m.mbps, codec: m.codec, started: new Date()};
  s.rows = [];
}

function saveSetting(s) {
  const set = s.setting;
  s.setting = null;
  if (!set || !online || location.hostname !== '127.0.0.1' || s.rows.length < 3) return;
  const rows = s.rows.map(row => ({...row, device: 1, profile: set.height + ':' + set.fps,
    codecRequested: set.codec, adaptive: 'off', optimise: 'sweep', targetFps: set.fps,
    targetHeight: set.height, targetMbps: set.mbps, rxWidth: row.width, rxHeight: row.height, rxFps: row.fps}));
  const name = Q.reportName(set.started, set.height + ':' + set.fps, set.codec, 'viewer',
    String(set.mbps).replace('.', '-') + 'mbps', 1);
  control('report/' + name, Q.csv(rows))
    .then(path => { el('saved').textContent = 'Report saved to ' + path; })
    .catch(() => { el('saved').textContent = 'Could not save the report.'; });
}

async function receive(s) {
  const alive = () => current === s;
  const pc = s.pc = connection();
  const mine = () => alive() && s.pc === pc;
  clearTimeout(s.timer);
  s.timer = setTimeout(() => { if (mine()) retry(s, 'Connection timed out.'); }, 30000);
  pc.onconnectionstatechange = () => {
    if (!mine()) return;
    const state = pc.connectionState;
    clearTimeout(s.lost);
    if (state === 'connected') {
      clearTimeout(s.timer);
      s.connected = true;
      s.attempts = 0;
      statusText('Connected');
    } else if (state === 'disconnected') {
      statusText('Connection interrupted…');
      s.lost = setTimeout(() => retry(s, 'Disconnected'), 5000);
    } else if (state === 'failed') {
      retry(s, 'Connection failed. Check for guest or client isolation, a VPN or a firewall blocking UDP.');
    } else if (state === 'closed') retry(s, 'Disconnected');
  };
  pc.ondatachannel = ({channel}) => {
    s.channel = channel;
    listen(channel, message => {
      if (message.t === 'bye') { s.bye = true; endCast('The sender stopped sharing.'); }
      if (message.t === 'setting') noteSetting(s, message);
    });
    channel.onopen = () => { if (mine()) { el('share').hidden = false; post(channel, want()); } };
    channel.onclose = () => { if (mine()) retry(s, 'Disconnected'); };
  };
  const stream = new MediaStream();
  pc.ontrack = event => {
    if (!mine()) return;
    stream.addTrack(event.track);
    if (event.track.kind === 'audio') {
      el('sound').hidden = false;
      el('sound').textContent = 'Enable sound';
      return;
    }
    s.video = event.receiver;
    setBuffer(s);
    el('video').srcObject = stream;
    el('video').hidden = false;
    document.body.classList.add('live');
  };
  const exchange = async answer => {
    if (online) return answer ? control('viewer/answer', answer) : control('viewer/offer');
    const result = window.Mira.exchange(s.host, answer);
    if (result.startsWith('error')) throw Error(bridgeErrors[result] || bridgeErrors['error:unreachable']);
    return result;
  };
  statusText(s.attempts ? 'Reconnecting… attempt ' + s.attempts : 'Checking invitation…');
  await pc.setRemoteDescription(await unseal(s.key, 'offer', await exchange('')));
  const answer = await seal(s.key, 'answer', await description(pc, mine));
  if (!mine()) return;
  await exchange(answer);
  el('code').value = '';
  statusText('Connecting…');
}

function setBuffer(s) {
  if (s.video && 'jitterBufferTarget' in s.video) {
    try { s.video.jitterBufferTarget = Q.jitterTarget(el('want').value); } catch { /* Browser default */ }
  }
}

async function watchStats(s) {
  if (s.pc.connectionState !== 'connected') return;
  const next = Q.sample(await s.pc.getStats(), true, s.previous);
  if (!next || current !== s) return;
  s.previous = next.raw;
  post(s.channel, {t: 'stats', v: next.values});
  if (s.rows.length < 3600) s.rows.push({seconds: s.rows.length + 1, ...next.values});
  window.miraSamples = s.rows;
  el('stats').textContent = Q.describe(next.values);
  if (!window.Mira) el('report').hidden = false;
}

async function join(s) {
  s.host = el('host').value.trim();
  let open = false;
  if (online) open = await control('mode').catch(() => '') === 'open';
  else if (window.Mira.mode) {
    const mode = window.Mira.mode(s.host);
    if (mode.startsWith('error')) throw Error(bridgeErrors[mode] || bridgeErrors['error:unreachable']);
    open = mode === 'open';
  }
  s.key = await importCode(open ? OPEN_CODE : el('code').value);
  if (!online) remember.set(s.host);
  Object.assign(s, {rows: [], attempts: 0});
  s.ticker = setInterval(() => watchStats(s).catch(() => {}), 1000);
  await receive(s);
}

function findDesktops() {
  if (!window.Mira?.discover) return;
  el('found').textContent = 'Searching…';
  // The bridge call blocks, so let the message paint first.
  setTimeout(() => {
    const lines = window.Mira.discover().split('\n').filter(Boolean);
    el('found').textContent = lines.length ? '' : 'None found. Type the address instead.';
    for (const line of lines) {
      const [host, mode, name] = line.split(' ');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name + ' · ' + host + (mode === 'open' ? ' · no code' : '');
      button.onclick = () => {
        el('host').value = host;
        el('codefield').hidden = mode === 'open';
        if (mode === 'open') el('start').click();
        else el('code').focus();
      };
      el('found').append(button);
    }
  }, 50);
}

// ---------------------------------------------------------------- Controls

el('sound').onclick = async () => {
  const video = el('video');
  video.muted = !video.muted;
  try { await video.play(); }
  catch { video.muted = true; }
  el('sound').textContent = video.muted ? 'Enable sound' : 'Mute';
};

el('send').onclick = () => {
  const message = {t: 'text', v: el('text').value.slice(0, 4000)};
  if (!current || !message.v) return;
  if (receiver) post(current.channel, message);
  else for (const p of current.peers) post(p.channel, message);
  el('text').value = '';
};
el('copy').onclick = () => navigator.clipboard?.writeText(el('received').textContent)
  .catch(() => statusText('Select the text and copy it manually.'));

el('want').onchange = () => {
  if (!current || !receiver) return;
  setBuffer(current);
  post(current.channel, want());
};
el('height').onchange = el('want').onchange;

el('report').onclick = () => {
  if (!window.miraSamples.length) return;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([Q.csv(window.miraSamples)], {type: 'text/csv'}));
  link.download = Q.reportName(new Date(), el('profile').value, el('codec').value,
    el('optimise').value, el('adaptive').value, window.miraSamples[0].device || 1);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

el('start').onclick = async () => {
  if (current) return;
  if (!window.RTCPeerConnection || !crypto.subtle || (!receiver && !navigator.mediaDevices?.getDisplayMedia)) {
    return statusText('Update Chrome or Android System WebView to use Mira.');
  }
  try { connection().close(); }
  catch { return statusText('Invalid ICE server configuration'); }
  const s = current = {peers: new Set()};
  window.miraSamples = [];
  el('report').hidden = true;
  el('saved').textContent = '';
  el('received').hidden = el('copy').hidden = true;
  el('start').disabled = true;
  el('stop').disabled = false;
  try { await (receiver ? join(s) : send(s)); }
  catch (e) { if (current === s) endCast(captureErrors[e.name] || e.message || 'Connection failed'); }
};

if (online) {
  el('start').disabled = true;
  el('help').textContent = 'Open ' + location.origin + '/watch on your receiver and enter the code privately within two minutes.';
  control('ice').then(data => {
    iceServers = JSON.parse(data);
    if (!Array.isArray(iceServers)) throw Error();
    el('start').disabled = false;
    if (!iceServers.length && location.hostname !== '127.0.0.1') statusText('No STUN or TURN configured. Internet connections may fail.');
  }).catch(() => statusText('Check gateway ICE configuration.'));
} else if (!receiver) {
  el('start').disabled = true;
  control('mode').then(mode => {
    openDesktop = mode === 'open';
    el('openwarn').hidden = !openDesktop;
    el('more').checked = openDesktop;
    el('start').disabled = false;
  }).catch(() => statusText('Desktop service unavailable. Restart Mira.'));
}
if (receiver) {
  el('options').hidden = true;
  el('host').parentElement.hidden = online;
  el('find').hidden = !window.Mira?.discover;
  el('find').onclick = findDesktops;
  el('sharephone').hidden = !window.Mira?.shareScreen;
  el('sharephone').onclick = () => window.Mira.shareScreen();
  el('title').textContent = 'Connect to a screen';
  el('help').textContent = online ? 'Enter the private code from the sender.' : 'Start Mira on your desktop and join the same Wi-Fi network.';
  el('fields').hidden = false;
  el('start').textContent = 'Connect';
  el('host').value = remember.get();
  findDesktops();
}
