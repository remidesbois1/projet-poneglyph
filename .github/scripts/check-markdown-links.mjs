// Fails on relative Markdown links whose target is not tracked by git (or about to be: not ignored).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const list = (...args) => execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', ...args], {
    encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}).split('\0').filter(file => file && fs.existsSync(file));

const files = new Set(list());
for (const file of [...files]) {
    for (let directory = path.posix.dirname(file); directory !== '.'; directory = path.posix.dirname(directory)) files.add(directory);
}

const broken = [];
for (const document of list('*.md')) {
    const text = fs.readFileSync(document, 'utf8').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`(?!\])/g, '');
    for (const [, target] of text.matchAll(/\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)) {
        if (/^(?:[a-z][a-z+.-]*:|#|\/)/i.test(target)) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(document), decodeURIComponent(target.split('#')[0])));
        if (resolved !== '.' && !files.has(resolved.replace(/\/$/, ''))) broken.push(`${document}: ${target}`);
    }
}

if (broken.length) {
    console.error(`Broken relative links:\n- ${broken.join('\n- ')}`);
    process.exitCode = 1;
} else {
    console.log('Relative Markdown links are valid.');
}
