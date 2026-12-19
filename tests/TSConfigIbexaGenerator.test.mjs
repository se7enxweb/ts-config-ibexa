import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import TSConfigIbexaGenerator from '../src/TSConfigIbexaGenerator.mjs';

const initialCwd = process.cwd();
const fixtureDirs = [];

after(() => {
    process.chdir(initialCwd);
    fixtureDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }));
});

const writeFile = (filePath, content) => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
};

const writeJson = (filePath, content) => writeFile(filePath, JSON.stringify(content, null, 4));

// A bundle with an Encore setup file adding one alias, a TypeScript source and a global declaration.
const addBundle = (rootDir, namespace, name, alias) => {
    const bundleDir = path.join(rootDir, 'vendor', namespace, name);

    writeFile(
        path.join(bundleDir, 'src/bundle/Resources/encore/ibexa.config.setup.js'),
        `const path = require('path');\nmodule.exports = (Encore) => Encore.addAliases({ '${alias}': path.resolve(__dirname, '../public/js') });\n`,
    );
    writeFile(path.join(bundleDir, 'src/bundle/Resources/public/js/index.ts'), 'export default 1;\n');
    writeFile(path.join(bundleDir, 'src/bundle/Resources/types/globals.d.ts'), 'export {};\n');
};

// The assets bundle, shipping a typed package and an @types directory in its "vendors" directory.
const addAssetsBundle = (rootDir, namespace) => {
    const vendorsDir = path.join(rootDir, 'vendor', namespace, 'admin-ui-assets/src/bundle/Resources/public/vendors');

    writeJson(path.join(vendorsDir, 'react/package.json'), { name: 'react', types: 'index.d.ts' });
    writeJson(path.join(vendorsDir, '@types/bootstrap/package.json'), { name: '@types/bootstrap', types: 'index.d.ts' });
};

const linkBundle = (rootDir, name) => {
    fs.mkdirSync(path.join(rootDir, 'vendor/ibexa'), { recursive: true });
    fs.symlinkSync(path.join('..', 'se7enxweb', name), path.join(rootDir, 'vendor/ibexa', name), 'junction');
};

const createProject = ({ exponential, upstream, links = [] }) => {
    const rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-config-test-')));

    fixtureDirs.push(rootDir);
    writeJson(path.join(rootDir, 'composer.json'), { name: 'test/project' });
    writeFile(path.join(rootDir, 'webpack.config.js'), 'module.exports = {};\n');

    if (exponential) {
        addBundle(rootDir, 'se7enxweb', 'admin-ui', '@ibexa-admin-ui');
        addAssetsBundle(rootDir, 'se7enxweb');
    }

    if (upstream) {
        addBundle(rootDir, 'ibexa', upstream, `@ibexa-${upstream}`);
    }

    links.forEach((name) => linkBundle(rootDir, name));

    return rootDir;
};

const generateProjectConfig = async (rootDir) => {
    process.chdir(rootDir);

    const generator = new TSConfigIbexaGenerator({ useRelativePaths: true, projectRootDir: rootDir });

    await generator.generateTSConfigFile();

    const content = fs.readFileSync(path.join(rootDir, TSConfigIbexaGenerator.IBEXA_TSCONFIG_FILENAME), 'utf-8');

    process.chdir(initialCwd);

    return { content, config: JSON.parse(content.split('\n').slice(1).join('\n')) };
};

