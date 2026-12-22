const fs = require('fs')
const { parse } = require('@typescript-eslint/parser')
const KEEP = /^\s*(eslint-|@ts-|global\s)|^\/\s*<reference/
for (const file of process.argv.slice(2)) {
  let src = fs.readFileSync(file, 'utf8')
  const ast = parse(src, { comment: true, range: true, jsx: file.endsWith('x'), ecmaVersion: 'latest', sourceType: 'module', filePath: file })
  const comments = ast.comments.filter((c) => !KEEP.test(c.value)).sort((a, b) => b.range[0] - a.range[0])
  for (const c of comments) {
    let [s, e] = c.range
    const ls = src.lastIndexOf('\n', s - 1) + 1
    let le = src.indexOf('\n', e); if (le === -1) le = src.length
    if (!src.slice(ls, s).trim() && !src.slice(e, le).trim()) { s = ls; e = Math.min(le + 1, src.length) }
    else { while (s > ls && /[ \t]/.test(src[s - 1])) s--; }
    src = src.slice(0, s) + src.slice(e)
  }
  src = src.replace(/\{\s*\}/g, '{}').replace(/\n{3,}/g, '\n\n').replace(/^\s*\n/, '')
  fs.writeFileSync(file, src)
}
