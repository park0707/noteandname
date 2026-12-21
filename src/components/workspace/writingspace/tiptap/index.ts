export {
  normalizeLegacyHtmlForTiptap,
  sanitizeAndNormalizeEditorHtml,
  extractLeftMarginPxFromStyle,
} from './legacyHtmlNormalizer';
export { Indent } from './indentExtension';
export type { IndentOptions } from './indentExtension';
export {
  createEditorExtensions,
  createTiptapEditorProps,
} from './createEditorExtensions';
export type { CreateEditorExtensionsOptions } from './createEditorExtensions';
export {
  SearchHighlightExtension,
  searchHighlightPluginKey,
  findSearchMatchesInDoc,
  getSearchHighlightState,
  setSearchHighlight,
  clearSearchHighlight,
  replaceSearchMatchInEditor,
  replaceAllSearchMatchesInEditor,
  scrollSearchMatchIntoView,
} from './searchHighlightExtension';
export type {
  SearchMatchRange,
  SearchHighlightPluginState,
} from './searchHighlightExtension';
export {
  EntityHighlightExtension,
  entityHighlightPluginKey,
  buildEntityDecorations,
  setEntityHighlightConfig,
  isValidKoreanTokenBoundary,
} from './entityHighlightExtension';
export type {
  EntityDictionaryEntry,
  EntityHighlightPluginState,
} from './entityHighlightExtension';
export {
  StoredMarkCaretExtension,
  storedMarkCaretPluginKey,
} from './storedMarkCaretExtension';
