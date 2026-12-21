import {
    context,
    core,
    exec,
    inputs,
    resetMocks,
    spawn,
    spawnBehavior,
    spawned,
    tc,
} from './mocks'

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
} from 'bun:test'

import main from '../src/main'

let tmp: string
let binary: string

beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'zlint-action-main-'))
    binary = path.join(tmp, 'zlint')
    await fs.writeFile(binary, '')
    await fs.chmod(binary, 0o755)
})

afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
})

beforeEach(() => {
    resetMocks()
    inputs.binary = binary
})

function pullRequest(eventName = 'pull_request', baseRef = 'main') {
    context.eventName = eventName
    context.payload = { pull_request: { base: { ref: baseRef } } }
}

function expectLintsEverything() {
    expect(exec).not.toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledTimes(1)
    const [zlint] = spawned
    expect(zlint!.command).toBe(binary)
    expect(zlint!.args).toEqual(['--format', 'github'])
    expect(zlint!.options.stdio).toBe('inherit')
}

describe('main', () => {
    test('lints every file on push', async () => {
        inputs['diff-only'] = 'true'
        await main()
        expectLintsEverything()
        expect(tc.downloadTool).not.toHaveBeenCalled()
        expect(core.setFailed).not.toHaveBeenCalled()
    })

    test('lints every file on pull_request when diff-only is off', async () => {
        pullRequest()
        inputs['diff-only'] = 'false'
        await main()
        expectLintsEverything()
    })

    test.each(['pull_request', 'pull_request_target'])(
        'only lints changed files on %s when diff-only is on',
        async eventName => {
            pullRequest(eventName, 'release')
            inputs['diff-only'] = 'true'
            await main()

            expect(exec).toHaveBeenCalledTimes(1)
            expect(exec).toHaveBeenCalledWith('git', [
                'fetch',
                'origin',
                'release:release',
            ])

            expect(spawn).toHaveBeenCalledTimes(2)
            const [diff, zlint] = spawned
            expect(diff!.command).toBe('git')
            expect(diff!.args).toEqual(['diff', 'release..HEAD', '--name-only'])
            expect(zlint!.command).toBe(binary)
            expect(zlint!.args).toEqual(['--format', 'github', '--stdin'])
            // changed file names are piped from git diff into zlint
            const stdio = zlint!.options.stdio as unknown[]
            expect(stdio[0]).toBe(diff!.stdout)
            expect(core.setFailed).not.toHaveBeenCalled()
        }
    )

    test('fails when fetching the base branch fails', async () => {
        pullRequest()
        inputs['diff-only'] = 'true'
        exec.mockImplementation(async () => 128)

        await expect(main()).rejects.toThrow(
            'Failed to fetch base branch: fetch exited with code 128'
        )
        expect(spawn).not.toHaveBeenCalled()
    })

    test('fails when the base branch is unknown', async () => {
        context.eventName = 'pull_request'
        inputs['diff-only'] = 'true'

        await expect(main()).rejects.toThrow('Could not determine base branch')
        expect(exec).not.toHaveBeenCalled()
        expect(spawn).not.toHaveBeenCalled()
    })

    test('fails when zlint exits with a non-zero code', async () => {
        spawnBehavior.exitCode = 1
        await expect(main()).rejects.toBe(
            'ZLint exited with code 1 and signal null'
        )
        expect(core.setFailed).toHaveBeenCalledWith(
            'ZLint exited with code 1 and signal null'
        )
    })

    test('fails when zlint cannot be spawned', async () => {
        const error = new Error('spawn ENOENT')
        spawnBehavior.error = error
        await expect(main()).rejects.toBe(error)
        expect(core.setFailed).toHaveBeenCalledWith(error)
    })

    test('fails when the binary is missing', async () => {
        inputs.binary = path.join(tmp, 'missing')
        await expect(main()).rejects.toThrow('Could not find ZLint binary')
        expect(spawn).not.toHaveBeenCalled()
    })
})
