'use strict';
const { loadConfig } = require('../server/config');
const { openDatabase } = require('../server/db');

function argv() {
  const out = {};
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith('--')) {
      const k = a[i].slice(2);
      if (k.includes('=')) { const [kk, ...v] = k.split('='); out[kk] = v.join('='); }
      else if (a[i + 1] && !a[i + 1].startsWith('--')) out[k] = a[++i];
      else out[k] = true;
    }
  }
  return out;
}

async function open(args = argv()) {
  const config = loadConfig({ demo: args.demo ? true : undefined, dbFile: args.db });
  return { config, db: (await openDatabase(config.dbFile)), args };
}

module.exports = { argv, open };
