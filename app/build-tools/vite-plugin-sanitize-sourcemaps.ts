/**
 * Production source map sanitizer.
 *
 * The Quasar/Vite build generates startup modules under the `.quasar/`
 * directory (app.js, quasar-user-options.js, client-entry.js, ...). These
 * files exist only at build time, are not part of the repository and their
 * full contents are embedded into the emitted source maps through
 * `sourcesContent`. Publishing those maps would therefore leak both the
 * paths and the bodies of generated code.
 *
 * This plugin rewrites every emitted source map so that:
 *  - segments pointing at generated modules are retargeted to a single
 *    synthetic, path-less source (`<generated>`) with no embedded content,
 *    so querying generated code can never resolve to an adjacent repository
 *    file;
 *  - segments pointing at repository code keep pointing at the exact same
 *    file, line and column;
 *  - generated sources, their contents and ignore-list entries are removed;
 *  - chunks/asset stylesheets whose whole content is generated lose their
 *    map file and the `sourceMappingURL` reference is stripped, so every
 *    remaining map reference still resolves to an existing file.
 */
import type { Plugin } from 'vite'

export interface RawSourceMap {
  version: 3
  file?: string
  sourceRoot?: string
  sources: string[]
  sourcesContent?: (string | null)[]
  names?: string[]
  mappings: string
  /** Standard ignore-list field (Source Map v3). */
  ignoreList?: number[]
  /** Legacy field name used by some bundlers (e.g. Rolldown/Vite 8). */
  x_google_ignoreList?: number[]
  sections?: unknown[]
}

/** Name of the synthetic source standing in for every generated module. */
export const GENERATED_SOURCE = '<generated>'

export interface SanitizeOptions {
  /**
   * Returns true when a source entry references a build-time generated module
   * (i.e. code that is not part of the repository). Defaults to the Quasar
   * generated `.quasar/` directory.
   */
  isGeneratedSource?: (source: string) => boolean
}

interface Segment {
  generatedColumn: number
  sourceIndex?: number
  originalLine?: number
  originalColumn?: number
  nameIndex?: number
}

const VLQ_BASE_SHIFT = 5
const VLQ_BASE = 1 << VLQ_BASE_SHIFT
const VLQ_BASE_MASK = VLQ_BASE - 1
const VLQ_CONTINUATION_BIT = VLQ_BASE
const VLQ_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function toVLQSigned(value: number): number {
  if (value < 0) {
    return ((-value) << 1) | 1
  }
  return value << 1
}

function fromVLQSigned(value: number): number {
  const isNegative = (value & 1) === 1
  const shifted = value >> 1
  return isNegative ? -shifted : shifted
}

export function encodeVLQ(value: number): string {
  let vlq = toVLQSigned(value)
  let result = ''
  do {
    let digit = vlq & VLQ_BASE_MASK
    vlq >>>= VLQ_BASE_SHIFT
    if (vlq > 0) {
      digit |= VLQ_CONTINUATION_BIT
    }
    result += VLQ_CHARS[digit]
  } while (vlq > 0)
  return result
}

export function decodeVLQ(encoded: string): number[] {
  const values: number[] = []
  let shift = 0
  let value = 0
  for (const char of encoded) {
    const digit = VLQ_CHARS.indexOf(char)
    if (digit === -1) {
      throw new Error(`Invalid base64 VLQ character: ${char}`)
    }
    const continuation = (digit & VLQ_CONTINUATION_BIT) !== 0
    value |= (digit & VLQ_BASE_MASK) << shift
    if (continuation) {
      shift += VLQ_BASE_SHIFT
    } else {
      values.push(fromVLQSigned(value))
      shift = 0
      value = 0
    }
  }
  return values
}

/** Decodes the `mappings` string into per-line segments. */
export function parseMappings(mappings: string): Segment[][] {
  const lines: Segment[][] = []
  // Only the generated column resets on every line; source index, original
  // line/column and name index are deltas carried across the whole mapping.
  let sourceIndex = 0
  let originalLine = 0
  let originalColumn = 0
  let nameIndex = 0

  for (const line of mappings.split(';')) {
    const segments: Segment[] = []
    let generatedColumn = 0
    if (line.length > 0) {
      for (const encodedSegment of line.split(',')) {
        if (encodedSegment.length === 0) {
          continue
        }
        const fields = decodeVLQ(encodedSegment)
        generatedColumn += fields[0]
        const segment: Segment = { generatedColumn }
        if (fields.length >= 4) {
          sourceIndex += fields[1]
          originalLine += fields[2]
          originalColumn += fields[3]
          segment.sourceIndex = sourceIndex
          segment.originalLine = originalLine
          segment.originalColumn = originalColumn
          if (fields.length >= 5) {
            nameIndex += fields[4]
            segment.nameIndex = nameIndex
          }
        }
        segments.push(segment)
      }
    }
    lines.push(segments)
  }
  return lines
}

