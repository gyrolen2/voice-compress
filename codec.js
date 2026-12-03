import createCodec2Module from './vendor/codec2.mjs';

const MODE_700C = 8;
const SAMPLES_PER_FRAME = 320;
const BITS_PER_FRAME = 28;
const BYTES_PER_FRAME = 4;
const MAX_SAMPLES = 40000;
let modulePromise;

function loadModule() {
  if (!modulePromise) {
    modulePromise = createCodec2Module().catch(error => {
      modulePromise = undefined;
      throw error;
    });
  }
  return modulePromise;
}

function withCodec(module, action) {
  const state = module._codec2_create(MODE_700C);
  if (!state) throw new Error('Failed to create Codec 2 700C state');
  let pcmPtr = 0;
  let bitsPtr = 0;
  try {
    if (module._codec2_samples_per_frame(state) !== SAMPLES_PER_FRAME ||
        module._codec2_bits_per_frame(state) !== BITS_PER_FRAME) {
      throw new Error('Unexpected Codec 2 700C frame format');
    }
    pcmPtr = module._malloc(SAMPLES_PER_FRAME * 2);
    bitsPtr = module._malloc(BYTES_PER_FRAME);
    if (!pcmPtr || !bitsPtr) throw new Error('Failed to allocate Codec 2 buffers');
    return action(state, pcmPtr, bitsPtr);
  } finally {
    if (pcmPtr) module._free(pcmPtr);
    if (bitsPtr) module._free(bitsPtr);
    module._codec2_destroy(state);
  }
}

/** Create an 8 kHz mono Codec 2 700C encoder and decoder.
 * Each call is an independent message, with fresh codec state. Final partial
 * frames are zero-padded and 28-bit frames are concatenated MSB-first.
 */
export async function createCodec() {
  const module = await loadModule();
  return {
    encode(pcm) {
      if (!(pcm instanceof Int16Array)) throw new TypeError('pcm must be an Int16Array');
      if (pcm.length > MAX_SAMPLES) throw new RangeError('pcm exceeds 40000 samples');
      const frames = Math.ceil(pcm.length / SAMPLES_PER_FRAME);
      const packed = new Uint8Array(Math.ceil(frames * BITS_PER_FRAME / 8));
      if (!frames) return packed;
      return withCodec(module, (state, pcmPtr, bitsPtr) => {
        const frame = new Int16Array(SAMPLES_PER_FRAME);
        let bitPosition = 0;
        for (let index = 0; index < frames; index++) {
          frame.fill(0);
          frame.set(pcm.subarray(index * SAMPLES_PER_FRAME, (index + 1) * SAMPLES_PER_FRAME));
          module.HEAP16.set(frame, pcmPtr >> 1);
          module._codec2_encode(state, bitsPtr, pcmPtr);
          for (let bit = 0; bit < BITS_PER_FRAME; bit++, bitPosition++) {
            if (module.HEAPU8[bitsPtr + (bit >> 3)] & (0x80 >> (bit & 7))) {
              packed[bitPosition >> 3] |= 0x80 >> (bitPosition & 7);
            }
          }
        }
        return packed;
      });
    },
    decode(packed, sampleCount) {
      if (!(packed instanceof Uint8Array)) throw new TypeError('packed must be a Uint8Array');
      if (!Number.isInteger(sampleCount) || sampleCount < 0 || sampleCount > MAX_SAMPLES) {
        throw new RangeError('sampleCount must be an integer from 0 to 40000');
      }
      const frames = Math.ceil(sampleCount / SAMPLES_PER_FRAME);
      const bits = frames * BITS_PER_FRAME;
      if (packed.length !== Math.ceil(bits / 8)) throw new RangeError('packed length does not match sampleCount');
      if (bits % 8 && (packed[packed.length - 1] & ((1 << (8 - bits % 8)) - 1))) {
        throw new RangeError('nonzero padding bits');
      }
      const out = new Int16Array(sampleCount);
      if (!frames) return out;
      return withCodec(module, (state, pcmPtr, bitsPtr) => {
        let bitPosition = 0;
        for (let index = 0; index < frames; index++) {
          module.HEAPU8.fill(0, bitsPtr, bitsPtr + BYTES_PER_FRAME);
          for (let bit = 0; bit < BITS_PER_FRAME; bit++, bitPosition++) {
            if (packed[bitPosition >> 3] & (0x80 >> (bitPosition & 7))) {
              module.HEAPU8[bitsPtr + (bit >> 3)] |= 0x80 >> (bit & 7);
            }
          }
          module._codec2_decode(state, pcmPtr, bitsPtr);
          const size = Math.min(SAMPLES_PER_FRAME, sampleCount - index * SAMPLES_PER_FRAME);
          out.set(module.HEAP16.subarray(pcmPtr >> 1, (pcmPtr >> 1) + size), index * SAMPLES_PER_FRAME);
        }
        return out;
      });
    },
  };
}
