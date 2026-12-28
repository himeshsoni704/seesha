'use strict';
const el = id => document.getElementById(id);
const online = ['/send', '/watch'].includes(location.pathname);
const receiver = !!window.Mira || location.pathname === '/watch';
let iceServers = [];
// Add #relay to the gateway address to test the TURN path on its own.
const relayOnly = location.hash === '#relay';
window.miraSamples = [];
const statusText = text => { el('status').textContent = text; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const bytes = text => new TextEncoder().encode(text);
let current;
const bridgeErrors = {
  'error:address': 'Enter the desktop\'s private Wi-Fi address, such as 192.168.1.20, without a port.',
  'error:unreachable': 'Cannot reach the desktop. Check the address, that both devices share one Wi-Fi network, and that the firewall allows TCP 8787.',
  'error:invitation': 'No open invitation. Choose the screen again on the desktop and use the new code within two minutes.'
};
const captureErrors = {
  NotAllowedError: 'Screen sharing was cancelled or blocked. Allow screen recording and try again.',
  NotFoundError: 'No screen or window is available to share.',
  NotReadableError: 'The system could not capture that surface. On Wayland, check the desktop portal and PipeWire.'
};

if (online) {
  el('start').disabled = true;
  el('help').textContent = 'Open ' + location.origin + '/watch on your receiver and enter the code privately within two minutes.';
  control('ice').then(data => {
    iceServers = JSON.parse(data);
    if (!Array.isArray(iceServers)) throw Error();
    el('start').disabled = false;
    if (!iceServers.length) statusText('No STUN or TURN configured. Internet connections may fail.');
  }).catch(() => statusText('Check gateway ICE configuration.'));
}
if (receiver) {
  el('options').hidden = true;
  el('host').parentElement.hidden = online;
  el('title').textContent = 'Connect to a screen';
  el('help').textContent = online ? 'Enter the private code from the sender.' : 'Start Mira on your desktop and join the same Wi-Fi network.';
  el('fields').hidden = false;
  el('start').textContent = 'Connect';
}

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

function endCast(message = 'Stopped') {
  const s = current;
  if (!s) return;
  current = null;
  s.previous = null;
  clearTimeout(s.timer);
  clearTimeout(s.lost);
  clearInterval(s.heartbeat);
  clearInterval(s.metrics);
  el('stats').textContent = '';
  el('sound').hidden = true;
  el('video').muted = true;
  el('options').hidden = receiver;
  s.stream?.getTracks().forEach(track => track.stop());
  s.pc.close();
  el('video').srcObject = null;
  el('video').hidden = true;
  document.body.classList.remove('live');
  el('secret').hidden = true;
  el('secret').textContent = '';
  el('code').value = '';
  el('start').disabled = false;
  el('stop').disabled = true;
  statusText(message);
  if (!receiver) control('stop', '').catch(() => statusText('Capture stopped. Service unreachable.'));
}
window.endCast = endCast;
window.addEventListener('pagehide', () => endCast());
el('stop').onclick = () => endCast();

async function description(s) {
  await s.pc.setLocalDescription();
  for (let i = 0; i < 100 && current === s; i++) {
    if (s.pc.iceGatheringState === 'complete') {
      const sdp = s.pc.localDescription.sdp;
      if (!sdp.includes('a=candidate:')) throw Error('No WebRTC network route. Check browser policy and Wi-Fi.');
      return sdp;
    }
    await delay(100);
  }
  throw Error('Network setup timed out. Check Wi-Fi and retry.');
}

el('sound').onclick = async () => {
  const video = el('video');
  video.muted = !video.muted;
  try { await video.play(); }
  catch { video.muted = true; }
  el('sound').textContent = video.muted ? 'Enable sound' : 'Mute';
};

async function measure(s) {
  const stats = await s.pc.getStats();
  if (current !== s) return;
  const next = MiraQuality.sample(stats, receiver, s.previous);
  if (!next) return;
  s.previous = next.raw;
  if (s.controller && next.values.mbps != null && s.controller.update(next.values)) await tune(s);
  if (current !== s) return;
  const level = s.controller ? s.controller.level : 0;
  if (window.miraSamples.length < 3600)
    window.miraSamples.push({seconds: window.miraSamples.length + 1, ...next.values, level});
  el('stats').textContent = MiraQuality.describe(next.values) + (level ? ' · Adapted, step ' + level : '');
  if (!window.Mira) el('report').hidden = false;
}

// Apply the bitrate, frame rate and scale limits for the current quality step.
async function tune(s) {
  const params = s.sender.getParameters();
  if (!params.encodings?.length) return;
  const step = s.controller ? s.controller.step : MiraQuality.ladder[0];
  Object.assign(params.encodings[0], {
    maxBitrate: Math.round(s.maxBitrate * step.bitrate),
    maxFramerate: Math.max(1, Math.round(s.fps * step.fps)),
    scaleResolutionDownBy: step.scale
  });
  params.degradationPreference = s.fps > 30 ? 'maintain-framerate' : 'maintain-resolution';
  try { await s.sender.setParameters(params); } catch { /* Keep browser defaults */ }
}

el('report').onclick = () => {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([MiraQuality.csv(window.miraSamples)], {type: 'text/csv'}));
  link.download = 'mira-report.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

async function send(s) {
  const [height, fps] = el('profile').value.split(':').map(Number);
  const audio = el('audio').checked;
  el('options').hidden = true;
  statusText('Choose what to share…');
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {width: {ideal: Math.round(height * 16 / 9)}, height: {ideal: height}, frameRate: {ideal: fps, max: fps}}, audio
  });
  if (current !== s) return stream.getTracks().forEach(t => t.stop());
  s.stream = stream;
  s.fps = fps;
  s.maxBitrate = MiraQuality.profiles[el('profile').value];
  if (el('adaptive').checked) s.controller = new MiraQuality.Controller(fps);
  const preferred = 'video/' + el('codec').value.toLowerCase();
  const [track] = stream.getVideoTracks();
  track.onended = () => { if (current === s) endCast(); };
  const transceiver = s.pc.addTransceiver(track, {direction: 'sendonly', streams: [stream]});
  track.contentHint = fps > 30 ? 'motion' : 'detail';
  for (const sound of stream.getAudioTracks()) {
    s.pc.addTransceiver(sound, {direction: 'sendonly', streams: [stream]});
  }
  s.sender = transceiver.sender;
  // Adapted from webrtc/samples change-codecs. See docs/WebRTC-Samples-LICENSE.txt.
  if (transceiver.setCodecPreferences) {
    const {codecs} = RTCRtpSender.getCapabilities('video');
    const rank = c => Number(c.mimeType.toLowerCase() !== preferred);
    transceiver.setCodecPreferences(codecs.sort((a, b) => rank(a) - rank(b)));
  }
  statusText('Preparing invitation…');
  const code = Array.from(crypto.getRandomValues(new Uint8Array(16)),
    b => b.toString(16).padStart(2, '0')).join('');
  const key = await importCode(code);
  const offer = await seal(key, 'offer', await description(s));
  if (current !== s) return;
  await control('offer', offer);
  if (current !== s) return;
  el('secret').textContent = code.match(/..../g).join(' ');
  el('secret').hidden = false;
  statusText('Waiting for Android…');
  clearTimeout(s.timer);
  s.timer = setTimeout(() => endCast('Invitation expired. Start again.'), 120000);
  while (current === s) {
    await delay(350);
    if (current !== s) return;
    const data = await control('answer');
    if (!data) continue;
    let answer;
    try { answer = await unseal(key, 'answer', data); } catch { continue; }
    if (current !== s) return;
    el('secret').hidden = true;
    el('secret').textContent = '';
    statusText('Connecting…');
    await s.pc.setRemoteDescription(answer);
    await tune(s);
    await control('stop', '');
    if (current !== s) return;
    s.heartbeat = setInterval(async () => {
      try { await control('health'); }
      catch { if (current === s) endCast('Desktop service stopped'); }
    }, 3000);
    return;
  }
}

