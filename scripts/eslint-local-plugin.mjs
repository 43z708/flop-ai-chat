// Project-specific ESLint rules (no extra dependency). Used by eslint.config.mjs and tested in eslint-rules.test.mjs.
//   local/disable-needs-reason  every suppression names its rules and gives a reason; configuration comments are errors
//   local/layers                direction of imports between src/ layers, including dynamic import() and re-exports
// These rules are a net for carelessness. A file can switch ESLint rules off from inside (for example a leading
// `/* eslint-disable */`), so scripts/check-suppressions.mjs repeats the comment checks without using ESLint.
// The boundary that really holds is the CSP in public/_headers and human review (docs/conventions.md, "What lint cannot do").

// Same pattern ESLint itself uses to recognise directive comments (lib/linter/linter.js). Longest alternatives first:
// `eslint-disable` must not swallow `eslint-disable-next-line`.
export const DIRECTIVE =
  /^(eslint-disable-next-line|eslint-disable-line|eslint-disable|eslint-enable|eslint-env|eslint|exported|globals?)(?=\s|$)/u;

/** Classify one comment. Returns undefined for an ordinary comment. */
export function classifyComment(comment) {
  const m = DIRECTIVE.exec(comment.value.trim());
  if (!m) return undefined;
  const kind = m[1];
  const isBlock = comment.type === 'Block';
  // `eslint`, `global(s)`, `exported` and `eslint-env` only act in block comments; a line comment is just text.
  if (['eslint', 'eslint-env', 'global', 'globals', 'exported'].includes(kind)) {
    return isBlock ? { kind: 'config', directive: kind } : undefined;
  }
  if (kind === 'eslint-enable') return { kind: 'enable', directive: kind };
  const rest = comment.value.trim().slice(kind.length);
  const [rules, ...reason] = rest.split(/\s--(?:\s|$)/);
  return { kind: 'disable', directive: kind, rules: rules.trim(), reason: reason.join(' -- ').trim() };
}

const disableNeedsReason = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      config:
        'Do not change ESLint settings from a comment (`/* {{directive}} ... */`). Change eslint.config.mjs in a reviewed commit.',
      noRules: 'eslint-disable must name the rules: `// eslint-disable-next-line rule -- why`.',
      noReason: 'eslint-disable needs a reason: `// eslint-disable-next-line rule -- why`.',
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const c = classifyComment(comment);
          if (!c) continue;
          if (c.kind === 'config')
            context.report({ loc: comment.loc, messageId: 'config', data: { directive: c.directive } });
          else if (c.kind === 'disable' && !c.rules) context.report({ loc: comment.loc, messageId: 'noRules' });
          else if (c.kind === 'disable' && !c.reason) context.report({ loc: comment.loc, messageId: 'noReason' });
        }
      },
    };
  },
};

/**
 * Options: { banned: [{ pattern: string (RegExp source), message: string, typeOnlyOk?: boolean }] }
 * `pattern` is tested against the import specifier. Type-only imports pass when `typeOnlyOk` is set.
 */
const layers = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: {
          name: { type: 'string' },
          banned: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                pattern: { type: 'string' },
                message: { type: 'string' },
                typeOnlyOk: { type: 'boolean' },
              },
              required: ['pattern', 'message'],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: { banned: '{{layer}}: {{message}} (importing "{{source}}")' },
  },
  create(context) {
    const { name = 'layer', banned = [] } = context.options[0] ?? {};
    const rules = banned.map((b) => ({ ...b, re: new RegExp(b.pattern, 'u') }));
    const check = (node, source, typeOnly) => {
      if (typeof source !== 'string') return;
      for (const b of rules) {
        if (b.re.test(source) && !(typeOnly && b.typeOnlyOk)) {
          context.report({ node, messageId: 'banned', data: { layer: name, message: b.message, source } });
        }
      }
    };
    const allSpecifiersAreTypes = (node) =>
      node.importKind === 'type' ||
      (node.specifiers?.length > 0 && node.specifiers.every((s) => s.importKind === 'type'));
    return {
      ImportDeclaration: (node) => check(node, node.source.value, allSpecifiersAreTypes(node)),
      ExportNamedDeclaration: (node) => node.source && check(node, node.source.value, node.exportKind === 'type'),
      ExportAllDeclaration: (node) => check(node, node.source.value, node.exportKind === 'type'),
      // `import('./x')` is always a value import, even when only a type is used from it
      ImportExpression: (node) =>
        node.source.type === 'Literal' ? check(node, node.source.value, false) : check(node, '<dynamic>', false),
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          node.callee.name === 'require' &&
          node.arguments[0]?.type === 'Literal'
        )
          check(node, node.arguments[0].value, false);
      },
    };
  },
};

export default { rules: { 'disable-needs-reason': disableNeedsReason, layers } };
