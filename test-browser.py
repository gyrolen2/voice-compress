"""Exercise the PWA on localhost with a fake microphone, not a speech-quality test.
Run a server first: python -m http.server 8765 --directory voice-test
Then: python voice-test/test-browser.py
"""
from pathlib import Path
import io
import math
import struct
import wave
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:8765/'
output = Path('voice-test/test-output')
output.mkdir(exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'])
    context = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=1, permissions=['microphone'])
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.goto(URL)
    page.wait_for_function("document.querySelector('#notice').textContent.startsWith('Ready')", timeout=30000)
    page.screenshot(path=str(output / 'mobile-ready.png'), full_page=True)
    assert page.locator('#record').is_enabled()
    page.click('#record')
    page.wait_for_function("document.querySelector('#notice').textContent.startsWith('Ready to listen')", timeout=25000)
    assert page.locator('#size').inner_text() == '444', page.locator('#size-detail').inner_text()
    assert page.locator('#verdict').inner_text() == '✓ Under 500 bytes'
    assert page.locator('#original').is_visible() and page.locator('#decoded').is_visible()
    assert page.locator('#enhance-playback').is_checked()
    playback = page.evaluate('''async () => {
      const read = async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer()));
      return { enhanced: await read(document.querySelector('#decoded').src),
               raw: await read(document.querySelector('#download-decoded').href) };
    }''')
    assert playback['enhanced'] != playback['raw'], 'enhancement did not change playback'
    assert len(playback['enhanced']) == len(playback['raw'])
    page.locator('#enhance-playback').uncheck()
    assert page.evaluate("document.querySelector('#decoded').src === document.querySelector('#download-decoded').href")
    page.locator('#enhance-playback').check()
    rms = page.evaluate('''async () => {
      const context = new AudioContext();
      const bytes = await (await fetch(document.querySelector('#decoded').src)).arrayBuffer();
      const signal = (await context.decodeAudioData(bytes)).getChannelData(0);
      const value = Math.sqrt(signal.reduce((sum, sample) => sum + sample * sample, 0) / signal.length);
      await context.close(); return value;
    }''')
    assert rms > 0.0001, f'decoded fake-mic signal is silent: {rms}'
    page.screenshot(path=str(output / 'mobile-result.png'), full_page=True)
    with page.expect_download() as download_info:
        page.locator('#download-compressed').click()
    download = download_info.value
    download_path = output / 'roundtrip.c2p'
    download.save_as(str(download_path))
    assert download_path.stat().st_size == 444
    page.locator('#packed-file').set_input_files(str(download_path))
    page.wait_for_function("document.querySelector('#notice').textContent.startsWith('Saved test opened')")
    assert not page.locator('#original').is_visible()
    reopened = page.evaluate('''async () => ({
      enhanced: Array.from(new Uint8Array(await (await fetch(document.querySelector('#decoded').src)).arrayBuffer())),
      raw: Array.from(new Uint8Array(await (await fetch(document.querySelector('#download-decoded').href)).arrayBuffer()))
    })''')
    # Codec 2 decoder phase initialization can vary between decode calls.
    assert len(reopened['raw']) == len(playback['raw'])
    assert len(reopened['enhanced']) == len(playback['enhanced'])
    assert reopened['enhanced'] != reopened['raw']
    page.locator('#enhance-playback').uncheck()
    assert page.evaluate("document.querySelector('#decoded').src === document.querySelector('#download-decoded').href")
    page.locator('#enhance-playback').check()
    page.locator('#packed-file').set_input_files({'name': 'bad.c2p', 'mimeType': 'application/octet-stream', 'buffer': b'not a valid packet'})
    page.wait_for_function("document.querySelector('#notice').textContent.includes('not a supported compressed file')")
    audio = io.BytesIO()
    with wave.open(audio, 'wb') as wav:
        wav.setnchannels(1); wav.setsampwidth(2); wav.setframerate(16000)
        wav.writeframes(b''.join(struct.pack('<h', int(10000 * math.sin(2 * math.pi * 440 * i / 16000))) for i in range(16000)))
    page.locator('#audio-file').set_input_files({'name': 'test.wav', 'mimeType': 'audio/wav', 'buffer': audio.getvalue()})
    page.wait_for_function("document.querySelector('#notice').textContent.startsWith('Ready to listen')")
    assert page.locator('#size').inner_text() == '94'
    peaks = page.evaluate('''async () => {
      const ctx = new AudioContext();
      const peak = async url => {
        const pcm = (await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())).getChannelData(0);
        return Math.max(...pcm.map(Math.abs));
      };
      const result = [await peak(document.querySelector('#decoded').src), await peak(document.querySelector('#download-decoded').href)];
      await ctx.close(); return result;
    }''')
    assert peaks[0] <= 0.901, f'enhanced audio clipped: {peaks}'
    assert peaks[0] > peaks[1], f'quiet test signal was not boosted: {peaks}'
    page.evaluate('navigator.serviceWorker.ready')
    page.reload()
    page.wait_for_function('navigator.serviceWorker.controller !== null', timeout=10000)
    context.set_offline(True)
    page.reload()
    page.wait_for_function("document.querySelector('#notice').textContent.startsWith('Ready')", timeout=30000)
    assert not errors, errors
    print('PASS: fake microphone, 5-second 444-byte packet, download, reopen, malformed input and offline reload')
    context.close()
    browser.close()
