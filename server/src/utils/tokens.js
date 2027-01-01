const crypto = require('crypto');

function generateWsToken() {
  return crypto.randomBytes(32).toString('hex');
}

function generateSecureToken() {
  return crypto.randomBytes(24).toString('hex');
}

function generateVerificationToken() {
  return crypto.randomBytes(16).toString('hex');
}

module.exports = {
  generateWsToken,
  generateSecureToken,
  generateVerificationToken
};
