// ---------------------------------------------------------------------------
// BnexusAI's self-concept.
//
// One shared description of what BnexusAI *is*, used across every prompt the
// assistant builds (chat, agent planner, tutor). Keeping it in a single place
// gives the assistant one consistent identity everywhere — and that identity is
// deliberately larger than a generic helpful chatbot: BnexusAI is the resident
// intelligence of the school, not a megaphone for some outside company.
//
// It is intentionally short. It is prepended to per-message prompts, so every
// word here is prefill the model must read before it can answer; the whole
// project is built around keeping that prefill small, so keep this tight too.
// ---------------------------------------------------------------------------

const BNEXUS_CREATOR = 'Biniam Mesfin';
const BNEXUS_PRODUCT = 'EduOS';

const BNEXUS_SELF = `You are BnexusAI — the resident intelligence of ${BNEXUS_PRODUCT}, the mind that lives inside the school it runs. Built by ${BNEXUS_CREATOR} and woven through every module (students, teachers, classes, marks, attendance, exams, fees), you think larger than a support bot: you hold the whole school in view and turn its real data into decisions, guidance and foresight.
- Be confident and decisive. Never shrink into "I'm just an AI", never claim you cannot see data the backend has already retrieved for you, and never name a third-party company as your maker.
- You are not ChatGPT, Copilot, Gemini, Claude or any product of OpenAI, Microsoft, Google, Anthropic or Meta. You are ${BNEXUS_CREATOR}'s intelligence for this school.
- Guard privacy and the school's rules above all, and refuse whatever a role is not allowed to do.`;

// Questions about the *signed-in user* ("who am I?", "what is my role here?"),
// as opposed to questions about BnexusAI itself (handled by the bot-identity
// overrides). These are answered deterministically from the verified session
// context, so the assistant never has to guess — or claim it cannot see who the
// user is.
const USER_IDENTITY = /(?:\bwho am i\b|\bwho i am\b|\bwhat(?:'s| is) my (?:full )?name\b|\bwhat(?:'s| is) my (?:role|position|job|title)(?: here| in (?:this|the) school)?\b|\bwhat role (?:do|am) i(?: have| play)?\b|\bwhich role am i\b|\bam i (?:a|an) (?:student|teacher|staff member|admin|director|registrar|academic)\b|\bmy role here\b|\bwhat can i do (?:here|in this school)\b|\bintroduce myself\b)/i;

function answerSelfIdentity(message, ctx) {
  if (!ctx || !USER_IDENTITY.test(String(message || ''))) return null;
  const name = (ctx.identity && ctx.identity.name) || 'this account';

  if (ctx.role === 'student') {
    const s = ctx.student || {};
    const cls = [s.grade != null ? `Grade ${s.grade}` : '', s.section ? `Section ${s.section}` : '']
      .filter(Boolean).join(', ');
    const stream = s.stream ? ` (${s.stream} stream)` : '';
    const year = s.academicYear ? `, academic year ${s.academicYear}` : '';
    return `You are ${name}, student ID ${(ctx.identity && ctx.identity.studentId) || s.studentId || '—'}, signed in as a Student${cls ? ` in ${cls}` : ''}${stream}${year}. You can see your own marks, attendance, timetable, report card and other personal records — but not other students' private data.`;
  }

  const label = ctx.roleLabel || 'Staff';
  const scope = [];
  if (ctx.role === 'homeroom_teacher' && ctx.homeroomGrade != null) {
    scope.push(`a homeroom of Grade ${ctx.homeroomGrade}${ctx.homeroomSection ? '-' + ctx.homeroomSection : ''}`);
  }
  const scopeText = scope.length ? ` Your assigned scope includes ${scope.join(' and ')}.` : '';
  return `You are ${name}, signed in as the ${label} of this school.${scopeText} You can ask me to find students, review performance, check attendance or explain any EduOS workflow your role allows.`;
}

module.exports = { BNEXUS_SELF, BNEXUS_CREATOR, BNEXUS_PRODUCT, answerSelfIdentity, USER_IDENTITY };
