// Retire the old shared Ollama default (`gemma4:31b-cloud`).
//
// The platform fallback model became `qwen3.5:4b`. Users whose chat preference
// was saved as the old tag would otherwise keep asking Ollama for a model that
// is no longer installed, and every AI helper would fail with "model not
// pulled". Clearing the preference is safe: the resolver falls back to the
// configured default, and the next model change is saved as usual.
//
// Only the retired family is touched. A school that still runs its own gemma
// tag (or another pulled model) keeps that choice.

const id = '013-retire-gemma-default';
const name = 'Clear the retired gemma4 AI model preference';

async function up({ mongoose, logger = console }) {
  const conn = mongoose.connection;
  const retired = /^gemma4(?::|$)/i;
  let cleared = 0;

  for (const collectionName of ['students', 'admins']) {
    const collection = conn.collection(collectionName);
    const result = await collection.updateMany(
      { 'aiMemory.model': { $regex: retired } },
      { $unset: { 'aiMemory.model': '' } }
    );
    cleared += result.modifiedCount || 0;
  }

  logger.log(`[migrate] cleared ${cleared} retired gemma4 model preference(s)`);
}

module.exports = { id, name, up };
