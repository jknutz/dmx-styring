// Hvor programmet gemmer sine data.
// Som installeret Windows-program sætter Electron DMX_DATA_DIR til brugerens AppData-mappe.
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DMX_DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

module.exports = { DATA_DIR };
