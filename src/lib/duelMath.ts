/**
 * Weight Duel's rules, shared verbatim with the API. The nudge someone sees
 * while typing a target, and the rule the server enforces when they save it,
 * are therefore the same code. Both modules are import-free (bar each other),
 * so they bundle for Hermes and the browser exactly as they do for node.
 */
export * from '../../api/_lib/duel-math';
export * from '../../api/_lib/duel-insights';
