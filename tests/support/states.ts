import type { FieldState, PageState, TextBlock } from '../../src/agent/oracles/state.ts';
import type { RawControl, RawLayout } from '../../src/agent/audit/layout.ts';

/**
 * Builders for page states and layouts, so the version-2 oracles can be tested
 * without a browser. Every state is generic: nothing here describes a real product.
 */

export function block(text: string, kind: TextBlock['kind'] = 'text', extra: Partial<TextBlock> = {}): TextBlock {
  return { text, kind, errorStyled: false, successStyled: false, ...extra };
}

export function field(key: string, value = '', extra: Partial<FieldState> = {}): FieldState {
  return {
    key,
    name: key,
    tag: 'input',
    type: 'text',
    value,
    required: false,
    invalid: false,
    userInvalid: false,
    ariaInvalid: false,
    validationMessage: '',
    labelled: true,
    disabled: false,
    readOnly: false,
    ...extra,
  };
}

export function state(partial: Partial<PageState> = {}): PageState {
  return {
    url: 'http://127.0.0.1:9/form',
    title: 'Page',
    headings: [],
    blocks: [],
    fields: [],
    forms: 0,
    dialogs: [],
    busy: [],
    counters: [],
    quantities: [],
    disabledButtons: [],
    ...partial,
  };
}

/** A form page with an email field, as it looks before submitting. */
export function formPage(extra: Partial<PageState> = {}): PageState {
  return state({ headings: ['Contact us'], blocks: [block('Contact us', 'heading')], fields: [field('email', 'someone@example.test', { type: 'email', required: true })], forms: 1, ...extra });
}

export function control(name: string, x: number, y: number, width: number, height: number, extra: Partial<RawControl> = {}): RawControl {
  return { name, tag: 'button', role: 'button', x, y, width, height, shown: true, inNav: false, inlineInText: false, ...extra };
}

export function layout(partial: Partial<RawLayout> = {}): RawLayout {
  return { url: 'http://127.0.0.1:9/', viewport: { width: 1280, height: 800 }, overflowPx: 0, overflowing: [], images: [], controls: [], texts: [], clipped: [], menuToggle: false, ...partial };
}
