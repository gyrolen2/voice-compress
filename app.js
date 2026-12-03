const byId = id => document.getElementById(id);
const ui = Object.fromEntries(['notice','record','timer','audio-file','packed-file','results','size','verdict','size-detail','original','decoded','enhance-playback','download-compressed','download-decoded','install'].map(id => [id, byId(id)]));
const TARGET_RATE = 8000, MAX_SECONDS = 5, SAMPLES_PER_FRAME = 320, BITS_PER_FRAME = 28, HEADER_BYTES = 6;
let codec, recording, captureStarting = false, busy = false, urls = [], installPrompt, decodedUrls;

// A gentle high-pass removes low-frequency rumble; capped peak gain helps quiet
// speech without clipping. This changes playback only, never the packet or WAV download.
function enhancePlayback(pcm) {
  const filtered = new Float32Array(pcm.length);
  const rc = 1 / (2 * Math.PI * 100), dt = 1 / TARGET_RATE, alpha = rc / (rc + dt);
  let previousInput = 0, previousOutput = 0, peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const input = pcm[i] / 32768;
    const output = alpha * (previousOutput + input - previousInput);
    filtered[i] = output; previousInput = input; previousOutput = output;
    peak = Math.max(peak, Math.abs(output));
  }
  const gain = peak > 0.005 ? Math.min(3, 0.9 / peak) : 1;
  for (let i = 0; i < filtered.length; i++) filtered[i] *= gain;
  return floatToPcm(filtered);
}
function updateDecodedPlayback() {
  if (!decodedUrls) return;
  ui.decoded.pause();
  ui.decoded.src = ui['enhance-playback'].checked ? decodedUrls.enhanced : decodedUrls.raw;
  ui.decoded.load();
}

