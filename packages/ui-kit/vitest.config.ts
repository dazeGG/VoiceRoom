import { packageTestConfig } from '../../apps/web/scripts/vitest-projects.ts';

const config = packageTestConfig();

export default {
  ...config,
  test: { ...config.test, css: { include: [/\.scss\?inline$/] } }
};
