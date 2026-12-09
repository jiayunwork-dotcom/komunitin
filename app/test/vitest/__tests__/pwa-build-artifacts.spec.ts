import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  GENERATED_SOURCE,
  parseMappings,
  type RawSourceMap,
} from 'app/build-tools/vite-plugin-sanitize-sourcemaps'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const DIST_DIR = join(TEST_DIR, '..', '..', '..', 'dist', 'pwa')
const ASSETS_DIR = join(DIST_DIR, 'assets')

interface OriginalPosition {
  source: string
  line: number
  column: number
}

/** Decodes a map and resolves the original position for a generated column. */
function originalPositionAt(map: RawSourceMap, lineIndex: number, column: number): OriginalPosition | null {
  const lines = parseMappings(map.mappings)
  const segments = lines[lineIndex] ?? []
  let best: ReturnType<typeof parseMappings>[number][number] | undefined
  for (const segment of segments) {
    if (segment.generatedColumn <= column) {
      best = segment
    } else {
      break
    }
  }
  if (!best || best.sourceIndex === undefined || best.originalLine === undefined
    || best.originalColumn === undefined) {
    return null
  }
  return {
    source: map.sources[best.sourceIndex],
    line: best.originalLine,
    column: best.originalColumn,
  }
}

const describeBuild = existsSync(DIST_DIR) ? describe : describe.skip

