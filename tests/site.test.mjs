// Runs against the production build: `npm test` builds first (see "pretest").
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { after, before, test } from 'node:test';
import next from 'next';

const require = createRequire(import.meta.url);
const app = next({ dev: false });
let server;
let origin;

before(async () => {
	await app.prepare();
	server = createServer(app.getRequestHandler());
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
	server?.closeAllConnections();
	server?.close();
	await app.close();
});

const optimize = (url) => fetch(`${origin}/_next/image?url=${encodeURIComponent(url)}&w=256&q=75`);

for (const [slug, photo] of [
	['bob-metcalfe', '/speaker-photos/bob-metcalfe.jpg'],
	['pat-hanrahan', '/speaker-photos/pat-hanrahan.jpg'],
]) {
	test(`${slug}'s page shows a self-hosted photo that loads`, async () => {
		const page = await fetch(`${origin}/speaker/${slug}`);
		assert.equal(page.status, 200);
		const html = await page.text();
		assert.ok(html.includes(`/_next/image?url=${encodeURIComponent(photo)}`));

		const original = await fetch(origin + photo);
		assert.equal(original.status, 200);
		const bytes = Buffer.from(await original.arrayBuffer());
		assert.equal(bytes.subarray(0, 3).toString('hex'), 'ffd8ff', 'file is a JPEG');

		const optimized = await optimize(photo);
		assert.equal(optimized.status, 200);
		assert.match(optimized.headers.get('content-type'), /^image\//);
	});

	test(`${slug}'s link preview and structured data use the absolute photo URL`, async () => {
		const html = await (await fetch(`${origin}/speaker/${slug}`)).text();
		const expected = `https://www.turing.rsvp${photo}`;

		const ogImages = [...html.matchAll(/<meta property="og:image" content="([^"]*)"/g)].map(([, url]) => url);
		assert.deepEqual(ogImages, [expected]);

		const items = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map(([, json]) => JSON.parse(json));
		const person = items.find((item) => item['@type'] === 'Person');
		const event = items.find((item) => item['@type'] === 'Event');
		assert.equal(person.image, expected);
		assert.equal(event.image, expected);
		assert.equal(event.performer.image, expected);
	});
}

test('the press page credits the Creative Commons photo of Bob Metcalfe', async () => {
	const html = await (await fetch(`${origin}/press`)).text();
	assert.ok(html.includes('Andreu Veà, WiWiW.org'));
	assert.ok(html.includes('href="https://commons.wikimedia.org/wiki/File:With_Bob_Metcalfe_(cropped).jpg"'));
	assert.ok(html.includes('href="https://creativecommons.org/licenses/by-sa/3.0/"'));
	assert.ok(html.includes('keep their original credits'));
});

for (const url of [
	'https://upload.wikimedia.org/wikipedia/commons/8/85/With_Bob_Metcalfe_%28cropped%29.jpg',
	'https://engineering.stanford.edu/sites/default/files/styles/large_square/public/media/person/patrick-hanrahan1219536232000.jpg',
	'https://www.turing.rsvp/speaker-photos/jack.jpg',
]) {
	test(`image optimizer refuses remote host ${new URL(url).host}`, async () => {
		const res = await optimize(url);
		assert.equal(res.status, 400);
		// Distinguishes "host not allowed" from an upstream fetch that failed.
		assert.equal(await res.text(), '"url" parameter is not allowed');
	});
}

test('the starter API route is gone', async () => {
	for (const method of ['GET', 'POST']) {
		const res = await fetch(`${origin}/api/hello`, { method });
		assert.equal(res.status, 404, method);
	}
});

for (const path of ['/', '/2023', '/share', '/speaker/bob-metcalfe', '/speaker-photos/jack.jpg', '/no-such-page']) {
	test(`security headers are sent on ${path}`, async () => {
		const { headers } = await fetch(origin + path);
		assert.equal(headers.get('x-frame-options'), 'DENY');
		assert.equal(headers.get('x-content-type-options'), 'nosniff');
		assert.equal(headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
		assert.equal(headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');
	});
}

test('the optimizer runs on releases patched for the image RCE advisories', () => {
	const atLeast = (actual, floor) => actual.localeCompare(floor, 'en', { numeric: true }) >= 0;
	const nextPkg = require.resolve('next/package.json');
	const { version: nextVersion } = require(nextPkg);
	// Resolved from next itself, so a nested older copy would be caught.
	const { versions: { sharp: sharpVersion } } = createRequire(nextPkg)('sharp');
	assert.ok(atLeast(nextVersion, '15.5.28'), `next ${nextVersion}: GHSA-2464-fhr4-w9xw, GHSA-2xp9-vwfh-vxw4`);
	assert.ok(atLeast(sharpVersion, '0.35.6'), `sharp ${sharpVersion}: GHSA-f88m-g3jw-g9cj, GHSA-rgj7-g3m4-5g8c, GHSA-wq5f-xc86-pv6w`);
});