/** Re-encodes parsed segments back into a source map `mappings` string. */
export function encodeMappings(lines: Segment[][]): string {
  // Only the generated column resets on every line; the other accumulators
  // are deltas carried across the whole mapping, matching parseMappings.
  let previousSourceIndex = 0
  let previousOriginalLine = 0
  let previousOriginalColumn = 0
  let previousNameIndex = 0

  return lines
    .map((segments) => {
      let previousGeneratedColumn = 0

      return segments
        .map((segment) => {
          let encoded = encodeVLQ(segment.generatedColumn - previousGeneratedColumn)
          previousGeneratedColumn = segment.generatedColumn

          if (segment.sourceIndex !== undefined && segment.originalLine !== undefined
            && segment.originalColumn !== undefined) {
            encoded += encodeVLQ(segment.sourceIndex - previousSourceIndex)
            previousSourceIndex = segment.sourceIndex

            encoded += encodeVLQ(segment.originalLine - previousOriginalLine)
            previousOriginalLine = segment.originalLine

            encoded += encodeVLQ(segment.originalColumn - previousOriginalColumn)
            previousOriginalColumn = segment.originalColumn

            if (segment.nameIndex !== undefined) {
              encoded += encodeVLQ(segment.nameIndex - previousNameIndex)
              previousNameIndex = segment.nameIndex
            }
          }
          return encoded
        })
        .join(',')
    })
    .join(';')
}

export interface SanitizeResult {
  /** Rewritten map, or null when every segment came from generated code. */
  map: RawSourceMap | null
  /** Indexes of sources that were detected as generated. */
  generatedIndexes: number[]
}

const defaultIsGeneratedSource = (source: string): boolean => source.includes('/.quasar/')
  || source.startsWith('.quasar/')

/**
 * Rewrites a source map removing every reference (path and content) to
 * build-time generated modules while preserving repository mappings
 * byte-for-byte.
 */
export function sanitizeSourceMap(
  map: RawSourceMap,
  options: SanitizeOptions = {},
): SanitizeResult {
  // Indexed section maps are not emitted by the Vite pipeline; leave them
  // untouched rather than guessing their structure.
  if (Array.isArray(map.sections) && map.sections.length > 0) {
    return { map, generatedIndexes: [] }
  }

  const isGeneratedSource = options.isGeneratedSource ?? defaultIsGeneratedSource
  const generatedIndexes = map.sources
    .map((source, index) => (isGeneratedSource(source) ? index : -1))
    .filter((index) => index !== -1)

  if (generatedIndexes.length === 0) {
    return { map, generatedIndexes: [] }
  }

  const generatedSet = new Set(generatedIndexes)
  const parsedLines = parseMappings(map.mappings)

  // Build the new source table. Repository sources keep their identity while
  // all generated modules collapse into one synthetic, path-less source.
  const oldToNewIndex = new Map<number, number>()
  const sources: string[] = []
  const sourcesContent: (string | null)[] = []
  map.sources.forEach((source, index) => {
    if (generatedSet.has(index)) {
      return
    }
    oldToNewIndex.set(index, sources.length)
    sources.push(source)
    sourcesContent.push(map.sourcesContent?.[index] ?? null)
  })
  const generatedTargetIndex = sources.length
  sources.push(GENERATED_SOURCE)
  sourcesContent.push(null)

  let hasRepositorySegment = false
  const rewrittenLines = parsedLines.map((segments) => segments.map((segment) => {
    if (segment.sourceIndex === undefined || !generatedSet.has(segment.sourceIndex)) {
      if (segment.sourceIndex !== undefined) {
        hasRepositorySegment = true
        return { ...segment, sourceIndex: oldToNewIndex.get(segment.sourceIndex) }
      }
      return { ...segment }
    }
    // Generated code: retarget to the synthetic source, keeping the original
    // position as an opaque 0:0 marker. It can never resolve to a repository
    // file because `<generated>` carries no path or content.
    return {
      generatedColumn: segment.generatedColumn,
      sourceIndex: generatedTargetIndex,
      originalLine: 0,
      originalColumn: 0,
      nameIndex: undefined,
    }
  }))

  if (!hasRepositorySegment) {
    return { map: null, generatedIndexes }
  }

  const sanitized: RawSourceMap = {
    version: 3,
    mappings: encodeMappings(rewrittenLines),
    sources,
    sourcesContent,
  }
  if (map.file !== undefined) {
    sanitized.file = map.file
  }
  if (map.sourceRoot !== undefined) {
    sanitized.sourceRoot = map.sourceRoot
  }
  if (map.names !== undefined) {
    sanitized.names = map.names
  }

  // Bundlers use either the standard `ignoreList` field or the legacy
  // `x_google_ignoreList` name; preserve whichever was present, remapping the
  // source indexes after the generated entries were removed.
  const rawIgnoreList = map.ignoreList ?? map.x_google_ignoreList
  if (rawIgnoreList !== undefined) {
    const remapped = rawIgnoreList
      .filter((index) => !generatedSet.has(index))
      .map((index) => oldToNewIndex.get(index))
      .filter((index): index is number => index !== undefined)
    if (map.ignoreList !== undefined) {
      sanitized.ignoreList = remapped
    } else {
      sanitized.x_google_ignoreList = remapped
    }
  }

  return { map: sanitized, generatedIndexes }
}

