const fs = require('fs');
const path = require('path');

const CONFIG_FILE = path.join(__dirname, '../config.json');

function loadConfig() {
  if (!fs.existsSync(CONFIG_FILE)) {
    return null;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    parsed.port = parsed.port || 3000;
    return parsed;
  } catch (err) {
    throw new Error(`Failed to read config.json: ${err.message}`);
  }
}

module.exports = {
  CONFIG_FILE,
  loadConfig
};
