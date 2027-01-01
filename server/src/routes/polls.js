const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const { Poll, PollVote, Student } = require('../models');
const {
  requireAdmin,
  requireStudent,
  requireParent,
  verifyToken,
  getToken
} = require('../middleware/auth');
const { notifyStudentAccounts } = require('../services/notify');
const { logAudit } = require('../services/audit');

// ---------------------------------------------------------------------------
// Member access
// ---------------------------------------------------------------------------
// Polls are read by students but the same routes also serve the staff workspace
// (and the existing parent access). Dispatch to the real guard instead of
// trusting the JWT payload: the student guard re-checks suspension, the staff
// guard re-checks the live role and active account, and the parent guard
// re-checks that the family account still exists.
function requireAnyMember(req, res, next) {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: 'Unauthorized' });
  if (!payload.school_id) return res.status(401).json({ error: 'Unauthorized' });
  if (payload.portal === 'student') return requireStudent(req, res, next);
  if (payload.portal === 'parent') return requireParent(req, res, next);
  if (payload.portal === 'admin') return requireAdmin(req, res, next);
  return res.status(403).json({ error: 'Forbidden. School member access required.' });
}

function identity(req) {
  if (req.session.portal === 'admin') {
    return { voterType: 'admin', voterId: String(req.session.admin_id) };
  }
  if (req.session.portal === 'parent') {
    return { voterType: 'parent', voterId: req.session.username };
  }
  return { voterType: 'student', voterId: req.session.student_id };
}

function isStaff(req) {
  return req.session.portal === 'admin';
}

async function audienceStudents(req) {
  if (req.session.portal === 'student') return req.student ? [req.student] : [];
  if (req.session.portal !== 'parent') return [];
  if (req._pollAudienceStudents) return req._pollAudienceStudents;
  const ids = (req.parent && req.parent.studentIds) || [];
  req._pollAudienceStudents = ids.length
    ? await Student.find({
      schoolId: req.session.school_id,
      studentId: { $in: ids.map(String) }
    }).select('grade section stream').lean()
    : [];
  return req._pollAudienceStudents;
}

function normal(value) {
  return String(value || '').trim().toUpperCase();
}

// A poll with no audience fields is a school-wide poll. Existing rows have no
// values, so this keeps their original visibility exactly as it was.
function matchesAudience(poll, students) {
  const grade = poll.gradeLevel;
  const section = normal(poll.section);
  const stream = normal(poll.stream);
  const targeted = (grade !== null && grade !== undefined && grade !== '')
    || Boolean(section) || Boolean(stream);
  if (!targeted) return true;
  if (!students || !students.length) return false;
  return students.some((student) => {
    if (grade !== null && grade !== undefined && grade !== '' && Number(student.grade) !== Number(grade)) {
      return false;
    }
    if (section && normal(student.section) !== section) return false;
    if (stream && normal(student.stream) !== stream) return false;
    return true;
  });
}

async function isVisibleToMember(req, poll) {
  if (!poll) return false;
  if (isStaff(req)) return true;
  if (poll.status === 'draft') return false;
  const students = await audienceStudents(req);
  return matchesAudience(poll, students);
}

async function findVisiblePoll(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  const poll = await Poll.findOne({ _id: id, schoolId: req.session.school_id });
  if (!poll) return null;
  return (await isVisibleToMember(req, poll)) ? poll : null;
}

// ---------------------------------------------------------------------------
// Poll state, results and response shape
// ---------------------------------------------------------------------------
function pollPhase(poll, now = Date.now()) {
  if (poll.status === 'draft') return 'draft';
  if (poll.status === 'closed') return 'closed';
  if (poll.closingDate && new Date(poll.closingDate).getTime() <= now) return 'closed';
  if (poll.openingDate && new Date(poll.openingDate).getTime() > now) return 'upcoming';
  return 'open';
}

function resultsAvailable(poll, {
  hasVoted,
  staff,
  phase,
  now = Date.now()
}) {
  if (staff) return true;
  if (poll.resultsPolicy === 'after_vote') return hasVoted;
  if (poll.resultsPolicy === 'after_close') return phase === 'closed';
  if (poll.resultsPolicy === 'scheduled') {
    return Boolean(poll.resultsReleaseAt && new Date(poll.resultsReleaseAt).getTime() <= now);
  }
  return true;
}

