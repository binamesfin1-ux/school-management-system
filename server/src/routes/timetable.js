const express = require('express');
const router = express.Router();
const timetable = require('../services/timetableCenter');
const { requireAdmin, requirePermission } = require('../middleware/auth');
const { PERMISSIONS, sessionCanAll } = require('../auth/permissions');

// Every route is scoped by the signed-in school inside the service. The guards
// here are capability checks only: hiding a button in the React workspace is
// never treated as authorisation.
router.use(requireAdmin);

const view = requirePermission(PERMISSIONS.TIMETABLE_VIEW);
const edit = requirePermission(PERMISSIONS.TIMETABLE_EDIT);
const managePeriods = requirePermission(PERMISSIONS.PERIODS_MANAGE);
const exportReports = requirePermission(PERMISSIONS.REPORTS_EXPORT);

function fail(res, err) {
  if (err instanceof timetable.TimetableError) {
    return res.status(err.status).json({ error: err.message, ...err.extra });
  }
  console.error('[timetable]', err);
  return res.status(500).json({ error: 'Server error' });
}

function actor(req) {
  return {
    id: String(req.session.admin_id || ''),
    name: req.admin?.fullName || req.admin?.username || ''
  };
}

router.get('/options', view, async (req, res) => {
  try {
    const data = await timetable.getOptions(req.session.school_id, req.query);
    data.permissions = {
      canEdit: sessionCanAll(req.session, [PERMISSIONS.TIMETABLE_EDIT]),
      canManagePeriods: sessionCanAll(req.session, [PERMISSIONS.PERIODS_MANAGE]),
      canExport: sessionCanAll(req.session, [PERMISSIONS.REPORTS_EXPORT])
    };
    res.json(data);
  } catch (err) {
    fail(res, err);
  }
});

router.get('/class', view, async (req, res) => {
  try {
    const data = await timetable.loadClassTimetable(req.session.school_id, req.query);
    data.permissions = {
      canEdit: sessionCanAll(req.session, [PERMISSIONS.TIMETABLE_EDIT]),
      canManagePeriods: sessionCanAll(req.session, [PERMISSIONS.PERIODS_MANAGE]),
      canExport: sessionCanAll(req.session, [PERMISSIONS.REPORTS_EXPORT])
    };
    res.json(data);
  } catch (err) {
    fail(res, err);
  }
});

router.get('/config', view, async (req, res) => {
  try {
    res.json(await timetable.getConfig(req.session.school_id, req.query));
  } catch (err) {
    fail(res, err);
  }
});

router.put('/config', managePeriods, async (req, res) => {
  try {
    res.json(await timetable.updateConfig(req.session.school_id, req.body || {}, actor(req).id));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/availability', view, async (req, res) => {
  try {
    res.json(await timetable.availability(req.session.school_id, req.query));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/entries', edit, async (req, res) => {
  try {
    res.json(await timetable.saveEntry(req.session.school_id, req.body || {}, actor(req).id));
  } catch (err) {
    fail(res, err);
  }
});

router.put('/entries/:id', edit, async (req, res) => {
  try {
    res.json(await timetable.saveEntry(req.session.school_id, {
      ...req.body,
      id: req.params.id
    }, actor(req).id));
  } catch (err) {
    fail(res, err);
  }
});

router.delete('/entries/:id', edit, async (req, res) => {
  try {
    res.json(await timetable.deleteEntry(req.session.school_id, req.params.id, {
      actorId: actor(req).id,
      confirmPublishedChange: req.query.confirmPublishedChange === 'true'
    }));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/entries/bulk', edit, async (req, res) => {
  try {
    res.json(await timetable.bulkSchedule(req.session.school_id, req.body || {}, actor(req).id));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/copy/preview', view, async (req, res) => {
  try {
    res.json(await timetable.copyPreview(req.session.school_id, req.body || {}));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/copy', edit, async (req, res) => {
  try {
    res.json(await timetable.copyTimetable(req.session.school_id, req.body || {}, actor(req).id));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/publish', edit, async (req, res) => {
  try {
    res.json(await timetable.publishTimetable(req.session.school_id, req.body || {}, actor(req)));
  } catch (err) {
    fail(res, err);
  }
});

router.post('/unpublish', edit, async (req, res) => {
  try {
    res.json(await timetable.unpublishTimetable(req.session.school_id, req.body || {}, actor(req)));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/teacher/:id', view, async (req, res) => {
  try {
    res.json(await timetable.teacherSchedule(req.session.school_id, req.params.id, req.query));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/room/:id', view, async (req, res) => {
  try {
    res.json(await timetable.roomSchedule(req.session.school_id, req.params.id, req.query));
  } catch (err) {
    fail(res, err);
  }
});

router.get('/export', exportReports, async (req, res) => {
  try {
    const csv = await timetable.exportCsv(req.session.school_id, req.query);
    const year = String(req.query.academicYearId || 'current').replace(/[^a-z0-9_-]/gi, '');
    const grade = String(req.query.gradeLevel || req.query.grade || 'class').replace(/[^a-z0-9_-]/gi, '');
    const section = String(req.query.section || '').replace(/[^a-z0-9_-]/gi, '');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="timetable-${grade}${section ? `-${section}` : ''}-${year}.csv"`
    );
    res.send(csv);
  } catch (err) {
    fail(res, err);
  }
});

module.exports = router;
