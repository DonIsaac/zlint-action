import path from 'node:path'
import { expect, test } from 'bun:test'

const action = Bun.YAML.parse(
    await Bun.file(path.join(import.meta.dir, '../action.yaml')).text()
) as { inputs: Record<string, { default?: string }> }

/** Evaluates a `${{ }}` expression that is also valid JavaScript. */
function evaluate(template: string, github: Record<string, string>): string {
    const expr = template.match(/^\$\{\{(.+)\}\}$/)?.[1]
    if (!expr) throw new Error(`Not an expression: ${template}`)
    return new Function('github', `return ${expr}`)(github)
}

test.each([
    ['https://github.com', 'ci-token'],
    ['https://codeberg.org', ''],
    ['https://github.example.com', ''],
])('default github-token on %s is %p', (server_url, expected) => {
    const template = action.inputs['github-token']!.default!
    expect(evaluate(template, { server_url, token: 'ci-token' })).toBe(expected)
})
