import {
    api,
    core,
    fetchMock,
    getTrustedRoot,
    inputs,
    resetMocks,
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
    spyOn,
    test,
} from 'bun:test'

import {
    ConfigError,
    getAssetName,
    getConfig,
    getOsAndArch,
    isYes,
    verifyExistingBinary,
    verifyVersion,
} from '../src/config'
import { VerificationError } from '../src/verify'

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

    test("accepts 'v1.2.3'", () => {
        expect(verifyVersion('v1.2.3')).toBe('v1.2.3')
    })
    test("adds a leading 'v' to '1.2.3'", () => {
        expect(verifyVersion('1.2.3')).toBe('v1.2.3')
    })
    test('accepts multi-digit components', () => {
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

describe('getAssetName', () => {
    test.each([
        ['linux', 'x64', 'zlint-linux-x86_64'],
        ['darwin', 'arm64', 'zlint-macos-aarch64'],
        ['win32', 'x64', 'zlint-windows-x86_64.exe'],
        ['win32', 'arm64', 'zlint-windows-aarch64.exe'],
    ] as const)('%s-%s is %s', (platform, cpuArch, name) => {
        expect(getAssetName(platform, cpuArch)).toBe(name)
    })
})

describe('getConfig', () => {
    const assetName = getAssetName()
    const releases = 'https://github.com/DonIsaac/zlint/releases'
    const signer = (tag: string) =>
        `https://github.com/DonIsaac/zlint/.github/workflows/release.yaml@refs/tags/${tag}`
    const contents = 'fake zlint binary'
    const sha256 = new Bun.CryptoHasher('sha256').update(contents).digest('hex')

    /** Publish a fake release whose asset is `contents`, with an attestation. */
    function release(tag: string, endpoint = `releases/tags/${tag}`) {
        api[endpoint] = {
            tag_name: tag,
            assets: [{ name: assetName, digest: `sha256:${sha256}` }],
        }
        api[`attestations/sha256:${sha256}`] = {
            attestations: [
                {
                    bundle: {
                        san: signer(tag),
                        subject: [{ digest: { sha256 } }],
                    },
                },
            ],
        }
    }

    beforeEach(() => {
        process.env.RUNNER_TEMP = tmp
        tc.downloadTool.mockImplementation(async (_url, dest) => {
            await fs.mkdir(path.dirname(dest!), { recursive: true })
            await fs.writeFile(dest!, contents)
            await fs.chmod(dest!, 0o644)
            return dest!
        })
    })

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

    test('never verifies or calls the network for an existing binary', async () => {
        inputs.binary = executable
        inputs['github-token'] = ''
        inputs.verify = 'true'

        expect((await getConfig()).binary).toBe(executable)
        expect(fetchMock).not.toHaveBeenCalled()
        expect(getTrustedRoot).not.toHaveBeenCalled()
        expect(tc.downloadTool).not.toHaveBeenCalled()
    })

    test('rejects an existing binary that is not executable', async () => {
        inputs.binary = notExecutable
        await expect(getConfig()).rejects.toBeInstanceOf(ConfigError)
        expect(core.endGroup).toHaveBeenCalledTimes(1)
    })

    test('resolves latest to a tag, downloads and verifies it', async () => {
        release('v0.10.0', 'releases/latest')

        const { binary } = await getConfig()
        expect(path.basename(binary)).toBe(assetName)
        expect(tc.downloadTool).toHaveBeenCalledWith(
            `${releases}/download/v0.10.0/${assetName}?source=github-actions`,
            binary
        )
        expect(core.warning).not.toHaveBeenCalled()
        // downloaded binary is made executable
        const { mode } = await fs.stat(binary)
        expect(mode & 0o777).toBe(0o755)
    })

    test.each([
        ['0.10.0', 'v0.10.0'],
        ['v0.10.0', 'v0.10.0'],
    ])('downloads pinned release %p from tag %p', async (version, tag) => {
        release(tag)
        inputs.version = version
        await getConfig()
        expect(tc.downloadTool.mock.calls[0]![0]).toBe(
            `${releases}/download/${tag}/${assetName}?source=github-actions`
        )
    })

    test('rejects a missing release', async () => {
        await expect(getConfig()).rejects.toThrow('ZLint latest does not exist')
        expect(tc.downloadTool).not.toHaveBeenCalled()
    })

    test('rejects a release without a binary for this platform', async () => {
        api['releases/latest'] = { tag_name: 'v0.10.0', assets: [] }
        await expect(getConfig()).rejects.toThrow(`has no '${assetName}'`)
    })

    test('rejects a digest mismatch', async () => {
        release('v0.10.0', 'releases/latest')
        const bad = `sha256:${'0'.repeat(64)}`
        ;(api['releases/latest'] as any).assets[0].digest = bad
        await expect(getConfig()).rejects.toThrow(VerificationError)
        expect(fetchMock).not.toHaveBeenCalledWith(
            expect.stringContaining('/attestations/')
        )
    })

    test('falls back to the attestation when there is no digest', async () => {
        release('v0.10.0', 'releases/latest')
        ;(api['releases/latest'] as any).assets[0].digest = null
        await getConfig()
        expect(core.warning).toHaveBeenCalledTimes(1)
        expect(core.warning.mock.calls[0]![0]).toContain('no published digest')
    })

    test('rejects a binary without an attestation', async () => {
        release('v0.10.0', 'releases/latest')
        delete api[`attestations/sha256:${sha256}`]
        await expect(getConfig()).rejects.toThrow('No GitHub attestation found')
    })

    test("rejects an attestation from another tag's workflow", async () => {
        release('v0.10.0', 'releases/latest')
        api[`attestations/sha256:${sha256}`] = {
            attestations: [
                {
                    bundle: {
                        san: signer('v0.9.1'),
                        subject: [{ digest: { sha256 } }],
                    },
                },
            ],
        }
        await expect(getConfig()).rejects.toThrow('certificate identity error')
    })

    test('rejects an attestation for a different binary', async () => {
        release('v0.10.0', 'releases/latest')
        api[`attestations/sha256:${sha256}`] = {
            attestations: [
                {
                    bundle: {
                        san: signer('v0.10.0'),
                        subject: [{ digest: { sha256: '0'.repeat(64) } }],
                    },
                },
            ],
        }
        await expect(getConfig()).rejects.toThrow(
            `attestation is not for sha256:${sha256}`
        )
    })

    test("skips verification when verify is 'false'", async () => {
        release('v0.10.0', 'releases/latest')
        ;(api['releases/latest'] as any).assets[0].digest = 'sha256:bad'
        inputs.verify = 'false'
        await getConfig()
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(core.warning).toHaveBeenCalledWith(
            'Skipping ZLint binary verification.'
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
