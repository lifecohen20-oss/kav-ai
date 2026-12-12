const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, 'src');
const parts = fs.readdirSync(dir)
  .filter(f => /^part[0-9]+\.js$/.test(f))
  .sort((a, b) => parseInt(a.slice(4), 10) - parseInt(b.slice(4), 10));
let out = '';
for (const f of parts) out += fs.readFileSync(path.join(dir, f), 'utf8');
fs.writeFileSync(path.join(__dirname, 'server.js'), out);
console.log('assembled server.js from ' + parts.length + ' parts (' + out.length + ' chars)');
