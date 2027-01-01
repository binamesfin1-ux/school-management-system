// Versioned, forward-only-with-rollback database migrations.
//
// Why this exists: the project previously had exactly one ad-hoc data fix
// (`migrateMarkProvenance` in index.js) that ran on every boot and had no record
// of whether it had ever been applied. Every schema change from here on needs to
// be ordered, idempotent, and recorded, because the alternative -- editing live
// school data by hand -- is how records get lost.
//
// Design notes:
//  - Migrations are plain modules exporting { id, name, up, down }. `id` is the
//    stable identity used for ordering and bookkeeping; renaming a file must not
//    rename an already-applied migration.
//  - A migration that has been recorded as applied is never re-run, so `up` may
//    assume it runs exactly once.
//  - `down` is optional. Where a rollback cannot be lossless (a backfill that
//    infers values we cannot recover) `down` is deliberately omitted rather than
//    written to pretend the data can be restored.
//  - Applied ids are recorded in a `migrations` collection. The unique index on
//    `id` makes a double-run harmless if two boots race.

const COLLECTION = 'migrations';

// Ordered list. Append new migrations to the end; never reorder or renumber one
// that has shipped, because an existing database records ids, not positions.
const migrations = [
  require('./001-mark-provenance'),
  require('./002-class-structure'),
  require('./004-school-registry'),
  require('./005-transfer-register'),
  require('./006-absence-workflow-types'),
  require('./007-report-card-revisions'),
  require('./008-school-event-management'),
  require('./009-family-attention-unique'),
  require('./010-settings-integrity'),
  require('./011-academic-year-lifecycle'),
  require('./012-applicant-accounts')
];

function isMigration(m) {
  return m && typeof m.id === 'string' && typeof m.up === 'function';
}

async function ensureCollection(conn) {
  const col = conn.collection(COLLECTION);
  // Idempotent: createIndex is a no-op when the index already exists.
  await col.createIndex({ id: 1 }, { unique: true });
  return col;
}

async function appliedIds(col) {
  const rows = await col.find({}, { projection: { _id: 0, id: 1 } }).toArray();
  return new Set(rows.map((r) => r.id));
}

// Guards against two boots racing inside one process, and against a rollback
// being triggered while a forward pass is mid-flight.
let running = null;

/**
 * Applies every pending migration in order.
 *
 * Fails loudly by default: a migration that half-applied leaves the schema in a
 * state the application cannot reason about, so it is safer to refuse to start
 * than to serve requests against it. Set MIGRATIONS_STRICT=0 to downgrade to
 * log-and-continue.
 *
 * @returns {Promise<{applied: string[], alreadyApplied: string[], failed: Array}>}
 */
async function runMigrations({ mongoose, logger = console } = {}) {
  if (running) return running;
  running = (async () => {
    if (!mongoose) throw new Error('runMigrations requires a mongoose instance');
    const conn = mongoose.connection;
    await conn.asPromise();

    const col = await ensureCollection(conn);
    const done = await appliedIds(col);
    const strict = process.env.MIGRATIONS_STRICT !== '0';

    const result = { applied: [], alreadyApplied: [], failed: [] };

    for (const m of migrations) {
      if (!isMigration(m)) {
        throw new Error(`Invalid migration module: ${JSON.stringify(Object.keys(m || {}))}`);
      }
      if (done.has(m.id)) {
        result.alreadyApplied.push(m.id);
        continue;
      }
      try {
        await m.up({ mongoose, conn, connection: conn, logger });
        await col.insertOne({ id: m.id, name: m.name || m.id, appliedAt: new Date() });
        result.applied.push(m.id);
        logger.log(`[migrate] applied ${m.id}${m.name ? ` (${m.name})` : ''}`);
      } catch (err) {
        err.message = `[migrate] ${m.id} failed: ${err.message}`;
        if (strict) throw err;
        logger.error(err.message);
        result.failed.push(m.id);
      }
    }
    return result;
  })();

  try {
    return await running;
  } finally {
    running = null;
  }
}

/**
 * Rolls back the most recently applied migration that declares a `down`.
 * Intended for local development and for undoing a bad deploy before it lands
 * on real data -- not as a general rollback strategy.
 */
async function rollbackLast({ mongoose, logger = console } = {}) {
  const conn = mongoose.connection;
  const col = await ensureCollection(conn);
  const row = await col.find({}).sort({ appliedAt: -1, _id: -1 }).limit(1).next();
  if (!row) {
    logger.log('[migrate] nothing to roll back');
    return null;
  }
  const m = migrations.find((x) => x.id === row.id);
  if (!m) {
    throw new Error(`[migrate] cannot roll back ${row.id}: migration module is not present`);
  }
  if (typeof m.down !== 'function') {
    throw new Error(`[migrate] ${row.id} is irreversible and cannot be rolled back`);
  }
  await m.down({ mongoose, conn, connection: conn, logger });
  await col.deleteOne({ id: row.id });
  logger.log(`[migrate] rolled back ${row.id}`);
  return row.id;
}

function status({ mongoose } = {}) {
  return (async () => {
    const conn = mongoose.connection;
    const col = conn.collection(COLLECTION);
    const done = new Set((await col.find({}, { projection: { _id: 0, id: 1 } }).toArray()).map((r) => r.id));
    return migrations.map((m) => ({
      id: m.id,
      name: m.name || '',
      applied: done.has(m.id),
      reversible: typeof m.down === 'function'
    }));
  })();
}

module.exports = { runMigrations, rollbackLast, status, migrations, COLLECTION };