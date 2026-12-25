/**
 * Minimal glTF 2.0 binary with one triangle mesh and two animation clips:
 * "Move" translates the node 0 → 5 over 1 s, "Grow" scales it 1 → 2 over 1 s.
 * Used by the browser animation and MCP reference-model smoke tests.
 */
export function makeAnimatedGlb({ clipNames = ['Move', 'Grow'] } = {}) {
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const time = new Float32Array([0, 1]);
  const translation = new Float32Array([0, 0, 0, 5, 0, 0]);
  const time2 = new Float32Array([0, 1]);
  const scale = new Float32Array([1, 1, 1, 2, 2, 2]);
  const pad = (n) => (4 - (n % 4)) % 4;
  const chunks = [];
  let offset = 0;
  const add = (typed) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const start = offset;
    chunks.push(bytes);
    offset += bytes.length;
    const p = pad(offset);
    if (p) {
      chunks.push(Buffer.alloc(p));
      offset += p;
    }
    return { start, length: bytes.length, byteLength: typed.byteLength };
  };
  const p = add(positions);
  const i = add(indices);
  const t1 = add(time);
  const tr = add(translation);
  const t2 = add(time2);
  const sc = add(scale);
  const bin = Buffer.concat(chunks);
  const moveName = clipNames[0] ?? 'Move';
  const growName = clipNames[1] ?? 'Grow';
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Mover', mesh: 0 }],
    meshes: [
      {
        name: 'Tri',
        primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }],
      },
    ],
    materials: [
      {
        name: 'Mat',
        pbrMetallicRoughness: { baseColorFactor: [0.8, 0.4, 0.2, 1] },
      },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: p.start, byteLength: p.byteLength, target: 34962 },
      { buffer: 0, byteOffset: i.start, byteLength: i.byteLength, target: 34963 },
      { buffer: 0, byteOffset: t1.start, byteLength: t1.byteLength },
      { buffer: 0, byteOffset: tr.start, byteLength: tr.byteLength },
      { buffer: 0, byteOffset: t2.start, byteLength: t2.byteLength },
      { buffer: 0, byteOffset: sc.start, byteLength: sc.byteLength },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [10, 10, 0],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 2, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 3, componentType: 5126, count: 2, type: 'VEC3' },
      { bufferView: 4, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 5, componentType: 5126, count: 2, type: 'VEC3' },
    ],
    animations: [
      {
        ...(moveName ? { name: moveName } : {}),
        channels: [{ sampler: 0, target: { node: 0, path: 'translation' } }],
        samplers: [{ input: 2, output: 3, interpolation: 'LINEAR' }],
      },
      {
        ...(growName ? { name: growName } : {}),
        channels: [{ sampler: 0, target: { node: 0, path: 'scale' } }],
        samplers: [{ input: 4, output: 5, interpolation: 'LINEAR' }],
      },
    ],
  };
  const json = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = pad(json.length);
  const jsonChunk = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc(pad(bin.length))]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
}
/**
 * Minimal glTF 2.0 binary with one triangle mesh and a single morph-target
 * ("Morph") animation that blends a corner vertex 20 units along +X over 1 s.
 * Used to verify morph-target bounds, picking volumes and dynamic triangle
 * overlays in the browser animation smoke test.
 */
export function makeMorphGlb() {
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const morphPositions = new Float32Array([0, 0, 0, 0, 0, 0, 20, 0, 0]);
  const time = new Float32Array([0, 1]);
  const weights = new Float32Array([0, 1]);
  const pad = (n) => (4 - (n % 4)) % 4;
  const chunks = [];
  let offset = 0;
  const add = (typed) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const start = offset;
    chunks.push(bytes);
    offset += bytes.length;
    const p = pad(offset);
    if (p) {
      chunks.push(Buffer.alloc(p));
      offset += p;
    }
    return { start, length: bytes.length, byteLength: typed.byteLength };
  };
  const p = add(positions);
  const i = add(indices);
  const mp = add(morphPositions);
  const t = add(time);
  const w = add(weights);
  const bin = Buffer.concat(chunks);
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'MorphMesh', mesh: 0 }],
    meshes: [
      {
        name: 'MorphTri',
        weights: [0],
        primitives: [
          {
            attributes: { POSITION: 0 },
            indices: 1,
            material: 0,
            targets: [{ POSITION: 2 }],
          },
        ],
      },
    ],
    materials: [
      {
        name: 'Mat',
        pbrMetallicRoughness: { baseColorFactor: [0.3, 0.7, 0.5, 1] },
      },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: p.start, byteLength: p.byteLength, target: 34962 },
      { buffer: 0, byteOffset: i.start, byteLength: i.byteLength, target: 34963 },
      { buffer: 0, byteOffset: mp.start, byteLength: mp.byteLength, target: 34962 },
      { buffer: 0, byteOffset: t.start, byteLength: t.byteLength },
      { buffer: 0, byteOffset: w.start, byteLength: w.byteLength },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [10, 10, 0],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      {
        bufferView: 2,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [20, 0, 0],
      },
      { bufferView: 3, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 4, componentType: 5126, count: 2, type: 'SCALAR' },
    ],
    animations: [
      {
        name: 'Morph',
        channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }],
        samplers: [{ input: 3, output: 4, interpolation: 'LINEAR' }],
      },
    ],
  };
  const json = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = pad(json.length);
  const jsonChunk = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc(pad(bin.length))]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
}