function pollView(poll, stats, req) {
  const viewer = identity(req);
  const viewerId = `${viewer.voterType}:${viewer.voterId}`;
  const vote = stats.votes.get(viewerId) || null;
  const hasVoted = Boolean(vote);
  const staff = isStaff(req);
  const phase = pollPhase(poll);
  const showResults = resultsAvailable(poll, { hasVoted, staff, phase });
  const canChange = !poll.anonymous && poll.allowVoteChange !== false;

  return {
    _id: String(poll._id),
    title: poll.title,
    description: poll.description || '',
    category: poll.category || 'General',
    options: poll.options || [],
    multiple: poll.multiple === true,
    optionCount: (poll.options || []).length,
    openingDate: poll.openingDate || null,
    closingDate: poll.closingDate || null,
    publishedAt: poll.publishedAt || poll.createdAt || null,
    createdAt: poll.createdAt || null,
    closedAt: poll.closedAt || null,
    status: poll.status || 'open',
    // `state` is the stable public name consumed by the student workspace;
    // `phase` is kept as a descriptive alias for clients that read it.
    state: phase,
    phase,
    closed: phase === 'closed',
    audience: {
      gradeLevel: poll.gradeLevel ?? null,
      section: poll.section || '',
      stream: poll.stream || ''
    },
    anonymous: poll.anonymous === true,
    allowVoteChange: poll.allowVoteChange !== false,
    resultsPolicy: poll.resultsPolicy || 'always',
    resultsReleaseAt: poll.resultsReleaseAt || null,
    resultsAvailable: showResults,
    canVote: phase === 'open' && (!hasVoted || (canChange && poll.allowVoteChange !== false)),
    hasVoted,
    myVote: poll.anonymous || !vote ? null : vote.choices,
    votedAt: vote ? vote.createdAt : null,
    totalVotes: showResults ? stats.totalVotes : null,
    totalSelections: showResults ? stats.totalSelections : null,
    voteCounts: showResults ? stats.counts : null,
    createdByName: poll.createdByName || 'School'
  };
}

function emptyStats() {
  return { votes: new Map(), counts: [], totalVotes: 0, totalSelections: 0 };
}

// One query for every vote in the requested poll set. Vote rows are never sent
// to the client: only aggregate counts and the authenticated viewer's own row
// (and even that row's choices are hidden for an anonymous poll).
async function enrichPolls(req, polls) {
  const ids = polls.map(p => p._id);
  const rows = ids.length
    ? await PollVote.find({ pollId: { $in: ids }, schoolId: req.session.school_id })
      .select('pollId voterType voterId choices createdAt')
      .lean()
    : [];
  const byPoll = new Map();
  for (const row of rows) {
    const key = String(row.pollId);
    if (!byPoll.has(key)) {
      byPoll.set(key, { votes: new Map(), counts: [], totalVotes: 0, totalSelections: 0 });
    }
    const stats = byPoll.get(key);
    stats.votes.set(`${row.voterType}:${row.voterId}`, {
      choices: row.choices || [],
      createdAt: row.createdAt || null
    });
    stats.totalVotes += 1;
  }
  return polls.map((poll) => {
    const stats = byPoll.get(String(poll._id)) || emptyStats();
    const counts = (poll.options || []).map(() => 0);
    let totalSelections = 0;
    stats.votes.forEach((vote) => {
      const seen = new Set();
      for (const raw of (vote.choices || [])) {
        const choice = Number(raw);
        if (!Number.isInteger(choice) || choice < 0 || choice >= counts.length) continue;
        if (seen.has(choice)) continue;
        seen.add(choice);
        counts[choice] += 1;
        totalSelections += 1;
        // A single-choice poll must not report more selections than voters even
        // if an old or hand-edited vote row contains more than one option.
        if (!poll.multiple) break;
      }
    });
    stats.counts = counts;
    stats.totalSelections = totalSelections;
    return pollView(poll, stats, req);
  });
}

async function notifyPublishedPoll(poll) {
  // A poll whose closing time has already passed is published into a closed
  // state; telling students to vote would be a dead end.
  if (pollPhase(poll) === 'closed') return;
  try {
    const when = poll.openingDate && new Date(poll.openingDate).getTime() > Date.now()
      ? ` Opens ${new Date(poll.openingDate).toLocaleString()}.`
      : (poll.closingDate ? ` Closes ${new Date(poll.closingDate).toLocaleString()}.` : '');
    await notifyStudentAccounts({
      schoolId: poll.schoolId,
      grade: poll.gradeLevel || undefined,
      section: poll.section || undefined,
      stream: poll.stream || undefined,
      category: 'general',
      // The notification model has no `poll` type; announcement is the existing
      // school-wide type and receives the same preference controls.
      type: 'announcement',
      title: 'New school poll',
      content: `${poll.title}.${when}`,
      link: `/student/polls?poll=${poll._id}`
    });
  } catch (err) {
    console.error('[polls] publish notification failed:', err.message);
  }
}

