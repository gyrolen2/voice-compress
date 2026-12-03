import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodec } from './codec.js';
import createCodec2Module from './vendor/codec2.mjs';

const codec = await createCodec();
const reference = await createCodec2Module();
const signal = length => Int16Array.from({ length }, (_, i) =>
  Math.round(14000 * Math.sin(2 * Math.PI * 190 * i / 8000)));

function nativeFrames(pcm) {
  const state = reference._codec2_create(8);
  const pcmPtr = reference._malloc(640);
  const bitsPtr = reference._malloc(4);
  const frames = [];
  try {
    for (let offset = 0; offset < pcm.length; offset += 320) {
      const frame = new Int16Array(320);
      frame.set(pcm.subarray(offset, offset + 320));
      reference.HEAP16.set(frame, pcmPtr >> 1);
      reference._codec2_encode(state, bitsPtr, pcmPtr);
      frames.push(reference.HEAPU8.slice(bitsPtr, bitsPtr + 4));
    }
  } finally {
    reference._free(pcmPtr);
    reference._free(bitsPtr);
    reference._codec2_destroy(state);
  }
  return frames;
}

function referencePack(frames) {
  const bits = frames.flatMap(frame => Array.from({length: 28}, (_, bit) =>
    (frame[bit >> 3] >> (7 - (bit % 8))) & 1));
  const packed = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, i) => { packed[Math.floor(i / 8)] |= bit << (7 - (i % 8)); });
  return packed;
}

test('tight 28-bit packing matches native frame output, including partial frames', () => {
  for (const length of [1, 319, 320, 321, 640, 641, 960, 40000]) {
    const pcm = signal(length);
    const packed = codec.encode(pcm);
    assert.deepEqual(packed, referencePack(nativeFrames(pcm)));
    assert.equal(packed.length, Math.ceil(Math.ceil(length / 320) * 28 / 8));
    assert.equal(codec.decode(packed, length).length, length);
  }
});

test('packed data decodes like native byte-padded frames', () => {
  const pcm = signal(1280);
  const frames = nativeFrames(pcm);
  const actual = codec.decode(codec.encode(pcm), pcm.length);
  const state = reference._codec2_create(8);
  const pcmPtr = reference._malloc(640);
  const bitsPtr = reference._malloc(4);
  const expected = new Int16Array(pcm.length);
  try {
    frames.forEach((frame, i) => {
      reference.HEAPU8.set(frame, bitsPtr);
      reference._codec2_decode(state, pcmPtr, bitsPtr);
      expected.set(reference.HEAP16.subarray(pcmPtr >> 1, (pcmPtr >> 1) + 320), i * 320);
    });
  } finally {
    reference._free(pcmPtr);
    reference._free(bitsPtr);
    reference._codec2_destroy(state);
  }
  let squaredError = 0;
  let expectedPower = 0;
  for (let i = 0; i < actual.length; i++) {
    squaredError += (actual[i] - expected[i]) ** 2;
    expectedPower += expected[i] ** 2;
  }
  // Codec 2 can initialize phase fields differently between decoder instances.
  assert.ok(Math.sqrt(squaredError / expectedPower) < 0.03, 'decoded waveforms should match closely');
});

test('five seconds produce 438 bytes and decodable non-silent audio', () => {
  const packed = codec.encode(signal(40000));
  assert.equal(packed.length, 438);
  assert.equal(packed[437] & 15, 0);
  const decoded = codec.decode(packed, 40000);
  assert.equal(decoded.length, 40000);
  assert.ok(decoded.some(sample => sample !== 0));
});

test('empty messages, malformed lengths and padding are handled', () => {
  assert.deepEqual(codec.encode(new Int16Array()), new Uint8Array());
  assert.deepEqual(codec.decode(new Uint8Array(), 0), new Int16Array());
  assert.throws(() => codec.encode(new Int16Array(40001)), RangeError);
  assert.throws(() => codec.encode(new Uint8Array(4)), TypeError);
  assert.throws(() => codec.decode(new Uint8Array(3), 320), RangeError);
  assert.throws(() => codec.decode(new Uint8Array([0, 0, 0, 1]), 320), RangeError);
  assert.throws(() => codec.decode(new Uint8Array(), -1), RangeError);
  assert.throws(() => codec.decode(new Uint8Array(), 40001), RangeError);
  assert.throws(() => codec.decode(new Uint8Array(), 1.5), RangeError);
});

test('each message starts with fresh encoder state', () => {
  const pcm = signal(641);
  const first = codec.encode(pcm);
  codec.encode(signal(40000));
  assert.deepEqual(codec.encode(pcm), first);
});
