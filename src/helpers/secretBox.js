'use strict';

/**
 * Reversible encryption for secrets we must send back out later (e.g. a
 * business's n8n webhook secret). AES-256-GCM, so a tampered value fails to
 * decrypt instead of returning garbage.
 * shortcut: key is derived from NODE_SECRET_KEY, so rotating it makes saved secrets unreadable (businesses re-enter them); move to a dedicated key / KMS when one exists.
 */
const crypto = require('crypto');

const key = () => {
  if (!process.env.NODE_SECRET_KEY) throw new Error('NODE_SECRET_KEY is not set');
  return crypto.createHash('sha256').update(process.env.NODE_SECRET_KEY).digest();
};

const encrypt = (text) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), enc.toString('base64')].join(':');
};

const decrypt = (box) => {
  const [version, iv, tag, enc] = String(box).split(':');
  if (version !== 'v1') throw new Error('Unknown secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(enc, 'base64')), decipher.final()]).toString('utf8');
};

module.exports = { encrypt, decrypt };
