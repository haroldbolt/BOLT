import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { assertPublicBuild } from '../scripts/assert-public-build.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'bolt-appdeploy-package-'));
const destination = path.join(sandbox, 'apps');
const apiOrigin = 'https://api.package-bolt.invalid';
const directPages = {
  cliente: ['/cuenta', '/eliminar-cuenta', '/recuperar-seguimiento', '/legal/terminos', '/legal/privacidad', '/legal/eliminacion'],
  admin: ['/admin/nuevo'],
  conductor: ['/conductor'],
};
const entries = { cliente: 'index-', admin: 'boltAdmin-', conductor: 'boltDriver-' };
const names = { cliente: 'BOLT Cliente', admin: 'BOLT Admin', conductor: 'BOLT Conductor' };
const icons = [];
try {
  execFileSync(process.execPath, ['deployment/appdeploy-package.mjs', destination], {
    cwd: root, env: { ...process.env, VITE_BOLT_API_ORIGIN: apiOrigin }, stdio: 'pipe',
  });
  for (const [role, pages] of Object.entries(directPages)) {
    const directory = path.join(destination, role);
    const descriptor = JSON.parse(fs.readFileSync(path.join(destination, role + '.deploy.json'), 'utf8'));
    assert.equal(descriptor.app_type, 'frontend-only');
    assert.equal(descriptor.frontend_template, 'html-static');
    const templatePaths = ['index.html', 'package.json'];
    for (const filename of templatePaths) {
      const edit = descriptor.files.find(entry => entry.filename === filename);
      assert.equal(edit.content, undefined);
      assert.equal(edit.diffs.length, 1);
      assert.ok(edit.diffs[0].from.length > 100);
      assert.equal(edit.diffs[0].to, fs.readFileSync(path.join(directory, filename), 'utf8'));
    }
    assert.equal(new Set(descriptor.files.map(entry => entry.filename)).size, descriptor.files.length);
    const tests = JSON.parse(descriptor.files.find(entry => entry.filename === 'tests/tests.json').content);
    assert.ok(tests.length >= 3 && tests.length <= 5);
    assert.equal(tests.filter(test => test.sanity).length, 1);
    for (const test of tests) {
      assert.ok(test.name && test.description && test.steps.length && test.covers.length && test.expected);
      assert.ok(['mobile', 'desktop'].includes(test.viewport));
    }
    const { resources } = JSON.parse(fs.readFileSync(path.join(destination, role + '.resources.json'), 'utf8'));
    assert.equal(resources.length, 4);
    resources.forEach(resource => assert.ok(fs.existsSync(path.join(directory, resource.target_path))));
    fs.symlinkSync(path.join(root, 'node_modules'), path.join(directory, 'node_modules'), 'dir');
    execFileSync(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'build'], {
      cwd: directory, env: process.env, stdio: 'pipe',
    });
    const dist = path.join(directory, 'dist');
    assertPublicBuild(dist, process.env);
    const read = name => fs.readFileSync(path.join(dist, name), 'utf8');
    const manifest = JSON.parse(read('manifest.webmanifest'));
    assert.equal(manifest.name, names[role]);
    assert.equal(manifest.id, '/bolt-' + role);
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.display, 'standalone');
    icons.push(fs.readFileSync(path.join(dist, 'resources/bolt-192.png')).toString('base64'));
    for (const icon of manifest.icons) {
      const png = fs.readFileSync(path.join(dist, icon.src));
      assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20), icon.sizes);
    }
    const script = read('bootstrap.js').replace(/\bimport\(/, 'loadBundle(');
    for (const route of ['/', ...pages]) {
      const html = read(route === '/' ? 'index.html' : route + '/index.html');
      assert.ok(html.includes('src="/bootstrap.js"'));
      assert.ok(html.includes('<title>' + names[role] + '</title>'));
      if (role === 'cliente') {
        assert.match(html, /data-bolt-surface="cliente"/);
        assert.match(html, /class="bolt-loading__logo"/);
        assert.match(html, /class="bolt-loading__bolt"/);
        const styles = [...html.matchAll(/rel="stylesheet" href="(\/assets\/[^"]+\.css)"/g)];
        assert.ok(styles.some(([, href]) => read(href).includes('/resources/bolt-192.png')),
          'Cliente debe cargar el logotipo de BOLT antes de iniciar el paquete.');
      } else {
        assert.doesNotMatch(html, /data-bolt-surface="cliente"|class="bolt-loading__logo"/);
        assert.match(html, /noindex,nofollow/);
      }
      const alternatives = route === '/' ? ['/'] : [route, route + '/', route + '/index.html'];
      for (const pathname of alternatives) {
        let module;
        let canonical;
        vm.runInNewContext(script, {
          location: { pathname, search: '?keep=1', hash: '#keep' },
          document: { title: '', head: { append() {} }, createElement: () => ({}) },
          history: { replaceState(_state, _title, value) { canonical = value; } },
          loadBundle(entry) { module = entry; return Promise.resolve(); },
        });
        assert.ok(module.startsWith('/assets/' + entries[role]), module);
        assert.ok(fs.existsSync(path.join(dist, module)));
        if (pathname !== route) assert.equal(canonical, route + '?keep=1#keep');
      }
    }
    const browserCode = descriptor.files.filter(entry => entry.filename.startsWith('public/assets/'))
      .map(entry => entry.content).join('\n');
    const modules = descriptor.files.filter(entry => /^public\/assets\/.*\.js$/.test(entry.filename));
    assert.ok(modules.some(entry => entry.content.split('\n').length > 100));
    assert.ok(modules.every(entry => entry.content.split('\n').every(line => line.length < 20_000)),
      'Los módulos del paquete deben conservar formato multilínea legible.');
    const largest = modules.reduce((a, b) => a.content.length > b.content.length ? a : b);
    const published = read(largest.filename.replace(/^public\//, ''));
    assert.ok(published.length < largest.content.length * 0.9, 'La PWA publicada debe servir los módulos minificados.');
    assert.ok(browserCode.includes(apiOrigin));
    for (const [otherRole, otherPages] of Object.entries(directPages)) {
      if (otherRole === role) continue;
      assert.ok(!modules.some(module => module.filename.startsWith('public/assets/' + entries[otherRole])));
      for (const route of otherPages) assert.ok(!fs.existsSync(path.join(dist, route, 'index.html')));
    }
    if (role === 'cliente') {
      assert.ok(browserCode.includes('https://cultivacenter.com/cdn/shop/files/agro-logo-acana-oficial.svg'));
      assert.ok(browserCode.includes('/resources/bolt-logo.jpg'));
      assert.ok(read('delivery-push-worker.js').includes('/resources/bolt-192.png'));
    }
    if (role !== 'conductor') assert.ok(!browserCode.includes('Ingresar como conductor'));
    else assert.ok(browserCode.includes('Ingresar como conductor'));
    if (role !== 'cliente') assert.ok(!fs.existsSync(path.join(dist, 'delivery-push-worker.js')));
    assert.ok(!browserCode.includes('/assets/aistudio/Bolt_Pets_logo_original__1__ce47c0d5.jpg'));
  }
  assert.equal(new Set(icons).size, 3);
  console.log('PASS tres paquetes PWA, API compartida, ocho rutas estáticas y código de entrada independiente; sin solicitudes de red ni pedidos.');
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}
