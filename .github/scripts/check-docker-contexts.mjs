// Fails when a training image could embed manga pages: a Dockerfile that copies a data directory,
// or a whole directory without an allow-list .dockerignore next to it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const DATA_SEGMENT = /^(?:dataset|datasets|[\w-]+_dataset|images|crops|runs|outputs?(?:_[\w-]+)?|hf-cache)$/i;
const failures = [];

function readRules(file) {
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
}

const dockerfiles = execFileSync('git', ['ls-files', 'docker_scripts/**/Dockerfile*'], { encoding: 'utf8' })
    .split('\n').filter(file => file && !file.endsWith('.dockerignore') && fs.existsSync(file));

for (const dockerfile of dockerfiles) {
    const directory = path.posix.dirname(dockerfile);
    const rules = readRules(`${dockerfile}.dockerignore`) || readRules(`${directory}/.dockerignore`);
    const isAllowList = ['*', '**', '**/*'].includes(rules?.[0]);
    const instructions = fs.readFileSync(dockerfile, 'utf8').replace(/\\\r?\n/g, ' ').split(/\r?\n/);

    for (const instruction of instructions) {
        const match = instruction.match(/^\s*(?:COPY|ADD)\s+(.*)$/i);
        if (!match || match[1].includes('--from=')) continue;
        const sources = match[1].split(/\s+/).filter(token => !token.startsWith('--')).slice(0, -1);
        for (const source of sources) {
            const segments = source.split('/').filter(Boolean);
            if (segments.some(segment => DATA_SEGMENT.test(segment))) {
                failures.push(`${dockerfile}: "${instruction.trim()}" copies a data directory`);
            }
            const copiesDirectory = !/\.[\w*]+$|\*|^Dockerfile$/.test(segments.at(-1) || '') || source === '.' || source === './';
            if (copiesDirectory && !isAllowList && !segments.includes('common_training')) {
                failures.push(`${dockerfile}: "${instruction.trim()}" copies a whole directory without an allow-list .dockerignore ("*" first)`);
            }
        }
    }
    if (isAllowList) {
        for (const rule of rules.filter(line => line.startsWith('!'))) {
            if (rule.slice(1).split('/').some(segment => DATA_SEGMENT.test(segment))) {
                failures.push(`${dockerfile}: .dockerignore re-includes "${rule.slice(1)}"`);
            }
        }
    }
}

if (failures.length) {
    console.error(`Manga pages must never enter a Docker image; mount them as a volume.\n- ${failures.join('\n- ')}`);
    process.exitCode = 1;
} else {
    console.log(`${dockerfiles.length} training Dockerfiles checked.`);
}
