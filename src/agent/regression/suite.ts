/**
 * Reads a written test suite in Markdown. Every case keeps its own ID and its
 * preconditions, steps and expected result word for word; nothing is rewritten.
 *
 *   ## TC-001 — Title
 *   Category: ...
 *   Preconditions: ...
 *   Steps: ... (may continue over several lines)
 *   Expected result: ...
 */
export interface TestCase {
  id: string;
  title: string;
  category: string;
  preconditions: string;
  steps: string;
  expected: string;
}

export interface TestSuite {
  title: string;
  /** Text before the first case: scope and ground rules that apply to all of them. */
  preamble: string;
  cases: TestCase[];
}

const CASE_HEADING = /^#{2,4}\s+([A-Z][A-Z0-9]*-\d+)\b\s*(?:[—–:-]\s*)?(.*)$/;
const FIELD = /^\s*(?:\*\*)?(Category|Preconditions?|Steps?|Expected(?: results?)?)\s*:(?:\*\*)?\s*(.*)$/i;

export function parseSuite(markdown: string): TestSuite {
  const lines = markdown.replace(/^﻿/, '').replace(/\r\n/g, '\n').split('\n');
  const preamble: string[] = [];
  const cases: TestCase[] = [];
  let title = 'Test suite';
  let current: TestCase | undefined;
  let field: 'category' | 'preconditions' | 'steps' | 'expected' | undefined;
  for (const line of lines) {
    const heading = CASE_HEADING.exec(line);
    if (heading) {
      current = { id: heading[1]!, title: heading[2]!.trim(), category: '', preconditions: '', steps: '', expected: '' };
      cases.push(current);
      field = undefined;
      continue;
    }
    if (!current) {
      if (line.startsWith('# ')) title = line.slice(2).trim();
      else preamble.push(line);
      continue;
    }
    const f = FIELD.exec(line);
    if (f) {
      const label = f[1]!.toLowerCase();
      field = label.startsWith('cat') ? 'category' : label.startsWith('pre') ? 'preconditions' : label.startsWith('step') ? 'steps' : 'expected';
      current[field] = f[2]!.trim();
    } else if (field && line.trim()) {
      current[field] = `${current[field]}\n${line.trim()}`.trim();
    }
  }
  if (!cases.length) throw new Error('No test cases found. Each case needs a heading such as "## TC-001 — Title".');
  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.id)) throw new Error(`Duplicate test case ID ${c.id}.`);
    seen.add(c.id);
    if (!c.steps || !c.expected) throw new Error(`${c.id} needs both "Steps:" and "Expected result:".`);
  }
  return { title, preamble: preamble.join('\n').trim(), cases };
}
