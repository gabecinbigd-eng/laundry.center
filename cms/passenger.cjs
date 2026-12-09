const { homedir } = require('node:os');
const { join } = require('node:path');
process.env.CMS_DATABASE ||= join(homedir(),'private','4dfw-cms','cms.sqlite');
process.env.CMS_ORIGIN ||= 'https://cms.4dfw.biz';
import('./app.mjs').catch(error => { console.error(error.code || error.name); process.exit(1); });
