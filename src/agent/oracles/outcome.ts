import { diffStates, messageLike, toneOf, type PageState, type StateDelta, type TextBlock } from './state.ts';

/**
 * Did a submission succeed? The answer needs positive evidence either way.
 * The absence of a recognised error never proves acceptance, and the absence of
 * a success message never proves rejection: both lead to INCONCLUSIVE.
 */

export type SubmissionVerdict = 'accepted' | 'rejected' | 'inconclusive' | 'pending';

export interface OutcomeAssessment {
  verdict: SubmissionVerdict;
  /** What points to a refusal. */
  rejection: string[];
  /** What points to acceptance. */
  acceptance: string[];
  /** Evidence that points both ways. Non-empty only for a contradictory result. */
  contradictions: string[];
  /** One line a person can read. */
  summary: string;
}

export interface AssessOptions {
  /** Text the caller expects to see on success (from the requirement). */
  expectText?: string;
}

const quote = (b: TextBlock) => `"${b.text.slice(0, 160)}"${b.kind !== 'text' ? ` (${b.kind})` : ''}`;

export function assessSubmission(before: PageState, after: PageState, opts: AssessOptions = {}, delta: StateDelta = diffStates(before, after)): OutcomeAssessment {
  const rejection: string[] = [];
  const acceptance: string[] = [];

  // Fresh messages, read in place or on the page we arrived at.
  const fresh = delta.appeared.filter(messageLike);
  // Native constraint validation blocks a submit without any page message. It is
  // weaker evidence: an application may ignore it, so acceptance evidence outranks it.
  const weak: string[] = [];
  for (const b of fresh) {
    const tone = toneOf(b);
    // On a new page, ordinary body copy is content, not a reply to the submission:
    // only announced, dialog, field-level or error-styled text counts as a refusal there.
    const announced = b.kind !== 'text' && b.kind !== 'heading';
    if (tone === 'error' && (!delta.pathChanged || announced || b.errorStyled)) rejection.push(`New message ${quote(b)}${b.field ? ` beside "${b.field}"` : ''}`);
    else if (tone === 'success') acceptance.push(`New message ${quote(b)}`);
    // An alert that appears in place and reads neither way still signals that something needs attention.
    else if (tone === 'neutral' && b.kind === 'alert' && !delta.pathChanged) weak.push(`New alert ${quote(b)}`);
  }
  // A role=alert or error-styled text that was already there but now names a field is still a refusal.
  // (A second identical attempt shows the same alert again, which the delta cannot see.)
  for (const b of delta.pathChanged ? [] : after.blocks.filter((x) => (x.kind === 'alert' || x.kind === 'field-error') && toneOf(x) === 'error')) {
    const line = `Message ${quote(b)}`;
    if (!rejection.some((r) => r.includes(b.text.slice(0, 160)))) rejection.push(line);
  }
  for (const f of delta.newlyInvalid.filter((x) => x.ariaInvalid)) rejection.push(`Field "${f.name}" marked invalid by the page${f.validationMessage ? `: ${f.validationMessage}` : ''}`);

  if (!delta.pathChanged) {
    for (const f of after.fields.filter((x) => x.userInvalid && x.validationMessage && !x.disabled)) {
      if (!rejection.some((r) => r.includes(`"${f.name}"`))) weak.push(`Browser validation on "${f.name}": ${f.validationMessage}`);
    }
  }
  for (const d of delta.dialogsOpened) {
    const tone = toneOf({ text: d, errorStyled: false, successStyled: false });
    if (tone === 'error') rejection.push(`Dialog "${d.slice(0, 120)}"`);
    if (tone === 'success') acceptance.push(`Dialog "${d.slice(0, 120)}"`);
  }

  // The page applied what was typed: a quantity entered but not yet applied is now the page's own value.
  // That is the submission taking effect, whatever messages are or are not shown.
  for (const q of before.quantities.filter((x) => x.dirty)) {
    const now = after.quantities.find((x) => x.item === q.item);
    if (now && !now.dirty && now.value === q.value) acceptance.push(`The page applied quantity ${q.value} for "${q.item}"`);
  }

  const expect = opts.expectText?.trim().toLowerCase();
  if (expect && after.blocks.some((b) => b.text.toLowerCase().includes(expect))) acceptance.push(`Expected text "${opts.expectText}" is shown`);

  // Leaving the form behind is evidence of acceptance only when the form is really gone.
  const typed = (s: PageState) => s.fields.filter((f) => !['checkbox', 'radio', 'submit', 'button', 'hidden', 'select'].includes(f.type) && f.type !== 'search');
  const formGone = typed(before).length > 0 && typed(after).every((f) => !typed(before).some((g) => g.key === f.key));
  if (delta.pathChanged && formGone) acceptance.push(`Moved from ${short(before.url)} to ${short(after.url)} and the form is no longer shown`);
  else if (!delta.pathChanged && formGone && fresh.some((b) => toneOf(b) === 'success')) acceptance.push('The form was replaced by a confirmation');

  if (!acceptance.length) rejection.push(...weak);
  else if (weak.length) acceptance.push(`Accepted although the browser flagged: ${weak.join('; ')}`);
  const contradictions = rejection.length && acceptance.length ? [`Refusal: ${rejection[0]}`, `Acceptance: ${acceptance[0]}`] : [];
  let verdict: SubmissionVerdict;
  if (contradictions.length) verdict = 'inconclusive';
  else if (rejection.length) verdict = 'rejected';
  else if (acceptance.length) verdict = 'accepted';
  else if (after.busy.length) verdict = 'pending';
  else verdict = 'inconclusive';

  const summary =
    verdict === 'rejected'
      ? `Refused: ${rejection.slice(0, 2).join('; ')}`
      : verdict === 'accepted'
        ? `Accepted: ${acceptance.slice(0, 2).join('; ')}`
        : verdict === 'pending'
          ? `Still busy (${after.busy.slice(0, 2).join(', ')}) with no result shown`
          : contradictions.length
            ? `Contradictory: ${contradictions.join(' vs ')}`
            : describeNothing(delta, after);
  return { verdict, rejection, acceptance, contradictions, summary };
}

function describeNothing(delta: StateDelta, after: PageState): string {
  if (delta.unchanged) return 'Nothing visible changed after the submission; no evidence either way';
  const bits: string[] = [];
  if (delta.pathChanged) bits.push(`the page moved to ${short(after.url)}`);
  if (delta.fieldChanges.length) bits.push(`${delta.fieldChanges.length} field(s) changed value`);
  const neutral = delta.appeared.filter(messageLike).slice(0, 2).map(quote);
  if (neutral.length) bits.push(`new text ${neutral.join(', ')}`);
  return `No recognisable acceptance or refusal (${bits.join('; ') || 'only minor changes'})`;
}

function short(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.hash}`;
  } catch {
    return url;
  }
}
