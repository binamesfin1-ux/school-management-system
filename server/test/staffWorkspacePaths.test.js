const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const { staffWorkspaceBase, staffAbsencePath } = require('../src/utils/staffWorkspace');

describe('Staff workspace links', () => {
  it('maps every staff role to the workspace that owns it', () => {
    assert.equal(staffWorkspaceBase('admin'), '/admin');
    assert.equal(staffWorkspaceBase('director'), '/admin');
    assert.equal(staffWorkspaceBase('academics'), '/academics');
    assert.equal(staffWorkspaceBase('registrar'), '/registrar');
    assert.equal(staffWorkspaceBase('cafeteria_manager'), '/cafeteria');
    assert.equal(staffWorkspaceBase('homeroom_teacher'), '/teacher');
    assert.equal(staffWorkspaceBase('subject_teacher'), '/teacher');
  });

  it('routes absence links into the requester workspace', () => {
    assert.equal(staffAbsencePath('homeroom_teacher'), '/teacher/absence');
    assert.equal(staffAbsencePath('subject_teacher'), '/teacher/absence');
    assert.equal(staffAbsencePath('academics'), '/academics/absence');
    assert.equal(staffAbsencePath('registrar'), '/registrar/absence');
    assert.equal(staffAbsencePath('admin'), '/admin/absence');
    assert.equal(staffAbsencePath('cafeteria_manager'), '/admin/absence');
  });

  it('uses the shared helper for staff notifications and Bnexus links', () => {
    const admin = read('server/src/routes/admin.js');
    const absence = read('server/src/routes/absence.js');
    const features = read('server/src/routes/features.js');
    const learning = read('server/src/routes/learning.js');
    const academicTools = read('server/src/services/bnexusAcademicTools.js');
    const insights = read('server/src/services/bnexusInsights.js');

    assert.ok(admin.includes('staffWorkspaceBase(staff.role)'));
    assert.ok(absence.includes("staffAbsencePath('homeroom_teacher')"));
    assert.ok(absence.includes('staffAbsencePath(updated.requestedBy)'));
    assert.ok(features.includes("link: `${assignmentBase}/assignments`"));
    assert.ok(learning.includes("'/teacher/learning-resources'"));
    assert.ok(academicTools.includes("teachingLink(ctx, 'my-schedule', '/admin/my-schedule')"));
    assert.ok(academicTools.includes("teachingLink(ctx, 'assignments', '/admin/assignments')"));
    assert.ok(academicTools.includes("teachingLink(ctx, 'exams', '/admin/exams')"));
    assert.ok(academicTools.includes('staffAbsencePath(ctx.role)'));
    assert.ok(insights.includes("'/teacher/my-schedule'"));
    assert.ok(insights.includes("'/teacher/assignments'"));
    assert.ok(insights.includes("'/teacher/class-list'"));
    assert.ok(insights.includes("TEACHER_ROLES.has(ctx.role) ? '/teacher/events'"));
    assert.ok(insights.includes('staffAbsencePath(ctx.role)'));
  });
});
