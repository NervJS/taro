import assert from 'node:assert/strict'

// Keep the symptoms separate from the answer key in CLI output.
const cases = [
  {
    id: 'watch-assets',
    symptom: 'Weapp builds initially. Editing only theme.json or a tab icon twice leaves the old asset with both Webpack 5 and Rspack.',
    causes: ['CSS extraction drops the URL', 'Copied assets lack absolute source watch dependencies', 'The runtime skips a diff'],
    revision: 'b2276e889f',
    source: ['packages/taro-runner-utils/src/bundler/miniPlugin.ts'],
    cause: 2,
    test: ['tests/__tests__/add-chunk-pages-watch.spec.ts', 'packages/taro-rspack-runner/tests/mini-e2e.spec.ts']
  },
  {
    id: 'native-entry',
    symptom: 'Webpack 5 native component output lacks a runtime dependency only when a common chunk comes before the entry.',
    causes: ['Chunk traversal stops at the common chunk', 'A side-effect import is tree-shaken', 'A runtime alias is missing'],
    revision: 'b2a2ecf3c0',
    source: ['packages/taro-webpack5-runner/src/plugins/MiniPlugin.ts', 'packages/taro-webpack5-runner/src/utils/webpack.ts'],
    cause: 1,
    test: ['packages/taro-webpack5-runner/tests/mini-plugin-common-chunks.spec.ts']
  },
  {
    id: 'mini-styles',
    issue: 18380,
    symptom: 'A Vite mini program rewrites HTML selectors even without the HTML plugin. Explicit opt-out must survive plugin registration.',
    causes: ['CSS modules rename tags', 'The page imports the wrong file', 'The mini preset enables the transform by default'],
    revision: 'd7b98be486',
    source: ['packages/taro-vite-runner/src/defaultConfig/defaultConfig.mini.ts'],
    cause: 3,
    test: ['packages/taro-vite-runner/tests/mini/postcss.spec.ts']
  },
  {
    id: 'hot-context',
    symptom: 'After an H5 hot update re-executes the React adapter module, previously initialized page context is lost.',
    causes: ['The router pops the page', 'The module recreates singleton state on hot reload', 'The plugin changes the React alias'],
    revision: 'ddfeba214b',
    source: ['packages/taro-framework-react/src/runtime/react-meta.ts'],
    cause: 2,
    test: ['tests/__tests__/react-meta-isolation.spec.ts']
  },
  {
    id: 'empty-tokens',
    symptom: 'Spreading an empty array into classList.add or remove changes a node whose class includes the literal token undefined.',
    causes: ['A missing first token is processed as a value', 'Whitespace splitting fails', 'A parent element is updated'],
    revision: '2639a8e56a',
    source: ['packages/taro-runtime/src/dom/class-list.ts'],
    cause: 1,
    test: ['packages/taro-runtime/tests/class.spec.ts']
  },
  {
    id: 'existing-token',
    symptom: 'Replacing the first of three CSS classes with the last one leaves two copies of the same token.',
    causes: ['DOM hydration appends a class', 'The renderer replays the event', 'Replacement splices without preserving uniqueness'],
    revision: 'f07a2b0500',
    source: ['packages/taro-runtime/src/dom/class-list.ts'],
    cause: 3,
    test: ['packages/taro-runtime/tests/class.spec.ts']
  }
]

