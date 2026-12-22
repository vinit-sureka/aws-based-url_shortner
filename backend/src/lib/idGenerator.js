// Generates the short code, e.g. "aZ3kP9x".
//
// 7 base62 characters = 62^7 ≈ 3.5 trillion possible codes, so collisions are
// rare. They are still possible, which is why shorten.js writes with a
// DynamoDB condition and retries with a new code if one is already taken.
import { randomInt } from 'node:crypto';

export const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const CODE_LENGTH = 7;

export const generateCode = (length = CODE_LENGTH) => {
  let code = '';
  for (let i = 0; i < length; i++) {
    // randomInt is cryptographically secure and unbiased (unlike Math.random),
    // so codes cannot be guessed from earlier ones.
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
};
