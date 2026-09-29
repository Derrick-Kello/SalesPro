const crypto = require("crypto");

// No 0/O, 1/I/L: the code gets read off a screen and typed on a phone keyboard.
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** 8-character one-time login code, e.g. "K7MP3XQ9". */
function generateTempPassword(length = 8) {
  let code = "";
  for (let i = 0; i < length; i++) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Usernames are stored trimmed and lowercase. Phone keyboards capitalise the
 * first letter and autocorrect appends a space, so "jane" typed as "Jane "
 * must still match.
 */
function normalizeUsername(username) {
  return String(username ?? "").trim().toLowerCase();
}

module.exports = { generateTempPassword, normalizeUsername };
