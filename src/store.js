'use strict';
/* Flex-FTR — JSON persistence for schedules and settings */
const fs = require('fs');
const path = require('path');

class Store {
  constructor(dir, defaults) {
    this.file = path.join(dir, 'flex-ftr.json');
    this.settings = Object.assign({}, defaults);
    this.entries = [];
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      Object.assign(this.settings, j.settings || {});
      this.entries = Array.isArray(j.entries) ? j.entries : [];
    } catch (_) { /* first run */ }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ settings: this.settings, entries: this.entries }, null, 2));
    fs.renameSync(tmp, this.file);
  }
}
module.exports = { Store };
