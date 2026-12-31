import { describe, it, expect } from 'vitest';
import { isNewerBuild } from '../src/update';

describe('new version notice', () => {
  const page = (js: string) => `<script type="module" crossorigin src="./assets/index-${js}.js"></script>`;
  const here = 'https://x.github.io/app/assets/index-Bn1Zk_-H.js';
  it('only when the site serves another build', () => {
    expect(isNewerBuild(here, page('Bn1Zk_-H'))).toBe(false);
    expect(isNewerBuild(here, page('CC22'))).toBe(true);
  });
  it('never on an error page or on the dev server', () => {
    expect(isNewerBuild(here, '<h1>404</h1>')).toBe(false);
    expect(isNewerBuild('http://localhost:5174/src/main.ts', page('CC22'))).toBe(false);
  });
});
