import { createHash } from 'crypto'
import { createReadStream } from 'fs'
import path from 'path'
import { bundleFromJSON, type SerializedBundle } from '@sigstore/bundle'
import { getTrustedRoot } from '@sigstore/tuf'
import {
    Verifier,
    toSignedEntity,
    toTrustMaterial,
    type VerificationPolicy,
} from '@sigstore/verify'

import { githubApi } from './util'

export class VerificationError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'VerificationError'
    }
}

export async function sha256File(file: string): Promise<string> {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')
}

/** @param published a release asset's `digest`, e.g. `sha256:abc...` */
export function verifyDigest(actual: string, published: string): void {
    if (published !== `sha256:${actual}`) {
        throw new VerificationError(
            `Downloaded binary has sha256:${actual}, but the release says ${published}.`
        )
    }
}

/** @internal exported for testing */
export function signerPolicy(tag: string): VerificationPolicy {
    const san = `https://github.com/DonIsaac/zlint/.github/workflows/release.yaml@refs/tags/${tag}`
    return {
        subjectAlternativeName: new RegExp(
            `^${san.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
        ),
        extensions: { issuer: 'https://token.actions.githubusercontent.com' },
        // Source Repository Identifier: DonIsaac/zlint's repo ID, so a
        // recreated repo with the same name can't sign releases.
        oids: [
            {
                oid: { id: [1, 3, 6, 1, 4, 1, 57264, 1, 15] },
                value: Buffer.from('881112315'),
            },
        ],
    }
}

/**
 * Check that DonIsaac/zlint's release workflow for `tag` signed a GitHub
 * artifact attestation for `digest`.
 *
 * @returns the signer's identity
 */
export async function verifyAttestation(
    digest: string,
    tag: string,
    token: string,
    tmp: string
): Promise<string> {
    const res = await githubApi<{ attestations: { bundle: unknown }[] }>(
        `attestations/sha256:${digest}`,
        token
    )
    const bundles = res?.attestations.map(a => a.bundle) ?? []
    if (bundles.length === 0) {
        throw new VerificationError(
            `No GitHub attestation found for sha256:${digest}.`
        )
    }

    const root = await getTrustedRoot({
        cachePath: path.join(tmp, 'zlint-action', 'sigstore-tuf'),
    })
    const verifier = new Verifier(toTrustMaterial(root))
    const policy = signerPolicy(tag)
    const errors: string[] = []
    for (const json of bundles) {
        try {
            const bundle = bundleFromJSON(json as SerializedBundle)
            const signer = verifier.verify(toSignedEntity(bundle), policy)
            if (bundle.content.$case !== 'dsseEnvelope') {
                throw new Error('bundle has no DSSE envelope')
            }
            const statement = JSON.parse(
                bundle.content.dsseEnvelope.payload.toString()
            ) as { subject?: { digest?: { sha256?: string } }[] }
            if (!statement.subject?.some(s => s.digest?.sha256 === digest)) {
                throw new Error(`attestation is not for sha256:${digest}`)
            }
            return signer.identity?.subjectAlternativeName ?? 'unknown'
        } catch (e) {
            errors.push(e instanceof Error ? e.message : String(e))
        }
    }
    throw new VerificationError(
        `No valid attestation from DonIsaac/zlint's ${tag} release workflow for sha256:${digest}:\n${errors.join('\n')}`
    )
}