async function receive(s) {
  const host = el('host').value.trim();
  const key = await importCode(el('code').value);
  const exchange = async answer => {
    if (online) return answer ? control('viewer/answer', answer) : control('viewer/offer');
    const result = window.Mira.exchange(host, answer);
    if (result.startsWith('error')) throw Error(bridgeErrors[result] || bridgeErrors['error:unreachable']);
    return result;
  };
  statusText('Checking invitation…');
  const offer = await unseal(key, 'offer', await exchange(''));
  const stream = new MediaStream();
  s.pc.ontrack = event => {
    if (current !== s) return;
    stream.addTrack(event.track);
    if (event.track.kind === 'audio') {
      el('sound').hidden = false;
      el('sound').textContent = 'Enable sound';
      return;
    }
    if ('jitterBufferTarget' in event.receiver) {
      try { event.receiver.jitterBufferTarget = 30; } catch { /* Browser default */ }
    }
    el('video').srcObject = stream;
    el('video').hidden = false;
    document.body.classList.add('live');
  };
  await s.pc.setRemoteDescription(offer);
  const answer = await seal(key, 'answer', await description(s));
  if (current !== s) return;
  await exchange(answer);
  el('code').value = '';
  statusText('Connecting…');
}

el('start').onclick = async () => {
  if (current) return;
  if (!window.RTCPeerConnection || !crypto.subtle || (!receiver && !navigator.mediaDevices?.getDisplayMedia)) {
    return statusText('Update Chrome or Android System WebView to use Mira.');
  }
  let pc;
  try { pc = new RTCPeerConnection({iceServers, iceTransportPolicy: relayOnly ? 'relay' : 'all'}); }
  catch { return statusText('Invalid ICE server configuration'); }
  const s = current = {pc};
  window.miraSamples = [];
  el('report').hidden = true;
  el('start').disabled = true;
  el('stop').disabled = false;
  s.timer = setTimeout(() => endCast('Connection timed out.'), receiver ? 30000 : 160000);
  s.pc.onconnectionstatechange = () => {
    if (current !== s) return;
    const state = s.pc.connectionState;
    if (state === 'connected') {
      clearTimeout(s.timer);
      clearTimeout(s.lost);
      clearInterval(s.metrics);
      s.metrics = setInterval(() => measure(s).catch(() => {}), 1000);
      statusText(receiver ? 'Connected' : 'Sharing screen');
    } else if (state === 'disconnected') {
      statusText('Connection interrupted…');
      s.lost = setTimeout(() => { if (current === s) endCast('Disconnected'); }, 5000);
    } else if (state === 'failed') {
      endCast('Connection failed. Check for guest or client isolation, a VPN or a firewall blocking UDP.');
    } else if (state === 'closed') endCast('Disconnected');
  };
  try { await (receiver ? receive(s) : send(s)); }
  catch (e) { if (current === s) endCast(captureErrors[e.name] || e.message || 'Connection failed'); }
};
