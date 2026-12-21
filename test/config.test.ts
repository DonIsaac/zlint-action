import { core, inputs, resetMocks, tc } from './mocks'

import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    spyOn,
    test,
} from 'bun:test'

import {
    ConfigError,
    getConfig,
    getOsAndArch,
    isYes,
    verifyExistingBinary,
    verifyVersion,
} from '../src/config'

let tmp: string
let executable: string
let notExecutable: string

beforeAll(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'zlint-action-config-'))
    executable = path.join(tmp, 'zlint')
    notExecutable = path.join(tmp, 'zlint-no-exec')
    await fs.writeFile(executable, '')
    await fs.chmod(executable, 0o755)
    await fs.writeFile(notExecutable, '')
    await fs.chmod(notExecutable, 0o644)
})

afterAll(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
})

beforeEach(resetMocks)

describe('verifyVersion', () => {
    test("accepts 'latest'", () => {
        expect(verifyVersion('latest')).toBe('latest')
    })

    // FIXME: these fail because of an inverted `startsWithNumber` check in
    // `verifyVersion`, which rejects every pinned version. Fixed by
    // https://github.com/DonIsaac/zlint-action/pull/2. Change `test.failing`
    // back to `test` once that lands.
    test.failing("accepts 'v1.2.3'", () => {
        expect(verifyVersion('v1.2.3')).toBe('v1.2.3')
    })
    test.failing("adds a leading 'v' to '1.2.3'", () => {
        expect(verifyVersion('1.2.3')).toBe('v1.2.3')
    })
    test.failing('accepts multi-digit components', () => {
        expect(verifyVersion('v0.10.12')).toBe('v0.10.12')
    })

    test.each([
        '',
        'foo',
        'Latest',
        '1',
        '1.2',
        'v1.2',
        '1.2.3.4',
        'v1.2.3-rc.1',
        '1.2.3 ',
        'vv1.2.3',
        'v1.x.3',
    ])('rejects invalid version %p', version => {
        expect(() => verifyVersion(version)).toThrow(ConfigError)
    })
})

describe('isYes', () => {
    test.each(['yes', 'y', 'true', '1', 'YES', 'True', 'Y'])(
        '%p is truthy',
        opt => {
            expect(isYes(opt)).toBe(true)
        }
    )

    test.each(['', 'no', 'n', 'false', '0', 'off', 'yes please', ' true'])(
        '%p is falsy',
        opt => {
            expect(isYes(opt)).toBe(false)
        }
    )
})

describe('getOsAndArch', () => {
    test.each([
        ['linux', 'x64', 'linux', 'x86_64'],
        ['linux', 'arm64', 'linux', 'aarch64'],
        ['darwin', 'x64', 'macos', 'x86_64'],
        ['darwin', 'arm64', 'macos', 'aarch64'],
        ['win32', 'x64', 'windows', 'x86_64'],
        ['win32', 'arm64', 'windows', 'aarch64'],
    ] as const)('%s-%s maps to %s-%s', (platform, cpuArch, os, arch) => {
        expect(getOsAndArch(platform, cpuArch)).toEqual({ os, arch })
    })

    test('defaults to the current process', () => {
        expect(getOsAndArch()).toEqual(
            getOsAndArch(process.platform, process.arch)
        )
    })

    describe('unsupported targets', () => {
        const exit = () =>
            spyOn(process, 'exit').mockImplementation(code => {
                throw new Error(`process.exit(${code})`)
            })

        test('fails on an unsupported OS', () => {
            const spy = exit()
            try {
                expect(() => getOsAndArch('freebsd', 'x64')).toThrow(
                    'process.exit(1)'
                )
                expect(core.setFailed).toHaveBeenCalledTimes(1)
                expect(core.setFailed.mock.calls[0]![0]).toContain(
                    'does not currently support freebsd'
                )
            } finally {
                spy.mockRestore()
            }
        })

        test('fails on an unsupported CPU architecture', () => {
            const spy = exit()
            try {
                expect(() => getOsAndArch('linux', 'ia32')).toThrow(
                    'process.exit(1)'
                )
                expect(core.setFailed).toHaveBeenCalledTimes(1)
                expect(core.setFailed.mock.calls[0]![0]).toContain(
                    'does not currently support ia32'
                )
            } finally {
                spy.mockRestore()
            }
        })
    })
})

