// Ops entry point for the migration runner.
//
//   npm run migrate            apply every pending migration
//   npm run migrate:status     list migrations and whether they are applied
//   npm run migrate:down       roll back the most recent reversible migration
//
// Intended for deployments and for local recovery. The server also runs pending
// migrations on boot, so an explicit run is optional but makes the timing and
// the failure mode visible to an operator.

const path = require('path');
const mongoose = require('mongoose');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/srms';

async function main() {
  const { runMigrations, rollbackLast, status } = require('./migrations');
  const command = process.argv[2] || 'up';

  await mongoose.connect(MONGODB_URI);
  try {
    if (command === 'up') {
      const r = await runMigrations({ mongoose });
      if (!r.applied.length) console.log('[migrate] already up to date');
    } else if (command === 'status') {
      const rows = await status({ mongoose });
      for (const r of rows) {
        console.log(
          `${r.applied ? 'applied' : 'pending'}  ${r.id}  ${r.name}` +
          `${r.reversible ? '' : '  (irreversible)'}`
        );
      }
    } else if (command === 'down') {
      await rollbackLast({ mongoose });
    } else {
      console.error(`Unknown command "${command}". Use up | status | down.`);
      process.exitCode = 1;
    }
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});