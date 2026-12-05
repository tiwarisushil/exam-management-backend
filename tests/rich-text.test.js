import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { detectImageType } from '#modules/media/local-storage.js';
import { sanitizeRichText, toPlainText } from '#utils/rich-text.js';

const clean = (html, options) => sanitizeRichText(html, options).html;

describe('rich text sanitizer', () => {
  it('keeps the formatting the editor offers', () => {
    assert.equal(
      clean('<p>Balance <b>H<sub>2</sub>O</b> and x<sup>2</sup></p><ul><li><i>one</i></li></ul>'),
      '<p>Balance <b>H<sub>2</sub>O</b> and x<sup>2</sup></p><ul><li><i>one</i></li></ul>',
    );
  });

  it('strips every attribute, so no style, link or handler survives', () => {
    assert.equal(
      clean('<p style="color:red" onclick="x()">A <b class="k" onmouseover="steal()">b</b></p>'),
      '<p>A <b>b</b></p>',
    );
  });

  it('removes scripts, styles and unknown tags with their dangerous content', () => {
    assert.equal(clean('ok<script>alert(1)</script><style>p{}</style>'), 'ok');
    assert.equal(clean('<img src=x onerror=alert(1)>text'), 'text');
    assert.equal(clean('<a href="javascript:alert(1)">link</a>'), 'link');
    assert.equal(clean('<svg><script>alert(1)</script></svg>after'), 'after');
    assert.equal(clean('<iframe src="//evil"></iframe>'), '');
  });

  it('escapes stray angle brackets but keeps valid entities', () => {
    assert.equal(clean('2 < 3 &amp; 5 > 4 &lt;b&gt;'), '2 &lt; 3 &amp; 5 &gt; 4 &lt;b&gt;');
    assert.equal(clean('AT&T'), 'AT&amp;T');
  });

  it('always produces balanced markup', () => {
    assert.equal(clean('<b>bold <i>both</b> tail'), '<b>bold <i>both</i></b> tail');
    assert.equal(clean('</b>stray close'), 'stray close');
    assert.equal(clean('<p>unclosed'), '<p>unclosed</p>');
  });

  it('turns editor divs into paragraphs and drops empty wrappers', () => {
    assert.equal(
      clean('<div>line one</div><div><br></div><div>two</div>'),
      '<p>line one</p><p>two</p>',
    );
    assert.equal(clean('<p><b></b></p>'), '');
  });

  it('allows only inline formatting in options', () => {
    assert.equal(
      clean('<p>CH<sub>4</sub></p><ul><li>x</li></ul>', { inline: true }),
      'CH<sub>4</sub> x',
    );
  });

  it('derives plain text for search and emptiness checks', () => {
    assert.equal(
      toPlainText('<p>H<sub>2</sub>O &amp; CO<sub>2</sub></p><p>next</p>'),
      'H2O & CO2 next',
    );
    assert.equal(sanitizeRichText('<p><br></p>').text, '');
  });
});

describe('local image type detection', () => {
  it('trusts magic bytes, not the file name or declared type', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
    assert.equal(detectImageType(png)?.type, 'image/png');

    const html = Buffer.from('<html><script>alert(1)</script></html>');
    assert.equal(detectImageType(html), null);

    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    assert.equal(detectImageType(svg), null, 'SVG is never stored on the API origin');
  });
});
