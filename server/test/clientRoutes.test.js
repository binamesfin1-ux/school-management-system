const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// Reachability contract: a sidebar link is a promise. These tests fail when a
// navigation entry points at a page that is no longer routed, or when a page
// the server redirects to (billing) has no client route.
const root = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const exists = (relative) => fs.existsSync(path.join(root, relative));

const app = read('client/src/App.jsx');

function navTargets(file, prefix) {
  const source = read(file);
  const matches = source.matchAll(/to:\s*'(\.?\/[^']+)'/g);
  return [...matches]
    .map((m) => m[1])
    .filter((to) => to.startsWith(prefix))
    .map((to) => to.slice(prefix.length).replace(/\/+$/, ''));
}

function hasRoute(segment) {
  const base = segment.split('/')[0].split('?')[0];
  if (!base) return true;
  return app.includes(`path="${base}"`) || app.includes(`path="${segment}"`);
}

describe('Router reachability contract', () => {
  it('routes every student sidebar entry', () => {
    const missing = navTargets('client/src/components/student/StudentNav.jsx', '/student/')
      .filter((segment) => !hasRoute(segment));
    assert.deepEqual(missing, [], `student sidebar links without a route: ${missing.join(', ')}`);
  });

  it('routes every parent, director, teacher and owner sidebar entry', () => {
    for (const [file, prefix] of [
      ['client/src/components/parent/ParentLayout.jsx', '/parent/'],
      ['client/src/components/admin/AdminLayout.jsx', '/admin/'],
      ['client/src/components/teacher/TeacherLayout.jsx', '/teacher/'],
      ['client/src/components/academics/AcademicsLayout.jsx', '/academics/'],
      ['client/src/components/registrar/RegistrarLayout.jsx', '/registrar/'],
      ['client/src/components/superadmin/SuperAdminLayout.jsx', '/superadmin/']
    ]) {
      const missing = navTargets(file, prefix).filter((segment) => !hasRoute(segment));
      assert.deepEqual(missing, [], `${file} links without a route: ${missing.join(', ')}`);
    }
  });

  it('keeps billing code but does not advertise it in this competition build', () => {
    // The pages and their APIs stay installed for later, but no sidebar offers
    // them while the project is being judged.
    assert.ok(app.includes('<Route path="billing" element={<AdminBilling />} />'));
    assert.ok(app.includes('<Route path="payments" element={<SuperAdminPayments />} />'));
    assert.ok(!read('client/src/components/admin/AdminLayout.jsx').includes("'/admin/billing'"));
    assert.ok(!read('client/src/components/superadmin/SuperAdminLayout.jsx').includes("'/superadmin/payments'"));
  });

  it('gives the suspended director a real billing page', () => {
    const auth = read('server/src/routes/auth.js');
    assert.ok(auth.includes("'/admin/billing'"), 'login must redirect a suspended director to billing');
    assert.ok(app.includes("const AdminBilling = lazy(() => import('./pages/admin/Billing'));"));
    assert.ok(app.includes('<Route path="billing" element={<AdminBilling />} />'));
    assert.ok(exists('client/src/pages/admin/Billing.jsx'));
  });

  it('keeps the family conversations workspace reachable from the portal', () => {
    assert.ok(app.includes('<Route path="family-portal/chat" element={<AdminFamilyChat />} />'));
    const portal = read('client/src/pages/admin/FamilyPortal.jsx');
    assert.ok(portal.includes('`${portalPath}/chat`'), 'the portal must link to the chat workspace');
    assert.ok(portal.includes('/chat?thread='), 'a family row must deep-link into its conversation');
    assert.ok(!portal.includes('Reply to family'), 'the conversation must not be rendered inside the portal');
  });

  it('does not advertise or keep pages whose endpoints do not exist', () => {
    // These pages were built against a fee ledger and premium endpoints that were
    // never mounted. They are removed rather than left as dead links.
    for (const file of [
      'client/src/pages/student/MyFees.jsx',
      'client/src/pages/parent/Fees.jsx',
      'client/src/pages/admin/Fees.jsx',
      'client/src/pages/admin/Premium.jsx',
      'client/src/pages/student/StudyPlanner.jsx',
      'client/src/pages/student/Bnexus.jsx',
      'server/src/routes/fees.js',
      'server/src/routes/feeStructure.js'
    ]) {
      assert.equal(exists(file), false, `${file} must not come back without a real implementation`);
    }
    assert.ok(!app.includes('/student/fees'));
    assert.ok(!read('client/src/components/student/StudentNav.jsx').includes("key: 'fees'"));
  });
});
