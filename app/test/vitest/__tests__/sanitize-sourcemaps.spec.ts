import { describe, expect, it } from 'vitest'
import {
  decodeVLQ,
  encodeMappings,
  encodeVLQ,
  GENERATED_SOURCE,
  parseMappings,
  sanitizeSourceMap,
  type RawSourceMap,
} from 'app/build-tools/vite-plugin-sanitize-sourcemaps'

const isGenerated = (source: string) => source.includes('/.quasar/') || source.startsWith('.quasar/')

/** A segment spec: a full [genCol, srcIdx, origLine, origCol] or a bare [genCol]. */
type SegmentSpec = [number, number, number, number] | [number]

/** Builds a minimal valid map from sources and per-line segment specs. */
function buildMap(
  sources: string[],
  lines: Array<Array<SegmentSpec>>,
): RawSourceMap {
  const mappings = encodeMappings(
    lines.map((segments) =>
      segments.map(([generatedColumn, sourceIndex, originalLine, originalColumn]) => ({
        generatedColumn,
        sourceIndex,
        originalLine,
        originalColumn,
      })),
    ),
  )
  return {
    version: 3,
    sources,
    sourcesContent: sources.map((source) => `content of ${source}`),
    mappings,
  }
}

describe('VLQ codec', () => {
  it('round-trips values including negatives and large numbers', () => {
    const values = [0, 1, -1, 5, -5, 15, 16, 63, 1000, -1000, 1234567, -1234567]
    for (const value of values) {
      expect(decodeVLQ(encodeVLQ(value))).toEqual([value])
    }
  })

  it('encodes multiple fields into one segment string', () => {
    const fields = [12, 0, 4, -7, 3]
    const encoded = fields.map(encodeVLQ).join('')
    expect(decodeVLQ(encoded)).toEqual(fields)
  })
})

describe('parseMappings / encodeMappings', () => {
  it('round-trips mappings preserving empty lines and unbound segments', () => {
    // Hand-written mappings string: AAAA and UAAY on the first line, an empty
    // second line, and GCKE on the third. parseMappings/encodeMappings must
    // reproduce it byte-for-byte.
    const mappings = 'AAAA,UAAY;;GCKE'
    const parsed = parseMappings(mappings)
    expect(parsed).toHaveLength(3)
    expect(parsed[1]).toEqual([])
    expect(parsed[2][0]).toMatchObject({
      generatedColumn: 3,
      sourceIndex: 1,
      originalLine: 5,
      originalColumn: 14,
    })
    expect(encodeMappings(parsed)).toBe(mappings)
  })

  it('decodes cross-line delta accumulation following the source map spec', () => {
    // Hand-written mappings: the second line's original column (2) is a delta
    // on top of the previous segment's column (12), so the absolute value is
    // 14. Only the generated column resets at each line boundary.
    const parsed = parseMappings('AAAA,UAAY;;GCKE')
    expect(parsed).toHaveLength(3)
    expect(parsed[1]).toEqual([])
    expect(parsed[2][0]).toMatchObject({
      generatedColumn: 3,
      sourceIndex: 1,
      originalLine: 5,
      originalColumn: 14,
    })
    // Unbound (position-only) segments carry no source information.
    expect(parseMappings('I')[0][0]).toEqual({ generatedColumn: 4 })
  })
})

