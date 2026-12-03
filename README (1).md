# Codec 2 700C module

`codec.js` exports `async createCodec()`. The returned object has synchronous
`encode(pcm: Int16Array): Uint8Array` and
`decode(packed: Uint8Array, sampleCount: number): Int16Array` methods. Input and
output are mono 8 kHz, signed 16-bit PCM. Each call uses independent codec state,
so each encoded message can be decoded independently. Messages are limited to
40,000 samples. The final PCM frame is zero-padded; decoded PCM is trimmed to
`sampleCount`. An empty message produces empty arrays.

Codec 2 700C frames contain 320 samples and 28 bits. Frames are concatenated
MSB-first without frame-level padding. The low unused bits of the final byte
are zero. Decoding rejects a payload whose length or padding is inconsistent
with `sampleCount`. The payload does not include a header or sample count.

Serve and precache all of these relative paths to make the codec available offline:

- `codec/codec.js`
- `codec/vendor/codec2.mjs`
- `codec/vendor/codec2.wasm`

The WebAssembly module is loaded relative to its JavaScript glue. Serve over
HTTPS or localhost; this is not intended for a `file://` URL.

Run the integration tests using `node --test codec.test.js` from this directory.
Tests cover independent native-frame packing and decoding, final frame and byte
padding, repeated messages, input validation, and the 40,000-sample payload.
The tests run in Node; browser service-worker installation and offline behavior
need separate end-to-end testing by the host application.

## Attribution and rebuilding

The separately replaceable JavaScript glue and WebAssembly binary in `vendor/`
were built from the included `codec2-source.tar.gz` using
[belteshazzar/codec2-web](https://github.com/belteshazzar/codec2-web)'s build
script, included as `build-upstream.sh` with its MIT license in
`LICENSE.codec2-web`. The source archive is Codec 2 commit
`310777b1c6f1af0bc7c72f5b32f80f6fd9136962`; the build script is from
codec2-web commit `df031d202cb2ff2d3e78dda6572ea1b15c5f34b3`. The build used
Emscripten 5.0.7 and CMake 4.5.1, then renamed the generated `codec2.js` to
`codec2.mjs`. Codec 2 is copyright David Rowe and contributors, under the GNU
LGPL 2.1; the license is included as `LICENSE.codec2`.

SHA-256 checksums of the built assets and their source archive:

```text
09cd6d03f26790f121fce75fa3e6d39f465fe2521d34fb0d0a2bb0e06a243d12  codec2-source.tar.gz
65b6317d3996652e75a7b5a791ca08f141759b64fd2988f1905b652aa5c041e0  codec2.mjs
e1e5cd67e2a35b3a75a7688e7251b94cd96290a81581d93a0877616944d75d20  codec2.wasm
```

To build a replacement, extract the source archive, install Emscripten 5.0.7,
CMake, make, and a native C compiler, and run `build-upstream.sh` with
`CODEC2_SRC` set to the extracted source directory. The script writes
`web/vendor/codec2.js` and `web/vendor/codec2.wasm` under its own directory.
Replace `codec2.mjs` with that generated JavaScript and `codec2.wasm` with the
generated binary; keep the two files together and run the tests. When distributing
the application, preserve the library license and provide its corresponding
source and replacement capability as required by the LGPL.