describe('verifyExistingBinary', () => {
    test('accepts an executable file', async () => {
        await expect(verifyExistingBinary(executable)).resolves.toBeUndefined()
    })

    test('rejects a missing file', async () => {
        const missing = path.join(tmp, 'does-not-exist')
        const err = await verifyExistingBinary(missing).catch(e => e)
        expect(err).toBeInstanceOf(ConfigError)
        expect(err.message).toContain('Could not find ZLint binary')
        expect(err.cause).toBeDefined()
    })

    test('rejects a non-executable file', async () => {
        const err = await verifyExistingBinary(notExecutable).catch(e => e)
        expect(err).toBeInstanceOf(ConfigError)
        expect(err.message).toContain('is not executable')
    })
})

describe('getConfig', () => {
    const { os, arch } = getOsAndArch()
    const releases = 'https://github.com/DonIsaac/zlint/releases'

    /** Stub the download with a fresh, non-executable file. */
    async function stubDownload(): Promise<string> {
        const file = path.join(tmp, `download-${crypto.randomUUID()}`)
        await fs.writeFile(file, '')
        await fs.chmod(file, 0o644)
        tc.downloadTool.mockImplementation(async () => file)
        return file
    }

    test('uses an existing binary without downloading', async () => {
        inputs.binary = path.relative(process.cwd(), executable)
        inputs['diff-only'] = 'true'

        expect(await getConfig()).toEqual({
            binary: executable,
            diffOnly: true,
        })
        expect(tc.downloadTool).not.toHaveBeenCalled()
        expect(core.startGroup).toHaveBeenCalledTimes(1)
        expect(core.endGroup).toHaveBeenCalledTimes(1)
    })

    test('rejects an existing binary that is not executable', async () => {
        inputs.binary = notExecutable
        await expect(getConfig()).rejects.toBeInstanceOf(ConfigError)
        expect(core.endGroup).toHaveBeenCalledTimes(1)
    })

    test('downloads the latest release by default', async () => {
        const file = await stubDownload()

        expect(await getConfig()).toEqual({ binary: file, diffOnly: false })
        expect(tc.downloadTool).toHaveBeenCalledWith(
            `${releases}/latest/download/zlint-${os}-${arch}?source=github-actions`
        )
        // downloaded binary is made executable
        const { mode } = await fs.stat(file)
        expect(mode & 0o777).toBe(0o755)
    })

    test("downloads the latest release for version 'latest'", async () => {
        await stubDownload()
        inputs.version = 'latest'
        await getConfig()
        expect(tc.downloadTool).toHaveBeenCalledWith(
            `${releases}/latest/download/zlint-${os}-${arch}?source=github-actions`
        )
    })

    // FIXME: fails because pinned versions are rejected by `verifyVersion`.
    // Fixed by https://github.com/DonIsaac/zlint-action/pull/2. Change
    // `test.failing` back to `test` once that lands.
    test.failing('downloads a pinned release', async () => {
        await stubDownload()
        inputs.version = '0.7.0'
        await getConfig()
        expect(tc.downloadTool).toHaveBeenCalledWith(
            `${releases}/download/v0.7.0/zlint-${os}-${arch}?source=github-actions`
        )
    })

    test('rejects an invalid version without downloading', async () => {
        inputs.version = 'not-a-version'
        await expect(getConfig()).rejects.toBeInstanceOf(ConfigError)
        expect(tc.downloadTool).not.toHaveBeenCalled()
    })

    test.each([
        ['', false],
        ['false', false],
        ['true', true],
        ['yes', true],
    ])('diff-only %p parses to %p', async (diffOnly, expected) => {
        inputs.binary = executable
        inputs['diff-only'] = diffOnly
        expect((await getConfig()).diffOnly).toBe(expected)
    })
})
