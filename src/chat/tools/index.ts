// Tools for chat with tools. This file is the entry point (agent.ts and the UI import only this).
// For the structure and how to add a tool, see registry.ts.

export { createTools } from './registry';
export { isUnavailable, type ToolContext, type ToolErrorInfo, type ToolErrorKind, type ToolTrace } from './types';
export { classifyToolError, httpError, ToolFetchError, ToolRefusal, toolErrorForModel } from './errors';
export { searchDuckDuckGo, searchWikipedia, wikipediaSummary, wikiLang, type SearchHit } from './search';
export { evaluateMath } from './calculate';
export { dateTime } from './date-time';
export { convertCurrency } from './currency';
export { readUrl } from './read-url';
export { githubSearch } from './github';
export { weather } from './weather';
export { cryptoPrice } from './crypto';
export { flopStatus } from './flop-status';
export { plainText } from './text';
export { userUrls } from '../links';