// Only the legacy questions/scorecard retain the two unmerged runner examples.
// Fixed trials and current recommendations require revisions in project history.
export const replayCases = [
  ...cases.filter(item => !['watch-assets', 'native-entry'].includes(item.id)),
  {
    id: 'alipay-text',
    issue: 19756,
    symptom: 'Setting textContent on an element during Alipay mini program launch can overflow the call stack.',
    causes: ['The event queue never drains', 'The renderer resends the same patch', 'The parent accessor dispatches back into the element setter'],
    revision: 'fd7b3569a1',
    source: ['packages/taro-runtime/src/dom/element.ts'],
    cause: 3,
    test: ['packages/taro-runtime/tests/dom.spec.ts']
  },
  {
    id: 'multi-query',
    issue: 18255,
    symptom: 'In H5 multi-page mode a navigation target with search "?key=1" opens with two question marks.',
    causes: ['URL assembly adds a second delimiter', 'The history listener runs twice', 'The hash parser decodes twice'],
    revision: 'd101ac2aec',
    source: ['packages/taro-router/src/history.ts'],
    cause: 1,
    test: ['packages/taro-router/__tests__/multi-history-test.ts']
  },
  {
    id: 'windows-component',
    issue: 15007,
    symptom: 'On Windows a mini program built with a dependency component has a backslash in the generated usingComponents reference.',
    causes: ['The dependency has no manifest', 'An OS path separator enters a platform resource path', 'The chunk is emitted under the wrong name'],
    revision: 'b138cc2d84',
    source: ['packages/taro-runner-utils/src/bundler/miniPlugin.ts', 'packages/taro-webpack5-runner/src/plugins/HarmonyPlugin.ts'],
    cause: 2,
    test: ['tests/__tests__/using-components-npm-path.spec.ts']
  },
  {
    id: 'toast-layer',
    issue: 18065,
    symptom: 'During the H5 fade animation, a toast with a high z-index appears behind page content.',
    causes: ['Its container creates a stacking context', 'The timer fires before insertion', 'The mask consumes a touch event'],
    revision: '7aa3d0c9d4',
    source: ['packages/taro-h5/src/api/ui/interaction/toast.ts'],
    cause: 1,
    test: ['packages/taro-h5/__tests__/ui/interaction/toast.test.ts']
  },
  {
    id: 'vite-filter',
    symptom: 'A Vite compile include or exclude rule with a global RegExp gives alternating results for repeated checks of the same TSX file.',
    causes: ['The filter reuses the previous match position', 'The glob resolver changes its base directory', 'The include rule runs before the exclude rule'],
    revision: '251d8fcd2d',
    source: ['packages/taro-vite-runner/src/utils/createFilter.ts'],
    cause: 1,
    test: ['packages/taro-vite-runner/tests/utils/createFilter.spec.ts']
  },
  {
    id: 'node-contains',
    symptom: 'A mini program node reports that it does not contain itself and can match an unrelated node with a colliding ID.',
    causes: ['The renderer drops detached nodes', 'The check relies on descendant IDs and skips the node itself', 'Cloning reuses a parent pointer'],
    revision: '0922dacce0',
    source: ['packages/taro-runtime/src/dom-external/node.ts'],
    cause: 2,
    test: ['packages/taro-runtime/tests/contains.spec.ts']
  },
  {
    id: 'calendar-time',
    symptom: 'On H5, addPhoneCalendar exports an event near 1970 when startTime is a current Unix timestamp in seconds.',
    causes: ['The export drops the time zone offset', 'The calendar library truncates the year', 'The adapter passes seconds to a millisecond date constructor'],
    revision: '6b097905af',
    source: ['packages/taro-h5/src/api/device/calendar.ts'],
    cause: 3,
    test: ['packages/taro-h5/__tests__/device/calendar.test.ts']
  },
  {
    id: 'video-context',
    symptom: 'On H5, createVideoContext finds a video with ID clip but fails for clip:1 on the same page.',
    causes: ['The ID is inserted directly into a CSS selector', 'The page context is cleared before lookup', 'The media element has no playback source'],
    revision: 'ec4ab4ea4d',
    source: ['packages/taro-h5/src/api/media/video/index.ts'],
    cause: 1,
    test: ['packages/taro-h5/__tests__/media/video-context.test.ts']
  }
]

export function questions () {
  return cases.map(({ id, symptom, causes }) => ({ id, symptom, causes }))
}

type Answer = { id: string, source?: string, cause?: number, test?: string }

export function evaluate (answers: Answer[], pool = cases) {
  assert.ok(Array.isArray(answers), 'Expected an array of answers')
  const submitted = new Map<string, Answer>()
  for (const answer of answers) {
    assert.ok(pool.some(item => item.id === answer?.id) && !submitted.has(answer.id), 'Unknown or repeated case')
    submitted.set(answer.id, answer)
  }
  const results = pool.map(({ id, revision, source, cause, test }) => {
    const answer = submitted.get(id)
    const correct = {
      source: answer?.source !== undefined && source.includes(answer.source),
      cause: cause === answer?.cause,
      test: answer?.test !== undefined && test.includes(answer.test)
    }
    return { id, revision, answered: !!answer, correct, passed: Object.values(correct).every(Boolean) }
  })
  return { total: pool.length, answered: submitted.size, passed: results.filter(item => item.passed).length, results }
}
