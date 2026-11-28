import assert from 'node:assert/strict';
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes,
} from 'node:crypto';
import { MAX_BYTES } from './ui-candidate.mjs';

function rsaKey(pem, privatePart) {
  assert.ok(
    typeof pem === 'string' && pem.includes(privatePart ? 'BEGIN PRIVATE KEY' : 'BEGIN PUBLIC KEY'),
    'missing build transport key',
  );
  const key = privatePart ? createPrivateKey(pem) : createPublicKey(pem);
  assert.equal(key.asymmetricKeyType, 'rsa');
  assert.ok(key.asymmetricKeyDetails.modulusLength >= 3072 && key.asymmetricKeyDetails.modulusLength <= 4096);
  return key;
}
function candidateKey(hex) {
  assert.ok(
    typeof hex === 'string' && /^[a-f0-9]{64}$/.test(hex),
    'UI_CANDIDATE_KEY must be a 32-byte hex key',
  );
  return Buffer.from(hex, 'hex');
}

// Separate authenticated domains for every product and transport stage.
export function editionTransport(label, buildMagic, candidateMagic, validateEnvelope) {
  assert.equal(buildMagic.length, 6);
  assert.equal(candidateMagic.length, 6);
  function packBuild(envelope, publicKey) {
    validateEnvelope(envelope);
    const secret = randomBytes(32),
      iv = randomBytes(12);
    const wrapped = publicEncrypt(
      { key: rsaKey(publicKey, false), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      secret,
    );
    const prefix = Buffer.alloc(8);
    buildMagic.copy(prefix);
    prefix.writeUInt16BE(wrapped.length, 6);
    const aad = Buffer.concat([prefix, wrapped]),
      cipher = createCipheriv('aes-256-gcm', secret, iv);
    cipher.setAAD(aad);
    const body = Buffer.concat([cipher.update(JSON.stringify(envelope)), cipher.final()]);
    assert.ok(body.length <= MAX_BYTES * 2, 'build exceeds transport limit');
    return Buffer.concat([aad, iv, cipher.getAuthTag(), body]);
  }
  function unpackBuild(blob, privateKey) {
    assert.ok(blob.length > 420 && blob.length <= MAX_BYTES * 2 + 1024, 'invalid build size');
    assert.ok(blob.subarray(0, 6).equals(buildMagic), `not a ${label} build envelope`);
    const length = blob.readUInt16BE(6);
    assert.ok(length === 384 || length === 512);
    const start = 8 + length;
    assert.ok(blob.length > start + 28);
    const secret = privateDecrypt(
      { key: rsaKey(privateKey, true), padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      blob.subarray(8, start),
    );
    assert.equal(secret.length, 32);
    const decipher = createDecipheriv('aes-256-gcm', secret, blob.subarray(start, start + 12));
    decipher.setAAD(blob.subarray(0, start));
    decipher.setAuthTag(blob.subarray(start + 12, start + 28));
    return validateEnvelope(
      JSON.parse(Buffer.concat([decipher.update(blob.subarray(start + 28)), decipher.final()])),
    );
  }
  function seal(envelope, hex) {
    validateEnvelope(envelope);
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', candidateKey(hex), iv);
    cipher.setAAD(candidateMagic);
    const body = Buffer.concat([cipher.update(JSON.stringify(envelope)), cipher.final()]);
    return Buffer.concat([candidateMagic, iv, cipher.getAuthTag(), body]);
  }
  function unseal(bytes, hex) {
    assert.ok(bytes.length > 34 && bytes.length <= MAX_BYTES * 2 + 1024, 'invalid candidate size');
    assert.ok(bytes.subarray(0, 6).equals(candidateMagic), `not a ${label} candidate envelope`);
    const decipher = createDecipheriv('aes-256-gcm', candidateKey(hex), bytes.subarray(6, 18));
    decipher.setAAD(candidateMagic);
    decipher.setAuthTag(bytes.subarray(18, 34));
    return validateEnvelope(JSON.parse(Buffer.concat([decipher.update(bytes.subarray(34)), decipher.final()])));
  }
  return { packBuild, unpackBuild, seal, unseal };
}
