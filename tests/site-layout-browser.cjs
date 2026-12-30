'use strict';
// Exercise the real public layout with local assets, without Firebase or live API calls.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PAYMENT_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '..');

(async () => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  try {
    const page = await browser.newPage({serviceWorkers:'block', reducedMotion:'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const {hostname, pathname} = new URL(route.request().url());
      if (['unpkg.com', 'cdn.jsdelivr.net', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(hostname))
        return route.continue();
      if (hostname !== 'layout.test' || pathname === '/firebase-config.js')
        return route.fulfill({contentType:'application/javascript', body:''});
      if (pathname.startsWith('/api/')) return route.fulfill({json:{enabled:false, taken:[]}});
      const file = path.resolve(root, '.' + pathname);
      if (!file.startsWith(root + path.sep) || !/\.(html|css|jsx?|png|webp|jpe?g|svg|json)$/i.test(file))
        return route.fulfill({status:404, body:''});
      return route.fulfill({path:file, ...(file.endsWith('.jsx') ? {contentType:'text/javascript'} : {})});
    });
    for (const entry of ['index.html','Golden_Harmonic_Memorial_Park.html']) {
      await page.goto('http://layout.test/' + entry);
      await page.locator('.header-row').waitFor();
      await page.evaluate(() => document.fonts.ready);
      for (const width of [1920,1440,1024,992,991,768,390,320]) {
        await page.setViewportSize({width, height:840});
        const result = await page.evaluate(() => {
          const header = document.querySelector('header.site');
          const controls = [...header.querySelectorAll('a,button')].filter(el => el.offsetWidth);
          const boxes = controls.map(el => el.getBoundingClientRect());
          return {
            count: controls.length,
            aligned: boxes.every((box,i) => box.right <= innerWidth && box.left >= 0 &&
              (!i || box.left >= boxes[i-1].right) &&
              Math.abs(box.top + box.height/2 - header.clientHeight/2) < 2),
            fits: document.documentElement.scrollWidth <= innerWidth &&
              [...document.querySelectorAll('.form-card, .form-card select, .form-card input')].every(el =>
                el.getBoundingClientRect().right <= innerWidth)
          };
        });
        assert.deepEqual(result, {count: width >= 992 ? 7 : 3, aligned:true, fits:true}, entry + ' at ' + width);
      }
      const menu = page.getByRole('button',{name:'Open menu'});
      await menu.click();
      await page.keyboard.press('Escape');
      assert.ok(await menu.evaluate(button => document.activeElement === button));
      await menu.click();
      await page.locator('dialog a[href="#plans"]').click();
      await page.waitForFunction(() => {
        const top = document.querySelector('#plans').getBoundingClientRect().top;
        return top >= document.querySelector('header').offsetHeight && top < 110;
      });
      await menu.click();
      await page.setViewportSize({width:1440,height:850});
      await page.locator('#site-menu').waitFor({state:'hidden'});
      await page.locator('.gh-cart-toggle').click();
      await page.locator('.gh-cart-close').click();
      await page.locator('header .brand').click();
      await page.getByRole('button',{name:'Play slideshow'}).click();
      await page.getByRole('button',{name:'Pause slideshow'}).click();
      const picture = page.locator('.park-picture');
      const before = await picture.boundingBox();
      await page.getByRole('button',{name:'Next picture'}).click();
      assert.equal((await picture.boundingBox()).height, before.height);
      await picture.click();
      await page.getByRole('dialog',{name:'Park pictures'}).waitFor();
      await page.keyboard.press('Escape');
    }
    assert.deepEqual(errors, []);
    console.log('Homepage layout, navigation, price form, cart and gallery passed.');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});
