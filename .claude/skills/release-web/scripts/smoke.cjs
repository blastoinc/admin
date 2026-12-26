// Opens each host in a browser and reports script errors, 404s and 5xx responses.
// Usage: node smoke.cjs core.dev.blasto.dev vibe.dev.blasto.dev
const { chromium } = require('playwright')

async function check(browser, host) {
  const page = await browser.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('response', r => { if (r.status() === 404 || r.status() >= 500) errors.push(`${r.status()} ${r.url()}`) })
  try {
    const response = await page.goto(`https://${host}/`, { waitUntil: 'load', timeout: 30000 })
    await page.waitForTimeout(2500)
    if (!response.ok()) errors.push(`HTTP ${response.status()}`)
    console.log(`${errors.length ? 'FAIL' : 'ok  '} ${host} "${await page.title()}" ${errors.join(' | ')}`)
  } catch (error) { errors.push(error.message); console.log(`FAIL ${host} ${error.message}`) }
  if (errors.length) process.exitCode = 1
}

(async () => {
  const browser = await chromium.launch()
  await Promise.all(process.argv.slice(2).map(host => check(browser, host)))
  await browser.close()
})()
