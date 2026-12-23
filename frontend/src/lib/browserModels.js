import registry from '@poneglyph/shared/model-registry.json';

export const MODEL_HUB_ORIGIN = 'https://huggingface.co';

const revisionBase = (repository, revision) => `${MODEL_HUB_ORIGIN}/${repository}/resolve/${revision}`;

const KNOWN_BASES = Object.values(registry.models).flatMap(({ artifact, browser, batch }) => [
    artifact.revision,
    browser?.revision,
    ...(batch?.executions ?? []).map(execution => execution.artifactRevision),
].filter(Boolean).map(revision => `${revisionBase(artifact.repository, revision)}/`));

/** True for a file of a revision the registry still pins. */
export function isPinnedModelUrl(url) {
    return KNOWN_BASES.some(base => url.startsWith(base));
}

/** Base URL of the pinned revision run by a browser engine, e.g. `falconWebgpu`. */
export function browserModelBase(executionKey) {
    for (const { artifact, batch } of Object.values(registry.models)) {
        const execution = batch?.executions.find(candidate => candidate.executionKey === executionKey);
        if (execution) return revisionBase(artifact.repository, execution.artifactRevision);
    }
    throw new Error(`Modèle absent du registre : ${executionKey}`);
}

/** Base URL of the pinned browser files of a registry entry, e.g. `indra-bubble`. */
export function registryModelBase(registryId) {
    const { artifact, browser } = registry.models[registryId];
    return revisionBase(artifact.repository, browser?.revision ?? artifact.revision);
}

/** `{ url, bytes, sha256 }` of one pinned browser file, ready for `downloadModel`. */
export function browserModelFile(registryId, path) {
    return { url: `${registryModelBase(registryId)}/${path}`, ...registry.models[registryId].browser.files[path] };
}
