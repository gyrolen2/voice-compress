# Voice Size Test

A local-first progressive web app for comparing a short original recording with Codec 2 700C speech. It captures at most five seconds, converts to mono 8 kHz, and saves packed 700C frames and a small header. Processing runs in the browser; the app does not send audio to a server. It uses the microphone only while recording. Files you deliberately download or share are governed by your device and hosting provider, not by the app.

## Phone setup

This is a static site. Publish the *contents* of this directory to an HTTPS host, keeping the `codec` directory and all files together. Open the resulting HTTPS address in Safari on iPhone or Chrome on Android. Allow microphone access when asked. On iPhone, use Share → Add to Home Screen. On Android, use the Install app button when offered or the browser's menu. The first load requires a connection; the service worker caches the application and codec for later offline use. The host must serve `.wasm` as `application/wasm`.

A workspace file preview, an HTML file opened as `file://`, or a page in a sandboxed iframe may not permit microphone access, service workers or installation. A non-HTTPS network address generally cannot use the microphone. The app has not been verified on every phone or operating system. Hosting the app does not publish your recordings: it publishes the program files. Obtain the relevant speaker and community permissions before making or sharing recordings.

For local development, run `python -m http.server 8765 --directory voice-test` from the workspace root and open `http://localhost:8765/` on that same machine. Browsers treat localhost as a secure context. To use another device, host on HTTPS; localhost on one machine is not the phone's localhost.

## File format and size

The `.c2p` file is application-specific, not standard Codec 2 or WAV. Bytes 0–2 are ASCII `C2P`, byte 3 is version `1`, and bytes 4–5 are the little-endian number of 8 kHz samples (1–40,000). The remainder is 28-bit Codec 2 700C frames packed contiguously, with zero padding to complete the last byte; the codec pads the last frame to 320 input samples. The decoder uses the sample count to trim it. For exactly five seconds there are 125 frames, 438 packed payload bytes and a six-byte header, for 444 bytes total. The app reports the actual downloaded compressed file size, not the size of the decoder, original audio, WAV, or transport overhead. `c2enc` and other standard tools cannot directly read this custom wrapper or its packed frames.

The original and decoded audio players are WAV files held in browser memory, so their file sizes are not the compression measurement. The decoded player defaults to clearer playback, which applies a 100 Hz high-pass filter and up to 3× peak-based gain in memory. It can also amplify noise and cannot recover information lost to compression. Turn the option off to hear the unaltered decoder output; toggling it stops and resets the decoded player. The saved decoded WAV always contains the unaltered decoder output, and the `.c2p` file is unchanged. Uploading an existing audio file uses only its first five seconds. No silence is removed automatically. Reopening a `.c2p` file decodes the same compressed frames, though decoder phase initialization can produce small waveform differences between decode calls. It cannot reproduce the original recording.

## Listening test

Use recordings made with permission and have speakers of the relevant language listen without first seeing the answer. Include different speakers, words likely to be confused, and relevant sound contrasts. Compare them with their originals and record any errors. This is a feasibility test, not a substitute for the original recording or a validated measure of intelligibility. Keep original recordings securely and preserve community control over use and sharing.

## Development checks

`python voice-test/test-browser.py` runs a mobile-viewport Chromium test against the local server above. It uses a fake microphone signal to check the software path, not pronunciation or intelligibility. It requires Python Playwright and its Chromium browser. The codec component includes its own tests and attribution in `codec/`.
