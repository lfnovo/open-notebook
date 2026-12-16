import fs from 'fs'
import path from 'path'
import { expect, it } from 'vitest'

// Layouts mirror in right-to-left languages because spacing, borders, alignment
// and offsets use Tailwind's logical utilities (ms/me, ps/pe, border-s/e,
// text-start/end, start/end). This scan keeps physical ones from coming back.
// It reads every string literal in the source, whatever line it is on, and
// ignores variant prefixes (`sm:ml-4`, `data-[inset]:pl-8`).
const PHYSICAL = [
  /^-?(scroll-)?[mp][lr]-(\d|\[|px$|auto$)/, // ml-2, -mr-6, pl-px, mr-auto, pr-[3px]
  /^border-[lr](-|$)/,           // border-l, border-r-2, border-l-transparent
  /^rounded-([lr]|[tb][lr])(-|$)/,
  /^text-(left|right)$/,
  /^float-(left|right)$/,
  /^-?(left|right)-(\d|\[|px$|auto$|full$)/, // left-2, -right-1.5, left-[3px]
]

// Deliberately physical: centering with a matching translate, which does not
// depend on direction.
const ALLOWED = new Set(['left-[50%]'])

function utility(token: string): string {
  // Drop variant prefixes; a colon inside brackets belongs to the value.
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '[') depth++
    else if (token[i] === ']') depth--
    else if (token[i] === ':' && depth === 0) start = i + 1
  }
  return token.slice(start).replace(/^!/, '')
}

it('uses logical instead of physical direction utilities', () => {
  const srcDir = path.resolve(__dirname, '..')
  const files = (fs.readdirSync(srcDir, { recursive: true }) as string[]).filter(file =>
    /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.startsWith(path.join('lib', 'locales'))
  )

  const violations: string[] = []
  for (const file of files) {
    const lines = fs.readFileSync(path.join(srcDir, file), 'utf-8').split('\n')
    lines.forEach((line, index) => {
      for (const literal of line.matchAll(/(["'`])((?:(?!\1).)*)\1/g)) {
        for (const token of literal[2].split(/\s+/)) {
          const name = utility(token)
          if (!ALLOWED.has(name) && PHYSICAL.some(pattern => pattern.test(name))) {
            violations.push(`${file}:${index + 1} ${token}`)
          }
        }
      }
    })
  }

  expect(violations).toEqual([])
})
