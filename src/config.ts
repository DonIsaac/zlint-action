import path from 'path'
import os from 'os'
import { randomUUID } from 'crypto'
import { promises as fs, constants } from 'fs'
import * as core from '@actions/core'
import * as tc from '@actions/tool-cache'

import { githubApi, issueUrl } from './util'
import { sha256File, verifyAttestation, verifyDigest } from './verify'

type SemVer = `v${number}.${number}.${number}`
export type Version = 'latest' | SemVer
export interface Config {
    /** Path to zlint binary */
    binary: string
    /**
     * Only lint changed files when job is triggered by a pull request.
     */
    diffOnly: boolean
}

export async function getConfig(): Promise<Config> {
    core.startGroup('Configuring ZLint')
    try {
        let {
            binary,
            version: versionArg,
            diffOnly,
            token,
            verify,
        } = getInput()
        if (binary) {
            core.info(`Using existing binary at '${binary}'`)
            binary = path.resolve(binary)
            await verifyExistingBinary(binary)
            core.info('Binary found')
            return { binary, diffOnly }
        }

        const version = verifyVersion(versionArg)
        return {
            binary: await downloadBinary(version, token, verify),
            diffOnly,
        }
    } finally {
        core.endGroup()
    }
}
const getInput = () => ({
    binary: core.getInput('binary'),
    version: core.getInput('version') || 'latest',
    diffOnly: isYes(core.getInput('diff-only')),
    token: core.getInput('github-token'),
    verify: core.getInput('verify').toLowerCase() !== 'false',
})

const yes = new Set(['yes', 'y', 'true', '1'])
/** @internal exported for testing */
export const isYes = (opt: string) => Boolean(opt) && yes.has(opt.toLowerCase())

interface Release {
    tag_name: string
    assets: { name: string; digest: string | null }[]
}

async function downloadBinary(
    version: Version,
    token: string,
    verify: boolean
): Promise<string> {
    const assetName = getAssetName()
    // Resolve `latest` so the download, digest and attestation all match.
    const release = await githubApi<Release>(
        version === 'latest' ? 'releases/latest' : `releases/tags/${version}`,
        token
    )
    if (!release) throw new ConfigError(`ZLint ${version} does not exist.`)
    const tag = release.tag_name
    const asset = release.assets.find(a => a.name === assetName)
    if (!asset) {
        throw new ConfigError(`ZLint ${tag} has no '${assetName}' binary.`)
    }

    const url = `https://github.com/DonIsaac/zlint/releases/download/${tag}/${assetName}?source=github-actions`
    core.info(`Downloading ZLint binary from ${url}`)
    const tmp = process.env.RUNNER_TEMP || os.tmpdir()
    // Keep the asset name: Windows won't run a file without `.exe`.
    const bin = await tc.downloadTool(
        url,
        path.join(tmp, randomUUID(), assetName)
    )

    if (verify) {
        const digest = await sha256File(bin)
        if (asset.digest) verifyDigest(digest, asset.digest)
        else core.warning(`${tag} has no published digest for ${assetName}.`)
        const signer = await verifyAttestation(digest, tag, token, tmp)
        core.info(`Verified sha256:${digest}, attested by ${signer}`)
    } else {
        core.warning('Skipping ZLint binary verification.')
    }

    await fs.chmod(bin, 0o755)
    return bin
}

/** @internal exported for testing */
export function getAssetName(
    platform: NodeJS.Platform = process.platform,
    cpuArch: NodeJS.Architecture = process.arch
): string {
    const { os, arch } = getOsAndArch(platform, cpuArch)
    return `zlint-${os}-${arch}${os === 'windows' ? '.exe' : ''}`
}

/** @internal exported for testing */
export function getOsAndArch(
    platform: NodeJS.Platform = process.platform,
    cpuArch: NodeJS.Architecture = process.arch
) {
    let os: string
    switch (platform) {
        case 'win32':
            os = 'windows'
            break
        case 'darwin':
            os = 'macos'
            break
        case 'linux':
            os = 'linux'
            break
        default: {
            const url = issueUrl({
                title: `github actions: OS not supported (${platform}-${cpuArch})`,
            })
            core.setFailed(
                `ZLint does not currently support ${platform}. Please open an issue on github: ${url}`
            )
            process.exit(1)
        }
    }

    let arch: string
    switch (cpuArch) {
        // TODO: is 'arm' ok?
        case 'arm64':
            arch = 'aarch64'
            break
        case 'x64':
            arch = 'x86_64'
            break
        default: {
            const url = issueUrl({
                title: `github actions: CPU arch not supported (${platform}-${cpuArch})`,
            })
            core.setFailed(
                `ZLint does not currently support ${cpuArch}. Please open an issue on github: ${url}`
            )
            process.exit(1)
        }
    }

    return { os, arch }
}

const SEMVER_REGEX = /^v(\d+)\.(\d+)\.(\d+)$/
const isSemVer = (version: string): version is SemVer =>
    SEMVER_REGEX.test(version)
/** @internal exported for testing */
export function verifyVersion(version: string): Version {
    core.info(`Verifying version: ${version}`)
    if (version === 'latest') return version

    // add leading `v` if missing
    const firstChar = version.charCodeAt(0)
    const startsWithNumber = firstChar >= 48 && firstChar <= 57
    if (!startsWithNumber) version = `v${version}`
    if (!isSemVer(version)) {
        throw new ConfigError(
            `Invalid version: ${version}. Please use 'v.major.minor.patch' or 'latest'.`
        )
    }

    return version
}

/**
 * Ensure a binary at `binaryPath` exists and is executable by the current user.
 * @param binaryPath Path to the binary to verify. May be relative to the cwd.
 * @internal exported for testing
 */
export async function verifyExistingBinary(binaryPath: string) {
    try {
        const perms = await fs.stat(binaryPath)
        if (!(perms.mode & constants.S_IXUSR)) {
            throw new ConfigError(
                `ZLint binary at '${binaryPath}' is not executable.`
            )
        }
    } catch (e) {
        if (e instanceof ConfigError) throw e

        const error = new ConfigError(
            `Could not find ZLint binary at '${binaryPath}'.`
        )
        error.cause = e
        throw error
    }
}

export class ConfigError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'ConfigError'
    }
}