describe('project tsconfig.ibexa.json', () => {
    test('an Exponential install is read from vendor/se7enxweb only', async () => {
        const { content, config } = await generateProjectConfig(createProject({ exponential: true }));

        assert.doesNotMatch(content, /vendor\/ibexa/);
        assert.deepEqual(config.include, ['vendor/se7enxweb/*/src/bundle/**/*']);
        assert.deepEqual(config.compilerOptions.typeRoots, ['./vendor/se7enxweb/admin-ui-assets/src/bundle/Resources/public/vendors/@types']);
        assert.deepEqual(config.compilerOptions.paths['@ibexa-admin-ui'], ['./vendor/se7enxweb/admin-ui/src/bundle/Resources/public/js/index']);
        assert.deepEqual(config.compilerOptions.paths.react, ['./vendor/se7enxweb/admin-ui-assets/src/bundle/Resources/public/vendors/react']);
        assert.deepEqual(config.compilerOptions.paths.bootstrap, ['./vendor/se7enxweb/admin-ui-assets/src/bundle/Resources/public/vendors/@types/bootstrap']);
    });

    test('an upstream install is read from vendor/ibexa as before', async () => {
        const { content, config } = await generateProjectConfig(createProject({ upstream: 'admin-ui' }));

        assert.doesNotMatch(content, /se7enxweb/);
        assert.deepEqual(config.include, ['vendor/ibexa/*/src/bundle/**/*']);
        assert.deepEqual(config.exclude, ['vendor/ibexa/**/node_modules/**/*', 'vendor/ibexa/**/vendors/**/*', 'vendor/ibexa/**/vendor/**/*']);
        assert.deepEqual(config.compilerOptions.paths['@ibexa-admin-ui'], ['./vendor/ibexa/admin-ui/src/bundle/Resources/public/js/index']);
    });

    test('vendor/ibexa links to vendor/se7enxweb are left out, other vendor/ibexa bundles stay', async () => {
        const rootDir = createProject({ exponential: true, upstream: 'jms', links: ['admin-ui', 'admin-ui-assets'] });
        const { config } = await generateProjectConfig(rootDir);

        assert.deepEqual(config.include, ['vendor/se7enxweb/*/src/bundle/**/*', 'vendor/ibexa/*/src/bundle/**/*']);
        assert.ok(config.exclude.includes('vendor/ibexa/admin-ui/**/*'));
        assert.ok(config.exclude.includes('vendor/ibexa/admin-ui-assets/**/*'));
        assert.deepEqual(config.compilerOptions.typeRoots, ['./vendor/se7enxweb/admin-ui-assets/src/bundle/Resources/public/vendors/@types']);
        assert.deepEqual(config.compilerOptions.paths['@ibexa-admin-ui'], ['./vendor/se7enxweb/admin-ui/src/bundle/Resources/public/js/index']);
        assert.deepEqual(config.compilerOptions.paths['@ibexa-jms'], ['./vendor/ibexa/jms/src/bundle/Resources/public/js/index']);
        assert.deepEqual(config.compilerOptions.paths.react, ['./vendor/se7enxweb/admin-ui-assets/src/bundle/Resources/public/vendors/react']);

        // Without the links (no post-install), the vendor/se7enxweb paths are the same.
        fs.rmSync(path.join(rootDir, 'vendor/ibexa/admin-ui'));
        fs.rmSync(path.join(rootDir, 'vendor/ibexa/admin-ui-assets'));

        const { config: unlinkedConfig } = await generateProjectConfig(rootDir);

        assert.deepEqual(unlinkedConfig.compilerOptions, config.compilerOptions);
        assert.ok(!unlinkedConfig.exclude.includes('vendor/ibexa/admin-ui/**/*'));
    });
});

describe('assets packages of a standalone bundle', () => {
    const createBundle = (withFork) => {
        const rootDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ts-config-bundle-')));

        fixtureDirs.push(rootDir);
        writeJson(path.join(rootDir, 'composer.json'), { name: 'se7enxweb/admin-ui', extra: { 'branch-alias': { 'dev-main': '6.0.x-dev' } } });

        if (withFork) {
            addAssetsBundle(rootDir, 'se7enxweb');
        } else {
            fs.mkdirSync(path.join(rootDir, 'vendor/ibexa'), { recursive: true });
        }

        // A standalone bundle has no webpack.config.js: the generator takes the working directory as its root.
        process.chdir(rootDir);

        const generator = new TSConfigIbexaGenerator({});

        process.chdir(initialCwd);

        return generator;
    };

    test('upstream ibexa/admin-ui-assets is never fetched when se7enxweb/admin-ui-assets is installed', () => {
        const generator = createBundle(true);
        const { runComposerCommand } = TSConfigIbexaGenerator;

        TSConfigIbexaGenerator.runComposerCommand = () => {
            throw new Error('Composer must not run');
        };

        try {
            assert.deepEqual(generator.getAssetsPackageNames({ name: 'se7enxweb/admin-ui', license: 'proprietary' }, []), []);
            generator.installAssetsPackages();
        } finally {
            TSConfigIbexaGenerator.runComposerCommand = runComposerCommand;
        }

        assert.ok(!fs.existsSync(path.join(generator.rootDir, 'node_modules/.cache/ibexa-ts-config')));
    });

    test('the se7enxweb/admin-ui-assets bundle itself does not fetch the upstream package', () => {
        const generator = createBundle(false);

        assert.deepEqual(generator.getAssetsPackageNames({ name: 'se7enxweb/admin-ui-assets' }, []), []);
    });

    test('an upstream bundle still gets ibexa/admin-ui-assets', () => {
        const generator = createBundle(false);

        assert.deepEqual(generator.getAssetsPackageNames({ name: 'ibexa/admin-ui' }, []), ['ibexa/admin-ui-assets']);
    });
});