function notice(text, error = false) { ui.notice.textContent = text; ui.notice.classList.toggle('error', error); }
function setBusy(value) { busy = value; ui.record.disabled = value || !codec; ui['audio-file'].disabled = value || !codec; ui['packed-file'].disabled = value || !codec; }
function releaseUrls() { for (const url of urls) URL.revokeObjectURL(url); urls = []; }
function objectUrl(blob) { const url = URL.createObjectURL(blob); urls.push(url); return url; }
function showError(error) { console.error(error); notice(error.message || 'Something went wrong. Please try again.', true); }
function floatToPcm(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) { const x = Math.max(-1, Math.min(1, samples[i])); pcm[i] = x < 0 ? Math.round(x * 32768) : Math.round(x * 32767); }
  return pcm;
}
function wavBlob(pcm, rate) {
  const bytes = new ArrayBuffer(44 + pcm.length * 2), view = new DataView(bytes);
  const str = (offset, s) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) view.setInt16(44 + i * 2, pcm[i], true);
  return new Blob([bytes], { type: 'audio/wav' });
}
function makePacket(payload, sampleCount) {
  const packet = new Uint8Array(HEADER_BYTES + payload.length);
  packet.set([0x43, 0x32, 0x50, 1]);
  new DataView(packet.buffer).setUint16(4, sampleCount, true);
  packet.set(payload, HEADER_BYTES); return packet;
}
function parsePacket(packet) {
  if (packet.length < HEADER_BYTES || packet[0] !== 0x43 || packet[1] !== 0x32 || packet[2] !== 0x50 || packet[3] !== 1) throw new Error('This is not a supported compressed file from this app.');
  const count = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint16(4, true);
  const expected = Math.ceil(Math.ceil(count / SAMPLES_PER_FRAME) * BITS_PER_FRAME / 8);
  if (count < 1 || count > MAX_SECONDS * TARGET_RATE || packet.length !== HEADER_BYTES + expected) throw new Error('This compressed file has an invalid length.');
  return { count, payload: packet.slice(HEADER_BYTES) };
}
async function resample(samples, inputRate) {
  const resultLength = Math.min(TARGET_RATE * MAX_SECONDS, Math.round(samples.length * TARGET_RATE / inputRate));
  if (!resultLength) throw new Error('The recording is too short to process.');
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline) throw new Error('Your browser cannot resample audio. Try a current version of Safari or Chrome.');
  const context = new Offline(1, resultLength, TARGET_RATE);
  const buffer = context.createBuffer(1, samples.length, inputRate);
  buffer.copyToChannel(samples, 0);
  const source = context.createBufferSource(); source.buffer = buffer; source.connect(context.destination); source.start();
  const rendered = await context.startRendering();
  return floatToPcm(rendered.getChannelData(0));
}
function present(packet, decoded, original, description) {
  releaseUrls();
  ui.results.hidden = false;
  ui.size.textContent = packet.byteLength.toString();
  const fits = packet.byteLength < 500;
  ui.verdict.textContent = fits ? '✓ Under 500 bytes' : 'Over the limit';
  ui.verdict.classList.toggle('fail', !fits);
  ui['size-detail'].textContent = `${packet.byteLength - HEADER_BYTES} bytes of audio + ${HEADER_BYTES} bytes of header · ${description}`;
  ui.original.closest('.playback').hidden = !original;
  if (original) ui.original.src = objectUrl(original); else ui.original.removeAttribute('src');
  decodedUrls = { raw: objectUrl(wavBlob(decoded, TARGET_RATE)), enhanced: objectUrl(wavBlob(enhancePlayback(decoded), TARGET_RATE)) };
  updateDecodedPlayback();
  ui['download-decoded'].href = decodedUrls.raw;
  ui['download-compressed'].href = objectUrl(new Blob([packet], { type: 'application/octet-stream' }));
}
async function processAudio(samples, rate) {
  setBusy(true); notice('Compressing on your device…');
  try {
    const original = wavBlob(floatToPcm(samples), rate);
    const pcm = await resample(samples, rate);
    const payload = codec.encode(pcm), packet = makePacket(payload, pcm.length);
    const decoded = codec.decode(payload, pcm.length);
    if (decoded.length !== pcm.length) throw new Error('The codec returned an unexpected audio length.');
    present(packet, decoded, original, `${(pcm.length / TARGET_RATE).toFixed(2)} sec`);
    notice('Ready to listen. Play both versions and compare the words.');
  } catch (error) { showError(error); } finally { setBusy(false); }
}
async function finishRecording() {
  if (!recording || recording.finished) return;
  const rec = recording; rec.finished = true; recording = null; setBusy(true);
  rec.processor.onaudioprocess = null; rec.source.disconnect(); rec.processor.disconnect();
  rec.stream.getTracks().forEach(track => track.stop());
  await rec.context.close();
  ui.record.textContent = 'Record again'; ui.record.classList.remove('recording');
  const samples = new Float32Array(rec.length); let pos = 0;
  for (const chunk of rec.chunks) { samples.set(chunk, pos); pos += chunk.length; }
  await processAudio(samples, rec.rate);
}
async function startRecording() {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error('Microphone access needs HTTPS and a compatible browser. Open the app directly in Safari or Chrome.');
  if (captureStarting) return;
  captureStarting = true; ui.record.disabled = true; notice('Waiting for microphone permission…');
  let context, stream;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('This browser does not support audio recording.');
    context = new AudioContextClass();
    await context.resume();
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false });
    const source = context.createMediaStreamSource(stream), processor = context.createScriptProcessor(4096, 1, 1);
    const rec = { context, stream, source, processor, rate: context.sampleRate, chunks: [], length: 0, finished: false };
    recording = rec;
    processor.onaudioprocess = event => {
      if (rec.finished) return;
      const incoming = event.inputBuffer.getChannelData(0), left = MAX_SECONDS * rec.rate - rec.length;
      const copy = new Float32Array(incoming.subarray(0, Math.min(left, incoming.length)));
      rec.chunks.push(copy); rec.length += copy.length;
      ui.timer.textContent = `${(rec.length / rec.rate).toFixed(1)} / 5.0 sec`;
      if (rec.length >= MAX_SECONDS * rec.rate) finishRecording().catch(showError);
    };
    source.connect(processor); processor.connect(context.destination);
    ui.record.disabled = false; ui['audio-file'].disabled = true; ui['packed-file'].disabled = true;
    ui.record.textContent = 'Stop recording'; ui.record.classList.add('recording');
    notice('Recording. Speak now, then tap Stop or wait five seconds.');
  } catch (error) {
    stream?.getTracks().forEach(track => track.stop()); if (context && context.state !== 'closed') await context.close();
    throw error;
  } finally { captureStarting = false; if (!recording) ui.record.disabled = !codec; }
}
ui.record.addEventListener('click', async () => { try { if (recording) await finishRecording(); else await startRecording(); } catch (error) { showError(error); } });
ui['audio-file'].addEventListener('change', async event => {
  const file = event.target.files[0]; event.target.value = ''; if (!file) return;
  setBusy(true); notice('Reading audio on your device…'); let context;
  try {
    if (file.size > 25 * 1024 * 1024) throw new Error('Choose an audio file smaller than 25 MB.');
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    context = new AudioContextClass();
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const length = Math.min(buffer.length, Math.floor(buffer.sampleRate * MAX_SECONDS));
    const samples = new Float32Array(length);
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < length; i++) samples[i] += data[i] / buffer.numberOfChannels;
    }
    await context.close(); context = null;
    await processAudio(samples, buffer.sampleRate);
  } catch (error) { if (context && context.state !== 'closed') await context.close(); showError(error); setBusy(false); }
});
ui['packed-file'].addEventListener('change', async event => {
  const file = event.target.files[0]; event.target.value = ''; if (!file) return;
  setBusy(true);
  try {
    if (file.size > 500) throw new Error('This file is too large to be a saved test from this app.');
    const packet = new Uint8Array(await file.arrayBuffer()), { count, payload } = parsePacket(packet);
    const decoded = codec.decode(payload, count); present(packet, decoded, null, `${(count / TARGET_RATE).toFixed(2)} sec`);
    notice('Saved test opened. The original recording is not stored in this file.');
  } catch (error) { showError(error); } finally { setBusy(false); }
});
ui['enhance-playback'].addEventListener('change', updateDecodedPlayback);
window.addEventListener('beforeinstallprompt', event => { event.preventDefault(); installPrompt = event; ui.install.hidden = false; });
ui.install.addEventListener('click', async () => { if (!installPrompt) return; await installPrompt.prompt(); installPrompt = null; ui.install.hidden = true; });
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('./service-worker.js').catch(error => console.warn('Offline support unavailable:', error));
setBusy(true);
try {
  const module = await import('./codec/codec.js');
  codec = await module.createCodec();
  notice(window.isSecureContext ? 'Ready. Allow microphone access when prompted.' : 'Open this app over HTTPS to use the microphone.');
} catch (error) { showError(new Error(`The speech codec could not start: ${error.message}`)); }
finally { setBusy(false); }
