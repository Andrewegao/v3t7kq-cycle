import assert from 'node:assert/strict';

export const REPO = 'Andrewegao/v3t7kq-cycle';
export const SHA = /^[a-f0-9]{40}$/;
export const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const products = Object.freeze({
  sea: { project: 'weatherx-sea', host: 'sea.weatherx.org', build: 'WXSB1\0', candidate: 'WXSC1\0' },
  air: { project: 'weatherx-air', host: 'air.weatherx.org', build: 'WXAB1\0', candidate: 'WXAC1\0' },
});

const empty = (x) => x == null || (typeof x === 'object' && Object.keys(x).length === 0);

// Cloudflare may omit a secret's value on readback. Only its name and encrypted type
// establish permission; never include the provider descriptor in an assertion message.
function checkBindings(config, allowVisitorCode = false) {
  assert.ok(config && typeof config === 'object' && !Array.isArray(config), 'expected Pages deployment config');
  const metadata = [
    'compatibility_date',
    'compatibility_flags',
    'compatibility_date_flags',
    'usage_model',
    'limits',
    'placement',
    'always_use_latest_compatibility_date',
    'wrangler_config_hash',
    'deployment_script',
    'fail_open',
    'build_image_major_version',
  ];
  for (const [key, value] of Object.entries(config)) {
    if (metadata.includes(key)) continue;
    if (key === 'env_vars' && value != null) {
      assert.ok(typeof value === 'object' && !Array.isArray(value), 'invalid Pages environment variables');
      for (const [name, entry] of Object.entries(value)) {
        assert.ok(
          allowVisitorCode &&
            name === 'TRANSPORT_VISITOR_CODE' &&
            entry?.type === 'secret_text' &&
            Object.keys(entry).every((field) => field === 'type' || field === 'value') &&
            (!Object.hasOwn(entry, 'value') || typeof entry.value === 'string'),
          'unexpected Pages environment variable',
        );
      }
      continue;
    }
    assert.ok(empty(value), 'unexpected Pages binding or configuration');
  }
  assert.ok(!config.deployment_script, 'unexpected deployment script');
}

export function projectState(p, ctx, requireHost, { allowVisitorCode = false } = {}) {
  const { host, project } = products[ctx.product],
    domain = project + '.pages.dev';
  assert.equal(p?.id, ctx.projectId);
  assert.equal(p.name, project);
  assert.equal(p.subdomain, domain);
  assert.equal(p.production_branch, 'main');
  assert.ok(p.source == null, 'expected a Direct Upload project without a Git source');
  assert.ok(
    Array.isArray(p.domains) &&
      p.domains.includes(domain) &&
      p.domains.every((d) => d === domain || d === host) &&
      (!requireHost || p.domains.includes(host)),
    'unexpected Pages domains',
  );
  checkBindings(p.deployment_configs?.production, allowVisitorCode);
  if (p.deployment_configs.preview != null) checkBindings(p.deployment_configs.preview);
  const deployment = p.canonical_deployment;
  if (deployment == null) return null;
  assert.match(deployment.id ?? '', UUID);
  assert.equal(deployment.project_id, ctx.projectId);
  assert.equal(deployment.project_name, project);
  assert.equal(deployment.environment, 'production');
  assert.equal(deployment.latest_stage?.name, 'deploy');
  assert.equal(deployment.latest_stage.status, 'success');
  const m = deployment.deployment_trigger?.metadata;
  assert.equal(m?.branch, 'main');
  assert.match(m.commit_hash ?? '', SHA);
  const origin = 'https://' + deployment.id.slice(0, 8) + '.' + domain;
  assert.equal(deployment.url, origin);
  return { id: deployment.id, source: m.commit_hash, message: m.commit_message, origin };
}
