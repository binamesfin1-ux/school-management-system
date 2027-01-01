// ---------------------------------------------------------------------------
// BnexusAI conversation focus.
//
// The client already sends recent conversation turns (including the structured
// `meta.tool` of earlier assistant messages). This module resolves short
// contextual follow-ups such as "which of them also have attendance problems?",
// "that report", "continue" or "show the details" back to the previous
// read-only operation.
//
// Safety:
//   * Only READ operations are reused. Consequential/confirmation-gated tools are
//     never replayed from context; the user must ask for them again.
//   * The tool is re-checked against the CURRENT role's capability set. A user
//     whose role changed cannot inherit the previous tool.
//   * The tool itself revalidates permissions and re-queries fresh data on every
//     turn. Focus selects the operation; it never carries stale records forward.
// ---------------------------------------------------------------------------

const { capability, capabilitiesForRole } = require('./bnexusCapabilities');

const FOLLOW_UP = /(^|\b)(and|also|same|those|these|them|their|they|that|this|it|continue|next|previous|last)\b|\b(which of them|what about|how about|compare them|explain why|show (?:me )?(?:the )?details|the details|same students?|previous (?:semester|report|result)|that report|the report|my class|the class|the selected subject|the last result|for them|of them)\b/i;
const EXPLICIT_NEW = /\b(school health|health check|diagnostic|export|download|create|delete|publish|approve|reject|promote|finalize|send|update|change)\b/i;

function isFollowUp(message) {
  const text = String(message || '').trim();
  if (!text) return false;
  // A short message that points backwards is a follow-up. A new consequential
  // instruction ("approve them", "export these students") is not replayed.
  return FOLLOW_UP.test(text) && !EXPLICIT_NEW.test(text);
}

function lastFocus(history) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i];
    if (!entry || entry.role !== 'assistant' || !entry.meta) continue;
    const tool = String(entry.meta.tool || '').split(',')[0].trim();
    if (!tool) continue;
    const cap = capability(tool);
    if (!cap || cap.risk !== 'read' || cap.confirmation) continue;
    return { tool, cap };
  }
  return null;
}

/**
 * Re-route a generic follow-up to the previous read-only tool for the current
 * role. Returns the original intent when there is no safe focus.
 *
 * @param {{kind:string, tool?:string, args?:object}} intent
 * @param {string} message
 * @param {Array} history
 * @param {object} ctx verified user context
 */
function applyConversationFocus(intent, message, history, ctx) {
  if (!intent || intent.kind !== 'general') return intent;
  if (!isFollowUp(message)) return intent;
  const focus = lastFocus(history);
  if (!focus) return intent;

  // The current role must still be allowed to run it. This is the same
  // `availableTools` boundary used by the router and the agent.
  const allowed = capabilitiesForRole(ctx.role).some((item) => item.tool === focus.tool);
  if (!allowed) return intent;

  return {
    kind: 'tool',
    tool: focus.tool,
    args: {},
    focus: true,
    note: 'conversation-focus'
  };
}

module.exports = { isFollowUp, lastFocus, applyConversationFocus };