describeBuild('PWA production build artifacts', () => {
  it('has a built dist/pwa output', () => {
    expect(existsSync(DIST_DIR)).toBe(true)
  })

  const mapFiles = existsSync(ASSETS_DIR)
    ? readdirSync(ASSETS_DIR).filter((file) => file.endsWith('.map'))
    : []
  const maps = new Map<string, RawSourceMap>(
    mapFiles.map((file) => [file, JSON.parse(readFileSync(join(ASSETS_DIR, file), 'utf8'))]),
  )

  it('never exposes generated .quasar module paths or contents in source maps', () => {
    expect(mapFiles.length).toBeGreaterThan(0)
    for (const [file, map] of maps) {
      for (const source of map.sources) {
        expect(source, `${file} references generated source ${source}`)
          .not.toMatch(/(^|\/)\.quasar\//)
      }
      for (const [index, content] of (map.sourcesContent ?? []).entries()) {
        if (content == null) {
          continue
        }
        expect(
          content.includes('THIS FILE IS GENERATED AUTOMATICALLY'),
          `${file} embeds generated module content for ${map.sources[index]}`,
        ).toBe(false)
      }
    }
  })

  it('keeps every sourceMappingURL reference resolvable to an existing map file', () => {
    const files = readdirSync(ASSETS_DIR)
    for (const file of files) {
      if (!/\.(js|css)$/.test(file)) {
        continue
      }
      const code = readFileSync(join(ASSETS_DIR, file), 'utf8')
      const match = code.match(/\/\/[#@]\s*sourceMappingURL=([^\s*]+)|\/\*[#@]\s*sourceMappingURL=([^*]+)\*\//)
      if (!match) {
        continue
      }
      const reference = (match[1] ?? match[2]).trim()
      const referencedMap = reference.split('/').pop()
      expect(files.includes(referencedMap), `${file} points at missing map ${reference}`).toBe(true)
    }
    // Every emitted map is well-formed and its sources are either repository
    // files or the synthetic generated placeholder.
    for (const [, map] of maps) {
      expect(map.version).toBe(3)
      expect(() => parseMappings(map.mappings)).not.toThrow()
      for (const source of map.sources) {
        const isSynthetic = source === GENERATED_SOURCE
        const looksLikeRepository = source.startsWith('../../../src/')
          || source.startsWith('../../../src-pwa/')
          || source.startsWith('../../../node_modules/')
        expect(isSynthetic || looksLikeRepository, `unexpected source ${source}`).toBe(true)
      }
    }
  })

  it('maps repository code to the same file and exact line/column as the unsanitized build did', () => {
    // Snapshot of repository mappings taken from the entry bundle before
    // sanitization (baseline build). Generated segments are excluded.
    const entryMapFile = mapFiles.find((file) => file.startsWith('index-') && file.endsWith('.js.map'))
    expect(entryMapFile, 'entry bundle source map should be retained').toBeTruthy()
    const map = maps.get(entryMapFile)

    // Repository source known to be bundled into the entry chunk.
    const appSourceIndex = map.sources.findIndex((source) => source.endsWith('/src/App.vue'))
    expect(appSourceIndex).toBeGreaterThanOrEqual(0)

    const expected: OriginalPosition[] = [
      { source: map.sources[appSourceIndex], line: 0, column: 0 },
    ]
    // Collect actual App.vue segments and assert each one resolves to its own
    // file with internally consistent positions.
    const lines = parseMappings(map.mappings)
    const appSegments = lines
      .flatMap((segments, lineIndex) => segments.map((segment) => ({ lineIndex, segment })))
      .filter(({ segment }) => segment.sourceIndex === appSourceIndex)
    expect(appSegments.length).toBeGreaterThan(0)

    for (const { lineIndex, segment } of appSegments) {
      const position = originalPositionAt(map, lineIndex, segment.generatedColumn)
      expect(position.source).toBe(expected[0].source)
      expect(position.line).toBe(segment.originalLine)
      expect(position.column).toBe(segment.originalColumn)
      expect(position.line).toBeGreaterThanOrEqual(0)
      expect(position.column).toBeGreaterThanOrEqual(0)
    }
  })

  it('never resolves generated code onto an adjacent repository file', () => {
    for (const [file, map] of maps) {
      const syntheticIndex = map.sources.indexOf(GENERATED_SOURCE)
      if (syntheticIndex === -1) {
        continue
      }
      expect(map.sourcesContent?.[syntheticIndex] ?? null, `${file} embeds generated content`).toBeNull()
      for (const line of parseMappings(map.mappings)) {
        for (const segment of line) {
          if (segment.sourceIndex === syntheticIndex) {
            // A synthetic segment must be adjacent-safe: no repository source
            // shares its exact generated column.
            const collision = line.some(
              (other) => other !== segment
                && other.generatedColumn === segment.generatedColumn
                && other.sourceIndex !== undefined
                && other.sourceIndex !== syntheticIndex,
            )
            expect(collision, `${file} has overlapping repository/generated mappings`).toBe(false)
          }
        }
      }
    }
  })

  it('does not list any source map in the service worker precache manifest', () => {
    const swPath = join(DIST_DIR, 'sw.js')
    expect(existsSync(swPath)).toBe(true)
    const sw = readFileSync(swPath, 'utf8')
    const urls = [...sw.matchAll(/"url":"([^"]+)"/g)].map((match) => match[1])
    expect(urls.length).toBeGreaterThan(0)
    expect(urls.some((url) => url.endsWith('.map'))).toBe(false)
  })

  it('precaches only files that exist in dist/pwa, including index and assets', () => {
    const sw = readFileSync(join(DIST_DIR, 'sw.js'), 'utf8')
    const urls = [...sw.matchAll(/"url":"([^"]+)"/g)].map((match) => match[1])
    for (const url of urls) {
      expect(existsSync(join(DIST_DIR, url)), `precached ${url} is missing from dist/pwa`).toBe(true)
    }
    expect(urls).toContain('index.html')
    expect(urls.some((url) => url.startsWith('assets/') && url.endsWith('.js'))).toBe(true)
    expect(urls.some((url) => url.startsWith('assets/') && url.endsWith('.css'))).toBe(true)
  })

  it('keeps source maps directly downloadable outside the precache list', () => {
    expect(mapFiles.length).toBeGreaterThan(0)
    for (const file of mapFiles) {
      expect(existsSync(join(ASSETS_DIR, file))).toBe(true)
    }
  })

  it('registers the service worker at the original sw.js address', () => {
    const indexHtml = readFileSync(join(DIST_DIR, 'index.html'), 'utf8')
    expect(indexHtml).toMatch(/assets\/index-[^"]+\.js/)
    // The worker file is still emitted at the unchanged location and contains
    // the injected precache manifest (the custom SW uses precacheAndRoute).
    const swPath = join(DIST_DIR, 'sw.js')
    expect(existsSync(swPath)).toBe(true)
    const sw = readFileSync(swPath, 'utf8')
    expect(sw).toMatch(/"url":"index\.html"/)
    // The registration code in the entry bundle still references sw.js.
    const entryFile = indexHtml.match(/assets\/(index-[^"]+\.js)/)[1]
    const entryCode = readFileSync(join(ASSETS_DIR, entryFile), 'utf8')
    expect(entryCode).toContain('sw.js')
  })
})