describe('sanitizeSourceMap', () => {
  it('returns the map untouched when no generated source is present', () => {
    const map = buildMap(['repo/a.ts', 'repo/b.ts'], [
      [[0, 0, 0, 0], [8, 1, 2, 3]],
    ])
    const result = sanitizeSourceMap(map, { isGeneratedSource: isGenerated })
    expect(result.generatedIndexes).toEqual([])
    expect(result.map).toBe(map)
  })

  it('removes generated source paths and contents while keeping repository mappings exact', () => {
    // Repository source (index 0) and generated source (index 1) share the
    // same minified output line, with adjacent columns.
    const sources = ['../../../src/App.vue', '../../../.quasar/prod-pwa/client-entry.js']
    const map = buildMap(sources, [
      [
        [0, 0, 11, 4],
        [20, 1, 0, 0],
        [35, 0, 12, 7],
      ],
    ])
    map.ignoreList = [0, 1]

    const { map: sanitized, generatedIndexes } = sanitizeSourceMap(map, {
      isGeneratedSource: isGenerated,
    })

    expect(generatedIndexes).toEqual([1])
    expect(sanitized).not.toBeNull()
    expect(sanitized.sources).toEqual(['../../../src/App.vue', GENERATED_SOURCE])
    expect(sanitized.sources.some((source) => source.includes('.quasar'))).toBe(false)
    // The synthetic source carries no embedded content.
    expect(sanitized.sourcesContent).toEqual(['content of ../../../src/App.vue', null])

    const lines = parseMappings(sanitized.mappings)
    const [repoFirst, generated, repoSecond] = lines[0]

    // Repository segments keep the exact same generated column and original
    // file/line/column, now at source index 0.
    expect(repoFirst).toMatchObject({
      generatedColumn: 0,
      sourceIndex: 0,
      originalLine: 11,
      originalColumn: 4,
    })
    expect(repoSecond).toMatchObject({
      generatedColumn: 35,
      sourceIndex: 0,
      originalLine: 12,
      originalColumn: 7,
    })
    // The generated segment is retargeted to the synthetic source, never to
    // the adjacent repository file.
    expect(generated).toMatchObject({
      generatedColumn: 20,
      sourceIndex: 1,
      originalLine: 0,
      originalColumn: 0,
    })
    expect(generated.nameIndex).toBeUndefined()

    // ignoreList entries for removed sources are dropped and indexes remapped.
    expect(sanitized.ignoreList).toEqual([0])
  })

  it('preserves the legacy x_google_ignoreList field name when used by the bundler', () => {
    const map = buildMap(['repo/a.ts', '.quasar/prod-pwa/app.js'], [
      [[0, 0, 0, 0], [10, 1, 0, 0]],
    ])
    delete map.ignoreList
    map.x_google_ignoreList = [0]

    const { map: sanitized } = sanitizeSourceMap(map, { isGeneratedSource: isGenerated })
    expect(sanitized).not.toBeNull()
    expect(sanitized.ignoreList).toBeUndefined()
    expect(sanitized.x_google_ignoreList).toEqual([0])
    expect(sanitized.sources).toEqual(['repo/a.ts', GENERATED_SOURCE])
  })

  it('returns null when every segment comes from generated modules', () => {
    const map = buildMap(['.quasar/prod-pwa/app.js'], [
      [[0, 0, 0, 0], [12, 0, 1, 0]],
    ])
    const result = sanitizeSourceMap(map, { isGeneratedSource: isGenerated })
    expect(result.map).toBeNull()
    expect(result.generatedIndexes).toEqual([0])
  })

  it('handles segments without source bindings', () => {
    const map = buildMap(['repo/a.ts', '.quasar/prod-pwa/app.js'], [
      [[5]],
      [[0, 0, 0, 0], [9, 1, 3, 4]],
    ])
    const { map: sanitized } = sanitizeSourceMap(map, {
      isGeneratedSource: isGenerated,
    })
    expect(sanitized).not.toBeNull()
    const lines = parseMappings(sanitized.mappings)
    expect(lines[0][0]).toEqual({ generatedColumn: 5 })
    expect(lines[1][1].sourceIndex).toBe(1)
    expect(sanitized.sources[1]).toBe(GENERATED_SOURCE)
  })

  it('collapses several generated modules into one synthetic source', () => {
    const map = buildMap(
      ['repo/a.ts', '.quasar/prod-pwa/app.js', '.quasar/prod-pwa/quasar-user-options.js'],
      [
        [
          [0, 0, 0, 0],
          [4, 1, 0, 0],
          [8, 2, 2, 0],
        ],
      ],
    )
    const { map: sanitized } = sanitizeSourceMap(map, {
      isGeneratedSource: isGenerated,
    })
    expect(sanitized.sources).toEqual(['repo/a.ts', GENERATED_SOURCE])
    const segments = parseMappings(sanitized.mappings)[0]
    expect(segments[1].sourceIndex).toBe(1)
    expect(segments[2].sourceIndex).toBe(1)
    expect(segments[0].sourceIndex).toBe(0)
  })

  it('leaves indexed section maps untouched', () => {
    const map = { version: 3 as const, sections: [{}], sources: [], mappings: '' }
    const result = sanitizeSourceMap(map)
    expect(result.map).toBe(map)
  })
})