const SOURCE_MAPPING_URL_RE = /\n?\/\/[#@]\s*sourceMappingURL=\s*[^\s]*\s*$/
const CSS_SOURCE_MAPPING_URL_RE = /\n?\/\*[#@]\s*sourceMappingURL=\s*[^*]*\*\/\s*$/

function stripSourceMappingUrl(code: string): string {
  return code
    .replace(SOURCE_MAPPING_URL_RE, '')
    .replace(CSS_SOURCE_MAPPING_URL_RE, '')
}

export function vitePluginSanitizeSourceMaps(options: SanitizeOptions = {}): Plugin {
  return {
    name: 'vite-plugin-sanitize-sourcemaps',
    apply: 'build',
    generateBundle(_outputOptions, bundle) {
      const rewriteMap = (parsed: RawSourceMap): RawSourceMap | null =>
        sanitizeSourceMap(parsed, options).map

      // Sanitize the source maps attached to emitted chunks first, keeping
      // each map in sync with its companion code.
      for (const [, output] of Object.entries(bundle)) {
        if (output.type !== 'chunk' || !output.map) {
          continue
        }
        const rawMap = output.map as unknown as RawSourceMap
        if (!Array.isArray(rawMap.sources) || typeof rawMap.mappings !== 'string') {
          this.warn(`Skipping chunk with an unsupported source map shape`)
          continue
        }
        const map = rewriteMap(rawMap)
        if (map === null) {
          output.code = stripSourceMappingUrl(output.code)
          output.map = null
        } else {
          output.map = map as never
        }
      }
      // Then handle standalone map assets (including stylesheet maps).
      for (const [fileName, output] of Object.entries(bundle)) {
        if (!fileName.endsWith('.map') || output.type !== 'asset') {
          continue
        }
        const rawMap = typeof output.source === 'string'
          ? output.source
          : output.source instanceof Uint8Array
            ? new TextDecoder().decode(output.source)
            : null
        if (!rawMap) {
          continue
        }

        let parsed: RawSourceMap
        try {
          parsed = JSON.parse(rawMap)
        } catch {
          this.warn(`Skipping malformed source map: ${fileName}`)
          continue
        }

        const map = rewriteMap(parsed)
        if (map === null) {
          delete bundle[fileName]
          const companionName = fileName.slice(0, -'.map'.length)
          const companion = bundle[companionName]
          if (companion?.type === 'chunk') {
            companion.code = stripSourceMappingUrl(companion.code)
            companion.map = null
          } else if (companion?.type === 'asset' && typeof companion.source === 'string') {
            companion.source = stripSourceMappingUrl(companion.source)
          }
        } else {
          output.source = JSON.stringify(map)
        }
      }
    },
  }
}
