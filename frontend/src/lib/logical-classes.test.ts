import fs from 'fs'
import path from 'path'
import { expect, it } from 'vitest'

// Layouts mirror in right-to-left languages because spacing, borders, alignment
// and offsets use Tailwind's logical utilities (ms/me, ps/pe, border-s/e,
// text-start/end, start/end). This scan keeps physical ones from coming back.
// It reads every whitespace- or quote-delimited token of the source, so a
// class is found whatever literal it sits in (including a template literal
// spread over several lines), and ignores variant prefixes (`sm:ml-4`,
// `data-[inset]:pl-8`).
const PHYSICAL = [
  /^-?(scroll-)?[mp][lr]-(\d|\[|\(|px$|auto$)/, // ml-2, -mr-6, pl-px, mr-auto, pr-[3px], ml-(--gap)
  /^border-[lr](-|$)/,           // border-l, border-r-2, border-l-transparent
  /^rounded-([lr]|[tb][lr])(-|$)/,
  /^text-(left|right)$/,
  /^float-(left|right)$/,
  /^-?(left|right)-(\d|\[|\(|px$|auto$|full$)/, // left-2, -right-1.5, left-[3px], right-(--inset)
]

// Deliberately physical: centering with a matching translate, which does not
// depend on direction.
const ALLOWED = new Set(['left-[50%]'])

function utility(token: string): string {
  // Drop variant prefixes; a colon inside brackets belongs to the value.
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '[' || token[i] === '(') depth++
    else if (token[i] === ']' || token[i] === ')') depth--
    else if (token[i] === ':' && depth === 0) start = i + 1
  }
  return token.slice(start).replace(/^!/, '')
}

// Returns `line token` for every physical direction class in the source text.
function physicalClasses(source: string): string[] {
  const found: string[] = []
  source.split('\n').forEach((line, index) => {
    for (const token of line.split(/[\s"'`]+/)) {
      const name = utility(token)
      if (!ALLOWED.has(name) && PHYSICAL.some(pattern => pattern.test(name))) {
        found.push(`${index + 1} ${token}`)
      }
    }
  })
  return found
}

it('uses logical instead of physical direction utilities', () => {
  const srcDir = path.resolve(__dirname, '..')
  const files = (fs.readdirSync(srcDir, { recursive: true }) as string[]).filter(file =>
    /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith(path.join('lib', 'locales'))
  )

  const violations = files.flatMap(file =>
    physicalClasses(fs.readFileSync(path.join(srcDir, file), 'utf-8')).map(found => `${file}:${found}`)
  )

  expect(violations).toEqual([])
})

it.each([
  ['a quoted class', '<div className="flex ml-2" />', ['1 ml-2']],
  ['a variant-prefixed class', "cn('sm:pl-4', open && 'data-[inset]:pr-8')", ['1 sm:pl-4', '1 data-[inset]:pr-8']],
  ['a template literal spread over several lines', 'const cls = `\n  flex\n  text-left\n  ${wide ? "w-full" : ""}\n`', ['3 text-left']],
  ['a parenthesized arbitrary value', '<div className="ml-(--gap) -right-(--inset) md:pl-(--pad)" />', ['1 ml-(--gap)', '1 -right-(--inset)', '1 md:pl-(--pad)']],
  ['a bracketed arbitrary value', '<div className="pr-[3px] left-[12px]" />', ['1 pr-[3px]', '1 left-[12px]']],
])('flags %s', (_name, source, expected) => {
  expect(physicalClasses(source)).toEqual(expected)
})

it.each([
  ['logical utilities', '<div className="ms-2 pe-4 border-s text-start start-0 end-(--inset)" />'],
  ['direction-independent centering', '<div className="left-[50%] translate-x-[-50%]" />'],
  ['a locale code', "const locales = ['pl-PL', 'pt-BR']"],
  ['arithmetic and property access', 'const width = rect.right - rect.left - 2'],
])('accepts %s', (_name, source) => {
  expect(physicalClasses(source)).toEqual([])
})
