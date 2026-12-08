#!/usr/bin/env node
import fs from 'node:fs';

const [version, tag] = process.argv.slice(2);
const outputFile = process.env.GITHUB_OUTPUT;

if (outputFile && version && tag) {
  const lines = [
    `new_release_published=true`,
    `new_release_version=${version}`,
    `tag_name=${tag}`,
  ].join('\n') + '\n';
  fs.appendFileSync(outputFile, lines, 'utf8');
  console.log(`Wrote GitHub Action outputs for release ${tag}`);
} else {
  console.log(`Release succeeded: version=${version} tag=${tag}`);
}
