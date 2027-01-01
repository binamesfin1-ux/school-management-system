const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const page = read('client/src/pages/admin/Export.jsx');
const wizard = read('client/src/pages/admin/ExportWizard.jsx');
const utils = read('client/src/utils/exportUtils.js');
const css = read('client/src/pages/admin/exportCenter.css');
const adminRoute = read('server/src/routes/admin.js');
const service = read('server/src/services/exportCenter.js');

describe('School Data Export Center UI contracts', () => {
  it('loads the real catalogue instead of a hard-coded button list', () => {
    assert.match(page, /api\.get\('\/admin\/export\/catalog'\)/);
    assert.match(page, /catalog\?*\.categories|catalog\.categories/);
    assert.match(page, /datasetsByKey/);
    assert.match(page, /quickExports/);
    assert.doesNotMatch(page, /mockData|fakeData|sampleData|placeholderRows/);
    assert.doesNotMatch(page, /Math\.random/);
  });

  it('keeps both legacy one-click exports and their import promise', () => {
    // The server still publishes the original endpoints in the catalogue.
    assert.match(service, /url: '\/admin\/export\/students'/);
    assert.match(service, /url: '\/admin\/export\/marks'/);
    assert.match(page, /api\.get\(item\.url, \{ responseType: 'blob' \}\)/);
    assert.match(page, /dataset\.importNote/);
    assert.match(page, /Import-compatible CSV/);
  });

  it('implements the advanced flow against real preview and generation endpoints', () => {
    assert.match(wizard, /api\.post\('\/admin\/export\/preview'/);
    assert.match(wizard, /api\.post\('\/admin\/export\/generate'/);
    assert.match(wizard, /dataset: dataset\.key/);
    assert.match(wizard, /fields,/);
    assert.match(wizard, /filters: \{/);
    assert.match(wizard, /preview\.count/);
    assert.match(wizard, /preview\.sample/);
    assert.doesNotMatch(wizard, /mockData|fakeData|sampleData|placeholderRows/);
  });

  it('offers real filters only when the dataset supports them', () => {
    for (const filter of ['academicYear', 'grades', 'sections', 'semesters', 'subjects', 'exams', 'teachers', 'statuses', 'dates', 'search']) {
      assert.ok(wizard.includes(`supports.has('${filter}')`), `missing support check for ${filter}`);
    }
    // Narrowing a grade prunes the dependent selections.
    assert.match(wizard, /sectionsForGrades/);
    assert.match(wizard, /subjectsForGrades/);
    assert.match(wizard, /examsForGrades/);
    assert.match(wizard, /Reset scope/);
  });

  it('keeps required import columns selected and warns when re-import breaks', () => {
    assert.match(wizard, /disabled=\{field\.requiredImport\}/);
    assert.match(wizard, /Needed for re-import/);
    assert.match(wizard, /missingCritical/);
    assert.match(wizard, /Reporting export\. Re-import needs/);
    assert.match(wizard, /Only the CSV file imports back/);
  });

  it('downloads a real response instead of fabricating a file', () => {
    assert.match(utils, /createObjectURL/);
    assert.match(utils, /revokeObjectURL/);
    assert.match(utils, /Content-Disposition|content-disposition/);
    assert.match(wizard, /if \(!blob \|\| !blob\.size\)/);
    assert.match(wizard, /blob\.type \|\| ''\)\.includes\('application\/json'\)/);
    assert.match(utils, /No records match|session has expired|permission to export/);
  });

  it('shows honest states: no invented percentages and no retained files', () => {
    assert.match(wizard, /role="progressbar"/);
    assert.doesNotMatch(wizard, /aria-valuenow/);
    assert.match(page, /Files are produced on demand and/);
    assert.match(page, /No generated file is retained here/);
    assert.match(page, /Export history/);
    assert.match(page, /api\.get\('\/admin\/export\/history'/);
  });

  it('saves configurations only on this device and revalidates on load', () => {
    assert.match(wizard, /eduos\.export\.configs\./);
    assert.match(wizard, /saved\.filter/);
    assert.match(wizard, /dataset that is no longer available/);
    assert.match(wizard, /Exported data is never stored/);
    assert.doesNotMatch(wizard, /localStorage\.setItem\([^)]*records/);
  });

  it('is accessible, responsive and keyboard friendly', () => {
    assert.match(page, /role=\{notice\.kind === 'error' \? 'alert' : 'status'\}/);
    assert.match(page, /aria-busy=/);
    assert.match(wizard, /aria-current=\{index === step \? 'step' : undefined\}/);
    assert.match(wizard, /aria-pressed=/);
    assert.match(wizard, /aria-label="Dismiss|aria-label=\{`Remove/);
    assert.match(css, /@media \(max-width: 1100px\)/);
    assert.match(css, /@media \(max-width: 900px\)/);
    assert.match(css, /@media \(max-width: 640px\)/);
    assert.match(css, /prefers-reduced-motion: reduce/);
    assert.match(css, /:focus-visible/);
  });

  it('keeps every export route director-only and school-scoped on the server', () => {
    for (const route of ['/export/students', '/export/marks', '/export/catalog', '/export/preview', '/export/generate', '/export/history']) {
      const index = adminRoute.indexOf(`'${route}'`);
      assert.ok(index > -1, `missing route ${route}`);
      const declaration = adminRoute.slice(index, index + 120);
      assert.match(declaration, /requireAdmin, ensureDirectorsOnly/, `${route} is not director-guarded`);
    }
    assert.match(service, /function baseFilter\(ctx\) \{\s*return \{ schoolId: ctx\.schoolObjectId \};/);
    assert.match(adminRoute, /MAX_EXPORT_ROWS/);
    assert.match(adminRoute, /exportCenter\.MAX_XLSX_ROWS/);
    assert.match(adminRoute, /action: 'data_export'/);
    assert.match(adminRoute, /action: 'data_export_failed'/);
  });
});
