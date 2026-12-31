import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = path.resolve(__dirname, '../../deploy/prune-images.sh');
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'prune-images-'));
  const images = ['new', 'live', 'old', 'failed'].flatMap((tag) => [`accsys-app:${tag}`, `accsys-backup:${tag}`]);
  writeFileSync(path.join(dir, 'images'), [...images, 'postgres:16', ''].join('\n'));
  writeFileSync(
    path.join(dir, 'docker'),
    `#!/bin/sh\ncase "$1 $2" in 'images --format') cat "${dir}/images" ;; 'image rm') echo "$3" >> "${dir}/removed" ;; esac\n`,
    { mode: 0o755 },
  );
  writeFileSync(path.join(dir, 'removed'), '');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function deploy(tag: string) {
  execFileSync('sh', [script, tag], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, ACCSYS_HEALTHY_VERSIONS: path.join(dir, 'versions') },
  });
  return {
    versions: readFileSync(path.join(dir, 'versions'), 'utf8').trim().split('\n'),
    removed: readFileSync(path.join(dir, 'removed'), 'utf8').trim().split('\n'),
  };
}

describe('prune-images.sh', () => {
  it('keeps the live and the previous healthy version, nothing else of ours', () => {
    writeFileSync(path.join(dir, 'versions'), 'live\nold\n');
    const { versions, removed } = deploy('new');
    expect(versions).toEqual(['new', 'live']);
    expect(removed).toEqual(['accsys-app:old', 'accsys-backup:old', 'accsys-app:failed', 'accsys-backup:failed']);
  });

  it('keeps the previous version when the same one is deployed again', () => {
    writeFileSync(path.join(dir, 'versions'), 'live\nold\n');
    expect(deploy('live').versions).toEqual(['live', 'old']);
  });
});