/**
 * Minimal glTF 2.0 binary with one rigidly skinned triangle (one joint at the
 * origin) and a single "Spin" animation rotating the joint 0 → 45° about Z over
 * 1 s. Used to verify skinned-mesh bounds, picking volumes and dynamic triangle
 * overlays in the browser animation smoke test.
 */
export function makeSkinnedGlb() {
  const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const joints = new Uint16Array([
    0, 0, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 0,
  ]);
  const weights = new Float32Array([
    1, 0, 0, 0,
    1, 0, 0, 0,
    1, 0, 0, 0,
  ]);
  const inverseBind = new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
  const time = new Float32Array([0, 1]);
  const half = Math.SQRT1_2;
  const rotation = new Float32Array([0, 0, 0, 1, 0, 0, half, half]);
  const pad = (n) => (4 - (n % 4)) % 4;
  const chunks = [];
  let offset = 0;
  const add = (typed) => {
    const bytes = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
    const start = offset;
    chunks.push(bytes);
    offset += bytes.length;
    const p = pad(offset);
    if (p) {
      chunks.push(Buffer.alloc(p));
      offset += p;
    }
    return { start, length: bytes.length, byteLength: typed.byteLength };
  };
  const p = add(positions);
  const i = add(indices);
  const j = add(joints);
  const w = add(weights);
  const ib = add(inverseBind);
  const t = add(time);
  const r = add(rotation);
  const bin = Buffer.concat(chunks);
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'SkinnedMesh', mesh: 0, skin: 0, children: [1] },
      { name: 'Bone' },
    ],
    skins: [{ inverseBindMatrices: 4, joints: [1], skeleton: 1 }],
    meshes: [
      {
        name: 'SkinTri',
        primitives: [
          {
            attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 },
            indices: 1,
            material: 0,
          },
        ],
      },
    ],
    materials: [
      {
        name: 'Mat',
        pbrMetallicRoughness: { baseColorFactor: [0.5, 0.4, 0.8, 1] },
      },
    ],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: p.start, byteLength: p.byteLength, target: 34962 },
      { buffer: 0, byteOffset: i.start, byteLength: i.byteLength, target: 34963 },
      { buffer: 0, byteOffset: j.start, byteLength: j.byteLength, target: 34962 },
      { buffer: 0, byteOffset: w.start, byteLength: w.byteLength, target: 34962 },
      { buffer: 0, byteOffset: ib.start, byteLength: ib.byteLength },
      { buffer: 0, byteOffset: t.start, byteLength: t.byteLength },
      { buffer: 0, byteOffset: r.start, byteLength: r.byteLength },
    ],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: 'VEC3',
        min: [0, 0, 0],
        max: [10, 10, 0],
      },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
      { bufferView: 2, componentType: 5123, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 4, componentType: 5126, count: 1, type: 'MAT4' },
      { bufferView: 5, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1] },
      { bufferView: 6, componentType: 5126, count: 2, type: 'VEC4' },
    ],
    animations: [
      {
        name: 'Spin',
        channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }],
        samplers: [{ input: 5, output: 6, interpolation: 'LINEAR' }],
      },
    ],
  };
  const json = Buffer.from(JSON.stringify(gltf), 'utf8');
  const jsonPad = pad(json.length);
  const jsonChunk = Buffer.concat([json, Buffer.alloc(jsonPad, 0x20)]);
  const binChunk = Buffer.concat([bin, Buffer.alloc(pad(bin.length))]);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonChunk.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binChunk.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonChunk, binHeader, binChunk]);
}
