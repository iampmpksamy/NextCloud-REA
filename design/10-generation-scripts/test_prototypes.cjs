// Opens every exported HTML prototype in Chromium with the network blocked, clicks links and checks where they lead.
// Usage: node test_prototypes.cjs [folder for one screenshot per file]
const { chromium } = require('../../node_modules/playwright'); const fs = require('fs'), path = require('path');
const dir = path.resolve(__dirname, '../06-prototypes/html'), shots = process.argv[2];
(async () => {
  const browser = await chromium.launch(); const out = {};
  await Promise.all(fs.readdirSync(dir).filter(f => f.endsWith('.html')).map(async f => {
    const ctx = await browser.newContext({ viewport: { width: 2000, height: 1500 }, offline: true, reducedMotion: 'reduce' }); const page = await ctx.newPage();
    const errors = [], requests = []; page.on('pageerror', e => errors.push(e.message)); page.on('request', r => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) requests.push(r.url()); });
    const url = 'file://' + encodeURI(path.join(dir, f)); await page.goto(url);
    if (shots) await page.screenshot({ path: path.join(shots, 'proto_' + f.replace('.html', '.png')) });
    const map = await page.evaluate(() => [...document.querySelectorAll('section.s')].map(s => ({ id: s.id, name: s.getAttribute('aria-label'), links: [...s.querySelectorAll('a')].map((a, i) => ({ i, name: a.getAttribute('aria-label'), w: parseFloat(a.style.width), h: parseFloat(a.style.height), href: a.getAttribute('href'), ok: a.getAttribute('href')?.startsWith('#') ? !!document.getElementById(a.getAttribute('href').slice(1)) : true })) })));
    const lim = /android/.test(f) ? 48 : /ios|ipad/.test(f) ? 44 : 24, small = {}; let smallest = 1e9;
    for (const s of map) {
      const box = await page.evaluate(id => { location.hash = id; const e = document.getElementById(id); return [e.offsetWidth, e.offsetHeight]; }, s.id);
      for (const l of s.links) { const m = Math.min(l.w * box[0], l.h * box[1]) / 100; smallest = Math.min(smallest, m); if (m < lim - 0.6) { const k = l.name + ' ' + Math.round(m) + 'px'; small[k] = (small[k] || 0) + 1; } }
    }
    await page.goto('about:blank'); await page.goto(url); let clicked = 0, wrong = []; const shown = () => page.evaluate(() => [...document.querySelectorAll('section.s')].filter(s => getComputedStyle(s).display !== 'none').map(s => s.id));
    for (const s of map) {
      const l = s.links.filter(x => x.href?.startsWith('#') && x.href !== '#' + s.id), pick = map.length > 40 ? l.filter((_, i) => i % Math.max(1, Math.floor(l.length / 4)) === 0) : l;
      for (const x of pick) {
        await page.evaluate(h => { location.hash = h; }, s.id); const a = page.locator(`#${s.id} a`).nth(x.i);
        try { await a.click({ timeout: 1500 }); await page.waitForFunction(t => getComputedStyle(document.getElementById(t)).display !== 'none', x.href.slice(1), { timeout: 1500 }); const v = await shown(); if (v.length !== 1 || '#' + v[0] !== x.href) wrong.push([s.name, x.href, v]); clicked++; }
        catch (e) { wrong.push([s.name, x.href, e.message.split('\n')[0]]); }
      }
    }
    await page.goto(url); await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await page.waitForTimeout(200); const moved = await page.evaluate(() => location.hash);
    out[f] = { screens: map.length, links: map.reduce((n, s) => n + s.links.length, 0), brokenTargets: map.flatMap(s => s.links).filter(x => !x.ok).length, clicked, wrong: wrong.length, examples: wrong.slice(0, 4), keyboardOpens: !!moved, targetMinimum: lim, smallestTarget: Math.round(smallest), belowMinimum: small, scriptErrors: errors, networkRequests: requests.length };
    await ctx.close();
  }));
  await browser.close(); const ok = Object.values(out).every(o => !o.brokenTargets && !o.wrong && !o.scriptErrors.length && !o.networkRequests && o.keyboardOpens);
  fs.writeFileSync(path.resolve(__dirname, '../08-design-qa/prototype-test.json'), JSON.stringify({ result: ok ? 'PASS' : 'FAIL', files: out }, null, 1)); console.log(JSON.stringify(out)); process.exit(ok ? 0 : 1);
})();
