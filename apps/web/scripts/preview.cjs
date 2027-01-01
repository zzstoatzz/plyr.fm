// Only these previews are disposable. Pixel comparisons call page.screenshot directly.
module.exports = async function preview(page, options) {
  if (process.env.PLYR_SAVE_PREVIEWS !== '0') return page.screenshot(options);
  // Playwright normally waits for fonts before taking a screenshot. The layout
  // assertions immediately after a preview still need the final text metrics.
  await page.evaluate(() => document.fonts.ready.then(() => {}));
};

// Only for interactions whose second theme exists to produce another preview.
// Keep both cases when theme changes the fixture, assertions or pixel comparisons.
module.exports.schemes = process.env.PLYR_SAVE_PREVIEWS === '0' ? ['light'] : ['light', 'dark'];