async function notifyClosedResults(poll) {
  if (poll.resultsPolicy !== 'after_close') return;
  try {
    await notifyStudentAccounts({
      schoolId: poll.schoolId,
      grade: poll.gradeLevel || undefined,
      section: poll.section || undefined,
      stream: poll.stream || undefined,
      category: 'general',
      type: 'announcement',
      title: 'Poll results available',
      content: `Results for "${poll.title}" are now available.`,
      link: `/student/polls?poll=${poll._id}`
    });
  } catch (err) {
    console.error('[polls] result notification failed:', err.message);
  }
}

// ---------------------------------------------------------------------------
// Member routes
// ---------------------------------------------------------------------------
router.get('/my-vote/:pollId', requireAnyMember, async (req, res) => {
  try {
    const poll = await findVisiblePoll(req, req.params.pollId);
    if (!poll) return res.status(404).json({ error: 'Poll not found' });
    const { voterType, voterId } = identity(req);
    const vote = await PollVote.findOne({
      pollId: poll._id,
      schoolId: req.session.school_id,
      voterType,
      voterId
    }).lean();
    res.json({
      voted: Boolean(vote),
      // An anonymous poll may confirm participation but never returns the
      // selected option, not even to the person who cast it.
      vote: vote && !poll.anonymous ? vote.choices : null,
      votedAt: vote ? vote.createdAt : null
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// The member list. Staff receive every poll (including drafts) so the existing
// management workspace can publish them. Students and parents receive only
// published polls whose audience includes them.
router.get('/', requireAnyMember, async (req, res) => {
  try {
    const query = { schoolId: req.session.school_id };
    if (!isStaff(req)) query.status = { $ne: 'draft' };
    const polls = await Poll.find(query).sort({ createdAt: -1 });
    let visible = polls;
    if (!isStaff(req)) {
      const students = await audienceStudents(req);
      visible = polls.filter(poll => matchesAudience(poll, students));
    }
    const views = await enrichPolls(req, visible);
    const context = req.session.portal === 'student' && req.student
      ? {
        studentId: req.student.studentId,
        grade: req.student.grade ?? null,
        section: req.student.section || '',
        stream: req.student.stream || ''
      }
      : null;
    res.json({ polls: views, context });
  } catch (err) {
    console.error('[polls] list', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id', requireAnyMember, async (req, res) => {
  try {
    const poll = await findVisiblePoll(req, req.params.id);
    if (!poll) return res.status(404).json({ error: 'Poll not found' });
    const [view] = await enrichPolls(req, [poll]);
    res.json({ poll: view });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/:id/vote', requireAnyMember, async (req, res) => {
  try {
    const poll = await findVisiblePoll(req, req.params.id);
    if (!poll) return res.status(404).json({ error: 'Poll not found' });

    const phase = pollPhase(poll);
    if (phase === 'draft') return res.status(404).json({ error: 'Poll not found' });
    if (phase === 'upcoming') {
      return res.status(400).json({
        error: poll.openingDate
          ? `This poll opens ${new Date(poll.openingDate).toLocaleString()}.`
          : 'This poll has not opened yet.'
      });
    }
    if (phase === 'closed') return res.status(400).json({ error: 'This poll has closed.' });

    // Single-choice polls accept a number for compatibility; multiple-choice
    // polls accept an array. Invalid identifiers are rejected rather than
    // silently dropped, so a malformed vote can never be recorded as a
    // different valid answer.
    const raw = req.body.choices;
    const values = Array.isArray(raw) ? raw : (raw !== undefined && raw !== null ? [raw] : []);
    if (!values.length) return res.status(400).json({ error: 'Pick at least one option.' });
    if (!poll.multiple && values.length > 1) {
      return res.status(400).json({ error: 'This is a single choice poll.' });
    }
    const clean = values.map((value) => {
      // Accept JSON numbers and digit-only strings (older clients), but never
      // coerce null, booleans or blank strings to option 0.
      if (typeof value === 'number') return value;
      if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value.trim());
      return Number.NaN;
    });
    if (clean.some(n => !Number.isInteger(n) || n < 0 || n >= poll.options.length)) {
      return res.status(400).json({ error: 'One of the selected options is invalid.' });
    }
    if (new Set(clean).size !== clean.length) {
      return res.status(400).json({ error: 'Choose each option only once.' });
    }
    const finalChoices = poll.multiple ? [...new Set(clean)] : [clean[0]];
    if (!finalChoices.length) return res.status(400).json({ error: 'Pick at least one option.' });

    const { voterType, voterId } = identity(req);
    const filter = {
      pollId: poll._id,
      schoolId: req.session.school_id,
      voterType,
      voterId
    };
    const existing = await PollVote.findOne(filter);
    if (existing && (poll.allowVoteChange === false || poll.anonymous === true)) {
      return res.status(409).json({ error: 'You have already voted in this poll.' });
    }

    if (existing) {
      await PollVote.updateOne(filter, {
        $set: { choices: finalChoices, updatedAt: new Date() }
      });
    } else {
      try {
        await PollVote.create({ ...filter, choices: finalChoices });
      } catch (err) {
        if (err && err.code === 11000) {
          // Two tabs can race on the first vote. If this poll allows changes,
          // fold the losing request into an update; otherwise the second write
          // must not replace the first answer.
          if (poll.allowVoteChange === false || poll.anonymous === true) {
            return res.status(409).json({ error: 'You have already voted in this poll.' });
          }
          await PollVote.updateOne(filter, {
            $set: { choices: finalChoices, updatedAt: new Date() }
          });
        } else {
          throw err;
        }
      }
    }

    const [view] = await enrichPolls(req, [poll]);
    logAudit({
      schoolId: req.session.school_id,
      actorType: req.session.portal === 'admin' ? 'admin' : req.session.portal,
      actorId: req.session.portal === 'admin' ? String(req.session.admin_id) : voterId,
      action: 'poll_vote',
      targetType: 'poll',
      targetId: String(poll._id),
      // Never record the selected option. An anonymous poll must not become
      // de-anonymised through the audit trail.
      details: { title: poll.title, choices: finalChoices.length }
    });
    res.json({ poll: view });
  } catch (err) {
    console.error('[polls.js] vote', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Staff routes
// ---------------------------------------------------------------------------
function parseOptionalDate(value, label) {
  if (value === '' || value === undefined || value === null) return { value: null };
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return { error: `${label} is not a valid date.` };
  return { value: date };
}

router.post('/', requireAdmin, async (req, res) => {
  try {
    const title = String(req.body.title || '').trim().slice(0, 200);
    const description = String(req.body.description || '').trim().slice(0, 4000);
    const category = String(req.body.category || 'General').trim().slice(0, 80) || 'General';
    const rawOptions = Array.isArray(req.body.options) ? req.body.options : [];
    const options = rawOptions.map(item => String(item).trim().slice(0, 200)).filter(Boolean);
    if (!title || options.length < 2) {
      return res.status(400).json({ error: 'Title and at least two options are required.' });
    }
    if (options.length > 20) {
      return res.status(400).json({ error: 'A poll can have at most 20 options.' });
    }
    const unique = new Set(options.map(option => option.toLocaleLowerCase()));
    if (unique.size !== options.length) {
      return res.status(400).json({ error: 'Poll options must be different from one another.' });
    }

    const opening = parseOptionalDate(req.body.openingDate, 'Opening date');
    if (opening.error) return res.status(400).json({ error: opening.error });
    const closing = parseOptionalDate(req.body.closingDate, 'Closing date');
    if (closing.error) return res.status(400).json({ error: closing.error });
    if (opening.value && closing.value && closing.value.getTime() <= opening.value.getTime()) {
      return res.status(400).json({ error: 'The closing time must be after the opening time.' });
    }
    if (closing.value && closing.value.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'The closing time must be in the future.' });
    }

    let gradeLevel = null;
    if (req.body.gradeLevel !== '' && req.body.gradeLevel !== undefined && req.body.gradeLevel !== null) {
      gradeLevel = Number(req.body.gradeLevel);
      if (!Number.isInteger(gradeLevel) || gradeLevel < 1 || gradeLevel > 12) {
        return res.status(400).json({ error: 'Grade must be between 1 and 12.' });
      }
    }

    const policy = String(req.body.resultsPolicy || 'always');
    if (!['always', 'after_vote', 'after_close', 'scheduled'].includes(policy)) {
      return res.status(400).json({ error: 'Choose a valid results release rule.' });
    }
    const release = parseOptionalDate(req.body.resultsReleaseAt, 'Results release time');
    if (release.error) return res.status(400).json({ error: release.error });
    if (policy === 'scheduled' && !release.value) {
      return res.status(400).json({ error: 'Choose a results release time.' });
    }
    if (policy === 'scheduled' && release.value.getTime() <= Date.now()) {
      return res.status(400).json({ error: 'The results release time must be in the future.' });
    }

    const requestedStatus = String(req.body.status || 'open').toLowerCase();
    const status = requestedStatus === 'draft' ? 'draft' : 'open';
    const now = new Date();
    const poll = await Poll.create({
      schoolId: req.session.school_id,
      title,
      description,
      category,
      options,
      multiple: req.body.multiple === true,
      openingDate: opening.value,
      closingDate: closing.value,
      status,
      publishedAt: status === 'open' ? now : null,
      gradeLevel,
      section: normal(req.body.section).slice(0, 30),
      stream: normal(req.body.stream).slice(0, 30),
      anonymous: req.body.anonymous === true,
      allowVoteChange: req.body.anonymous === true ? false : req.body.allowVoteChange !== false,
      resultsPolicy: policy,
      resultsReleaseAt: policy === 'scheduled' ? release.value : null,
      createdById: String(req.session.admin_id),
      createdByName: req.session.full_name || req.session.username || 'Admin'
    });

    if (status === 'open') await notifyPublishedPoll(poll);
    logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id),
      action: status === 'draft' ? 'poll_draft_create' : 'poll_publish',
      targetType: 'poll',
      targetId: String(poll._id),
      details: { title: poll.title, category: poll.category, status }
    });
    const [view] = await enrichPolls(req, [poll]);
    res.json({ poll: view });
  } catch (err) {
    console.error('[polls.js] create', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/:id/publish', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: 'Poll not found' });
    }
    const poll = await Poll.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!poll) return res.status(404).json({ error: 'Poll not found' });
    if (poll.status === 'closed') {
      return res.status(400).json({ error: 'A closed poll cannot be published again.' });
    }
    if (poll.status !== 'draft') {
      return res.status(400).json({ error: 'This poll is already published.' });
    }
    if (poll.closingDate && new Date(poll.closingDate).getTime() <= Date.now()) {
      return res.status(400).json({ error: 'Set a future closing time before publishing.' });
    }
    poll.status = 'open';
    poll.publishedAt = new Date();
    await poll.save();
    await notifyPublishedPoll(poll);
    logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id),
      action: 'poll_publish',
      targetType: 'poll',
      targetId: String(poll._id),
      details: { title: poll.title }
    });
    const [view] = await enrichPolls(req, [poll]);
    res.json({ poll: view });
  } catch (err) {
    console.error('[polls.js] publish', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/:id/close', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: 'Poll not found' });
    }
    const poll = await Poll.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!poll) return res.status(404).json({ error: 'Poll not found' });
    if (poll.status === 'draft') {
      return res.status(400).json({ error: 'Publish the poll before closing it.' });
    }
    if (poll.status !== 'closed') {
      poll.status = 'closed';
      poll.closedAt = new Date();
      await poll.save();
      await notifyClosedResults(poll);
      logAudit({
        schoolId: req.session.school_id,
        actorType: 'admin',
        actorId: String(req.session.admin_id),
        action: 'poll_close',
        targetType: 'poll',
        targetId: String(poll._id),
        details: { title: poll.title }
      });
    }
    const [view] = await enrichPolls(req, [poll]);
    res.json({ poll: view });
  } catch (err) {
    console.error('[polls.js] close', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: 'Poll not found' });
    }
    const poll = await Poll.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!poll) return res.status(404).json({ error: 'Poll not found' });
    await Poll.deleteOne({ _id: poll._id, schoolId: req.session.school_id });
    await PollVote.deleteMany({ pollId: poll._id, schoolId: req.session.school_id });
    logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: String(req.session.admin_id),
      action: 'poll_delete',
      targetType: 'poll',
      targetId: String(poll._id),
      details: { title: poll.title }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[polls.js] delete', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
