import config from '../playwright.config.ts'

// Only by hand: `node scripts/test.mjs e2e -c e2e/pictures` writes screenshot.png.
export default { ...config, testMatch: '*.shots.ts', outputDir: '../test-results', projects: config.projects?.slice(0, 1) }
